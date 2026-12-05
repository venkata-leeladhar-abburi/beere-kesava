import * as ExcelJS from "exceljs";
import type {
  OutstandingStockReport,
  StockGroupTotals,
  StockPiece,
  StockSource,
} from "./outstanding-stock-report";

/**
 * The Outstanding Stock Report as a print-ready .xlsx, three sheets:
 *
 *   Summary    every supplier and weaver in sales order — #1 sells the most —
 *              with what they sold and what of theirs is still in stock.
 *   Suppliers  one block per supplier, in that same order: a title bar, a
 *              line of figures, then every piece still in stock (oldest first)
 *              with an empty "Found" column to tick while walking the racks.
 *              Each supplier starts on a new printed page.
 *   Weavers    the same, per weaver.
 *
 * Written here rather than through the generic buildReportWorkbook walker
 * because the order and the grouping are the point of this report, and the
 * walker can only lay out flat tables.
 */

// Brand palette — the same values the on-screen outstanding export uses.
const C = {
  burgundy: "FF6E0F2D",
  wine: "FF4A061B",
  white: "FFFFFFFF",
  ink: "FF1D1814",
  muted: "FF4F4A45",
  cream: "FFF5E8D0",
  zebra: "FFFAF8F6",
  rule: "FFD9D2C8",
  gold: "FFF7EEDA",
  green: "FF1E6640",
  red: "FFB02A1C",
} as const;

/** Rupees in lakh/crore grouping — Excel has none of its own. */
const MONEY = '[>=10000000]"₹"#\\,##\\,##\\,##0;[>=100000]"₹"#\\,##\\,##0;"₹"#,##0';
const COUNT = "#,##0";
const PCT = "0%";
const DATE = "dd-mmm-yyyy";

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const rupees = (n: number) => `₹${inr.format(Math.round(n))}`;

/** "5 Dec 2026, 9:00 am" in IST, whatever timezone the server runs in. */
function stamp(d: Date): string {
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The IST calendar day as a midnight-UTC Date. Excel shows a cell's date in
 * UTC, so a purchase saved at IST midnight (18:30 UTC the evening before)
 * would otherwise print one day early.
 */
function istDay(d: Date): Date {
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}

const thin: Partial<ExcelJS.Border> = { style: "thin", color: { argb: C.rule } };
const box: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin };
const fill = (argb: string): ExcelJS.Fill => ({
  type: "pattern",
  pattern: "solid",
  fgColor: { argb },
});

interface Col {
  header: string;
  width: number;
  align?: "left" | "right" | "center";
  numFmt?: string;
}

function setupPrint(sheet: ExcelJS.Worksheet, title: string): void {
  sheet.pageSetup = {
    ...sheet.pageSetup,
    paperSize: 9, // A4
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.3 },
  };
  sheet.headerFooter = {
    oddFooter: `&L&8Beere Kesava & Brothers Silks — ${title}&R&8Page &P of &N`,
  };
}

/** A full-width bar of text across the sheet's columns. */
function bar(
  sheet: ExcelJS.Worksheet,
  width: number,
  text: string,
  style: {
    fill?: string;
    color?: string;
    bold?: boolean;
    size?: number;
    height?: number;
    italic?: boolean;
  },
): ExcelJS.Row {
  const row = sheet.addRow([text]);
  sheet.mergeCells(row.number, 1, row.number, width);
  const cell = row.getCell(1);
  cell.font = {
    bold: style.bold,
    italic: style.italic,
    size: style.size ?? 10,
    color: { argb: style.color ?? C.ink },
  };
  cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true, indent: 1 };
  if (style.fill) cell.fill = fill(style.fill);
  row.height = style.height ?? 18;
  return row;
}

function headerRow(sheet: ExcelJS.Worksheet, cols: Col[]): ExcelJS.Row {
  const row = sheet.addRow(cols.map((c) => c.header));
  row.eachCell((cell, i) => {
    cell.font = { bold: true, size: 9, color: { argb: C.white } };
    cell.fill = fill(C.wine);
    cell.border = box;
    cell.alignment = {
      vertical: "middle",
      horizontal: cols[i - 1]?.align ?? "left",
      wrapText: true,
    };
  });
  row.height = 20;
  return row;
}

function bodyRow(
  sheet: ExcelJS.Worksheet,
  cols: Col[],
  values: ExcelJS.CellValue[],
  zebra: boolean,
): ExcelJS.Row {
  const row = sheet.addRow(values);
  for (let i = 1; i <= cols.length; i++) {
    const cell = row.getCell(i);
    const col = cols[i - 1];
    cell.font = { size: 9, color: { argb: C.ink } };
    cell.border = box;
    cell.alignment = { vertical: "middle", horizontal: col.align ?? "left" };
    if (col.numFmt) cell.numFmt = col.numFmt;
    if (zebra) cell.fill = fill(C.zebra);
  }
  return row;
}

function totalRow(sheet: ExcelJS.Worksheet, cols: Col[], values: ExcelJS.CellValue[]): ExcelJS.Row {
  const row = sheet.addRow(values);
  for (let i = 1; i <= cols.length; i++) {
    const cell = row.getCell(i);
    const col = cols[i - 1];
    cell.font = { bold: true, size: 9, color: { argb: C.ink } };
    cell.fill = fill(C.gold);
    cell.border = box;
    cell.alignment = { vertical: "middle", horizontal: col.align ?? "left" };
    if (col.numFmt) cell.numFmt = col.numFmt;
  }
  row.height = 18;
  return row;
}

// ── Summary ──────────────────────────────────────────────────────────────────

function summaryCols(kind: "supplier" | "weaver"): Col[] {
  return [
    { header: "Rank", width: 6, align: "center" },
    { header: kind === "supplier" ? "Supplier" : "Weaver", width: 30 },
    { header: kind === "supplier" ? "Town" : "Code · Village", width: 20 },
    { header: "Received", width: 10, align: "right", numFmt: COUNT },
    { header: "Sold", width: 9, align: "right", numFmt: COUNT },
    { header: "Sell-through", width: 11, align: "right", numFmt: PCT },
    { header: "Sales ₹", width: 14, align: "right", numFmt: MONEY },
    { header: "In Stock", width: 10, align: "right", numFmt: COUNT },
    {
      header: kind === "supplier" ? "Stock Cost ₹" : "—",
      width: 14,
      align: "right",
      numFmt: MONEY,
    },
    { header: "Stock Value ₹", width: 14, align: "right", numFmt: MONEY },
    { header: "Oldest (days)", width: 11, align: "right", numFmt: COUNT },
  ];
}

function summaryTable(
  sheet: ExcelJS.Worksheet,
  kind: "supplier" | "weaver",
  sources: StockSource[],
  totals: StockGroupTotals,
): void {
  const cols = summaryCols(kind);
  const width = cols.length;
  const label = kind === "supplier" ? "SUPPLIERS" : "WEAVERS";
  bar(sheet, width, `${label} — ranked by sarees sold`, {
    fill: C.burgundy,
    color: C.white,
    bold: true,
    size: 11,
    height: 22,
  });

  if (sources.length === 0) {
    bar(
      sheet,
      width,
      kind === "supplier"
        ? "No external purchases recorded yet."
        : "No weaver sarees have passed QC yet, so there is no weaver stock to list.",
      { italic: true, color: C.muted },
    );
    return;
  }

  headerRow(sheet, cols);
  sources.forEach((s, i) => {
    const row = bodyRow(
      sheet,
      cols,
      [
        s.rank,
        s.name,
        s.detail,
        s.received,
        s.sold,
        s.sellThroughPct / 100,
        s.salesValue,
        s.inStock,
        kind === "supplier" ? s.stockCost : null,
        s.stockValue,
        s.inStock ? s.oldestDays : null,
      ],
      i % 2 === 1,
    );
    row.getCell(2).font = { size: 9, bold: true, color: { argb: C.ink } };
    if (s.inStock === 0) {
      row.getCell(8).value = "Sold out";
      row.getCell(8).font = { size: 9, bold: true, color: { argb: C.green } };
    }
  });
  totalRow(sheet, cols, [
    "",
    `${totals.sources} ${kind === "supplier" ? "suppliers" : "weavers"}`,
    "",
    totals.received,
    totals.sold,
    totals.received ? totals.sold / totals.received : 0,
    totals.salesValue,
    totals.inStock,
    kind === "supplier" ? totals.stockCost : null,
    totals.stockValue,
    null,
  ]);
}

function addSummarySheet(workbook: ExcelJS.Workbook, report: OutstandingStockReport): void {
  const sheet = workbook.addWorksheet("Summary", { views: [{ showGridLines: false }] });
  const cols = summaryCols("supplier");
  sheet.columns = cols.map((c) => ({ width: c.width }));
  setupPrint(sheet, "Outstanding Stock Report");
  const width = cols.length;

  bar(sheet, width, "Outstanding Stock Report", {
    bold: true,
    size: 16,
    color: C.burgundy,
    height: 28,
  });
  bar(sheet, width, `Generated ${stamp(report.generatedAt)}`, { color: C.muted, size: 9 });
  bar(
    sheet,
    width,
    "Suppliers and weavers are listed best-selling first: #1 has sold the most sarees. " +
      "The Suppliers and Weavers sheets list every piece still in stock, in the same order, one per page.",
    { color: C.muted, size: 9, height: 28 },
  );
  const s = report.supplierTotals;
  const w = report.weaverTotals;
  bar(
    sheet,
    width,
    `In stock: ${inr.format(s.inStock + w.inStock)} sarees  ·  ` +
      `from suppliers ${inr.format(s.inStock)} (cost ${rupees(s.stockCost)}, selling ${rupees(s.stockValue)})  ·  ` +
      `from weavers ${inr.format(w.inStock)} (selling ${rupees(w.stockValue)})`,
    { fill: C.cream, bold: true, size: 10, height: 22 },
  );
  sheet.addRow([]);
  summaryTable(sheet, "supplier", report.suppliers, s);
  sheet.addRow([]);
  summaryTable(sheet, "weaver", report.weavers, w);
}

// ── Per-source stock sheets ──────────────────────────────────────────────────

interface PieceCol extends Col {
  key: string;
  value: (p: StockPiece, i: number) => ExcelJS.CellValue;
  total?: (s: StockSource) => ExcelJS.CellValue;
}

/**
 * The piece table's columns. A detail column nobody has filled in (purchase
 * lines carry an optional colour that is rarely typed) is left out rather
 * than printed as a column of dashes.
 */
function pieceCols(kind: "supplier" | "weaver", sources: StockSource[]): PieceCol[] {
  const hasDetail = sources.some((s) => s.pieces.some((p) => p.detail !== "—"));
  const cols: (PieceCol | false)[] = [
    { key: "sno", header: "S.No", width: 6, align: "center", value: (_, i) => i + 1 },
    {
      key: "code",
      header: "Saree Code",
      width: 24,
      value: (p) => p.sareeId,
      total: (s) => `${inr.format(s.inStock)} pieces`,
    },
    { key: "type", header: "Saree Type", width: 26, value: (p) => p.sareeType },
    hasDetail && {
      key: "detail",
      header: kind === "supplier" ? "Colour" : "Design",
      width: 14,
      value: (p) => p.detail,
    },
    {
      key: "ref",
      header: kind === "supplier" ? "Bill No." : "Batch",
      width: 16,
      value: (p) => p.reference,
    },
    {
      key: "since",
      header: kind === "supplier" ? "Bought On" : "QC Date",
      width: 12,
      align: "center",
      numFmt: DATE,
      value: (p) => istDay(p.inSince),
    },
    {
      key: "days",
      header: "Days in Stock",
      width: 9,
      align: "right",
      numFmt: COUNT,
      value: (p) => p.daysInStock,
    },
    kind === "supplier" && {
      key: "cost",
      header: "Cost ₹",
      width: 12,
      align: "right",
      numFmt: MONEY,
      value: (p) => p.costPrice,
      total: (s) => s.stockCost,
    },
    {
      key: "sell",
      header: "Selling ₹",
      width: 12,
      align: "right",
      numFmt: MONEY,
      value: (p) => p.sellingPrice,
      total: (s) => s.stockValue,
    },
    { key: "note", header: "Note", width: 24, value: (p) => p.note },
    { key: "found", header: "Found ✓", width: 9, align: "center", value: () => "" },
  ];
  return cols.filter((c): c is PieceCol => c !== false);
}

function sourceFigures(s: StockSource, kind: "supplier" | "weaver"): string {
  const parts = [
    `Sold ${inr.format(s.sold)} of ${inr.format(s.received)} (${s.sellThroughPct}%)`,
    `Retail ${inr.format(s.retail)} · Wholesale ${inr.format(s.wholesale)}`,
    `Sales ${rupees(s.salesValue)}`,
    `In stock ${inr.format(s.inStock)}`,
  ];
  if (kind === "supplier" && s.stockCost !== null) parts.push(`Stock cost ${rupees(s.stockCost)}`);
  parts.push(`Stock value ${rupees(s.stockValue)}`);
  if (s.customerReturns) parts.push(`${s.customerReturns} customer return(s) held`);
  return parts.join("   ·   ");
}

function addStockSheet(
  workbook: ExcelJS.Workbook,
  report: OutstandingStockReport,
  kind: "supplier" | "weaver",
): void {
  const title = kind === "supplier" ? "Suppliers" : "Weavers";
  const sheet = workbook.addWorksheet(title, { views: [{ showGridLines: false }] });
  const sources = kind === "supplier" ? report.suppliers : report.weavers;
  const cols = pieceCols(kind, sources);
  sheet.columns = cols.map((c) => ({ width: c.width }));
  setupPrint(sheet, `Outstanding Stock — ${title}`);
  const width = cols.length;
  const daysCol = cols.findIndex((c) => c.key === "days") + 1;
  const withStock = sources.filter((s) => s.inStock > 0);
  const soldOut = sources.length - withStock.length;

  bar(sheet, width, `Outstanding Stock — ${title}, best-selling first`, {
    bold: true,
    size: 14,
    color: C.burgundy,
    height: 24,
  });
  bar(
    sheet,
    width,
    `Generated ${stamp(report.generatedAt)}  ·  ${withStock.length} with stock` +
      (soldOut ? `  ·  ${soldOut} sold out (listed on the Summary sheet)` : "") +
      "  ·  Pieces oldest first. Tick “Found” while checking the racks.",
    { color: C.muted, size: 9 },
  );

  if (withStock.length === 0) {
    sheet.addRow([]);
    bar(
      sheet,
      width,
      kind === "supplier"
        ? "Nothing from suppliers is in stock."
        : "No weaver sarees are in stock — none have passed QC yet.",
      { italic: true, color: C.muted },
    );
    return;
  }

  withStock.forEach((s, index) => {
    sheet.addRow([]);
    bar(sheet, width, `#${s.rank}   ${s.name}   ·   ${s.detail}`, {
      fill: C.burgundy,
      color: C.white,
      bold: true,
      size: 12,
      height: 24,
    });
    bar(sheet, width, sourceFigures(s, kind), { fill: C.cream, size: 9, height: 20 });
    headerRow(sheet, cols);

    s.pieces.forEach((p, i) => {
      const row = bodyRow(
        sheet,
        cols,
        cols.map((c) => c.value(p, i)),
        i % 2 === 1,
      );
      row.getCell(2).font = { size: 9, bold: true, color: { argb: C.ink } };
      // Anything sitting over 90 days is flagged — that is the stock to push.
      if (p.daysInStock > 90) {
        row.getCell(daysCol).font = { size: 9, bold: true, color: { argb: C.red } };
      }
    });

    const last = totalRow(
      sheet,
      cols,
      cols.map((c) => (c.total ? c.total(s) : "")),
    );
    // Next supplier starts on a fresh printed page.
    if (index < withStock.length - 1) last.addPageBreak();
  });
}

export async function buildOutstandingStockWorkbook(
  report: OutstandingStockReport,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Beere Kesava & Brothers Silks ERP";
  workbook.created = report.generatedAt;

  addSummarySheet(workbook, report);
  addStockSheet(workbook, report, "supplier");
  addStockSheet(workbook, report, "weaver");

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
