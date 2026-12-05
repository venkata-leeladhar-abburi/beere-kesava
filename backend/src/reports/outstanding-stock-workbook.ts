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

/** Column width that fits the longest text, within sane bounds. */
function fitWidth(texts: string[], min: number, max: number): number {
  return Math.min(max, Math.max(min, ...texts.map((t) => t.length + 3)));
}

/**
 * Both summary tables share one set of columns, so the name and town columns
 * are sized to the longest value across suppliers and weavers alike — a town
 * like "DHARMAVARAM, Andhra Pradesh" must never be clipped.
 */
function summaryCols(kind: "supplier" | "weaver", report: OutstandingStockReport): Col[] {
  const all = [...report.suppliers, ...report.weavers];
  return [
    { header: "Rank", width: 6, align: "center" },
    {
      header: kind === "supplier" ? "Supplier" : "Weaver",
      width: fitWidth(
        all.map((x) => x.name),
        24,
        48,
      ),
    },
    {
      header: kind === "supplier" ? "Town" : "Code · Village",
      width: fitWidth(
        all.map((x) => x.detail),
        18,
        44,
      ),
    },
    { header: "Received", width: 11, align: "right", numFmt: COUNT },
    { header: "Sold", width: 9, align: "right", numFmt: COUNT },
    { header: "Sell-through", width: 13, align: "right", numFmt: PCT },
    { header: "Sales ₹", width: 15, align: "right", numFmt: MONEY },
    { header: "In Stock", width: 10, align: "right", numFmt: COUNT },
    {
      header: kind === "supplier" ? "Stock Cost ₹" : "—",
      width: 15,
      align: "right",
      numFmt: MONEY,
    },
    { header: "Stock Value ₹", width: 15, align: "right", numFmt: MONEY },
    { header: "Oldest (days)", width: 14, align: "right", numFmt: COUNT },
  ];
}

function summaryTable(
  sheet: ExcelJS.Worksheet,
  report: OutstandingStockReport,
  kind: "supplier" | "weaver",
  sources: StockSource[],
  totals: StockGroupTotals,
): void {
  const cols = summaryCols(kind, report);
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
  const cols = summaryCols("supplier", report);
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
  summaryTable(sheet, report, "supplier", report.suppliers, s);
  sheet.addRow([]);
  summaryTable(sheet, report, "weaver", report.weavers, w);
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

/** The hidden sheet behind the dropdowns and search boxes. */
const LOOKUP_SHEET = "Lookup";

/**
 * Where one stock sheet keeps its lookup lists on the hidden Lookup sheet:
 * suppliers in A–E, weavers in G–K, so the two never overlap.
 *   jump    dropdown label ("#1 RAVI SILKS") → row of that block's title bar
 *   search  searchable text (code + name, or name + town) → row, label
 */
const LOOKUP_COLS = {
  supplier: { jumpLabel: "A", jumpRow: "B", text: "C", row: "D", label: "E" },
  weaver: { jumpLabel: "G", jumpRow: "H", text: "I", row: "J", label: "K" },
} as const;

/** Cells of the hidden Lookup sheet, collected while the stock sheets are written. */
type LookupCells = Map<string, string | number>;

/** An in-workbook link target, "#Suppliers!A12". */
const at = (sheetName: string, row: number) => `#${sheetName}!A${row}`;

/**
 * An in-workbook link as a HYPERLINK formula, with the text cached so it
 * shows even where formulas are not run. Not ExcelJS's own hyperlink value:
 * that also writes an external relationship to the same target, which Excel
 * can try to open as a file instead of jumping within the workbook.
 */
function link(cell: ExcelJS.Cell, text: string, target: string, color: string = C.burgundy): void {
  const quoted = (v: string) => `"${v.replace(/"/g, '""')}"`;
  cell.value = { formula: `HYPERLINK(${quoted(target)},${quoted(text)})`, result: text };
  cell.font = { ...cell.font, underline: true, color: { argb: color } };
}

/**
 * Rows 1–5 of a stock sheet, frozen so they stay on screen while scrolling:
 * the title, a dropdown that jumps to any supplier, and a search box that
 * finds a saree code (or part of one — its serial, its bill) or a name.
 *
 * Both are formulas over the hidden Lookup sheet, so they work wherever the
 * file is opened in a spreadsheet app (Excel, Excel on a phone); a plain
 * preview that cannot run formulas still has the clickable index below.
 */
function addNavigator(
  sheet: ExcelJS.Worksheet,
  width: number,
  kind: "supplier" | "weaver",
  firstLabel: string,
  count: number,
): void {
  const L = LOOKUP_COLS[kind];
  const who = kind === "supplier" ? "supplier" : "weaver";
  const self = sheet.name;
  const label = (row: number, text: string) => {
    sheet.mergeCells(row, 1, row, 2);
    const cell = sheet.getCell(row, 1);
    cell.value = text;
    cell.font = { bold: true, size: 10, color: { argb: C.burgundy } };
    cell.alignment = { vertical: "middle", horizontal: "right", indent: 1 };
  };
  const input = (row: number): ExcelJS.Cell => {
    sheet.mergeCells(row, 3, row, 5);
    const cell = sheet.getCell(row, 3);
    cell.font = { bold: true, size: 10, color: { argb: C.ink } };
    cell.fill = fill(C.gold);
    cell.border = {
      top: { style: "medium", color: { argb: C.burgundy } },
      left: { style: "medium", color: { argb: C.burgundy } },
      bottom: { style: "medium", color: { argb: C.burgundy } },
      right: { style: "medium", color: { argb: C.burgundy } },
    };
    cell.alignment = { vertical: "middle", indent: 1 };
    return cell;
  };
  const output = (row: number, formula: string, result: string): void => {
    sheet.mergeCells(row, 6, row, width);
    const cell = sheet.getCell(row, 6);
    cell.value = { formula, result };
    cell.font = { bold: true, underline: true, size: 10, color: { argb: C.burgundy } };
    cell.alignment = { vertical: "middle", indent: 1 };
  };

  // Row 3 — jump to a supplier.
  sheet.getRow(3).height = 24;
  label(3, `Go to ${who} ▸`);
  const pick = input(3);
  pick.value = firstLabel;
  pick.dataValidation = {
    type: "list",
    allowBlank: true,
    formulae: [`${LOOKUP_SHEET}!$${L.jumpLabel}$1:$${L.jumpLabel}$${count}`],
    showErrorMessage: true,
    errorTitle: "Pick from the list",
    error: `Choose a ${who} from the dropdown.`,
  };
  const jump = `VLOOKUP(C3,${LOOKUP_SHEET}!$${L.jumpLabel}:$${L.jumpRow},2,FALSE)`;
  output(
    3,
    `IF(C3="","Pick a ${who} from the list",IFERROR(HYPERLINK("#${self}!A"&${jump},"Open "&C3&"  ➜"),"Pick a ${who} from the list"))`,
    `Open ${firstLabel}  ➜`,
  );

  // Row 4 — search a code or a name.
  sheet.getRow(4).height = 24;
  label(4, "Search code / name ▸");
  input(4);
  const match = `MATCH("*"&C4&"*",${LOOKUP_SHEET}!$${L.text}:$${L.text},0)`;
  output(
    4,
    `IF(C4="","Type a saree code, serial or ${who} name in the box, then press Enter",` +
      `IFERROR(HYPERLINK("#${self}!A"&INDEX(${LOOKUP_SHEET}!$${L.row}:$${L.row},${match}),` +
      `"Found "&INDEX(${LOOKUP_SHEET}!$${L.label}:$${L.label},${match})&"  ➜ click to open"),"No match for "&C4))`,
    `Type a saree code, serial or ${who} name in the box, then press Enter`,
  );

  bar(
    sheet,
    width,
    `Pick a ${who} or type in a box, then click the link beside it. ` +
      "Or click a name in the index below. Every block has an “▲ Index” link back up.",
    { color: C.muted, size: 8, italic: true, height: 16 },
  );
}

function addStockSheet(
  workbook: ExcelJS.Workbook,
  lookup: LookupCells,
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
  const L = LOOKUP_COLS[kind];
  const jumpLabel = (s: StockSource) => `#${s.rank} ${s.name}`;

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

  addNavigator(sheet, width, kind, jumpLabel(withStock[0]), withStock.length);
  sheet.views = [{ state: "frozen", ySplit: 5, showGridLines: false }];

  // ── Index: every source with stock, one click to its block ──
  sheet.addRow([]);
  const indexTitle = bar(
    sheet,
    width,
    `${kind === "supplier" ? "SUPPLIER" : "WEAVER"} INDEX — click a name to jump to its stock`,
    { fill: C.burgundy, color: C.white, bold: true, size: 11, height: 22 },
  );
  const indexCols: Col[] = [
    { header: "Rank", width: 0, align: "center" },
    { header: kind === "supplier" ? "Supplier" : "Weaver", width: 0 },
    { header: "", width: 0 },
    { header: kind === "supplier" ? "Town" : "Code · Village", width: 0 },
    { header: "", width: 0 },
    { header: "Sold", width: 0, align: "right", numFmt: COUNT },
    { header: "In Stock", width: 0, align: "right", numFmt: COUNT },
    { header: "Stock Value ₹", width: 0, align: "right", numFmt: MONEY },
  ];
  const indexHeader = headerRow(sheet, indexCols);
  sheet.mergeCells(indexHeader.number, 2, indexHeader.number, 3);
  sheet.mergeCells(indexHeader.number, 4, indexHeader.number, 5);
  const indexLinks: { cell: ExcelJS.Cell; source: StockSource }[] = [];
  withStock.forEach((s, i) => {
    const row = bodyRow(
      sheet,
      indexCols,
      [s.rank, s.name, "", s.detail, "", s.sold, s.inStock, s.stockValue],
      i % 2 === 1,
    );
    sheet.mergeCells(row.number, 2, row.number, 3);
    sheet.mergeCells(row.number, 4, row.number, 5);
    indexLinks.push({ cell: row.getCell(2), source: s });
  });
  // The blocks start on a fresh page, after the index.
  sheet.lastRow!.addPageBreak();

  const blockRow = new Map<StockSource, number>();
  let lookupRow = 0;
  const searchRow = (text: string, row: number, label: string) => {
    lookupRow += 1;
    lookup.set(`${L.text}${lookupRow}`, text);
    lookup.set(`${L.row}${lookupRow}`, row);
    lookup.set(`${L.label}${lookupRow}`, label);
  };

  withStock.forEach((s, index) => {
    sheet.addRow([]);
    const titleRow = sheet.addRow([`#${s.rank}   ${s.name}   ·   ${s.detail}`]);
    sheet.mergeCells(titleRow.number, 1, titleRow.number, width - 1);
    for (let c = 1; c <= width; c++) titleRow.getCell(c).fill = fill(C.burgundy);
    const titleCell = titleRow.getCell(1);
    titleCell.font = { bold: true, size: 12, color: { argb: C.white } };
    titleCell.alignment = { vertical: "middle", indent: 1 };
    const back = titleRow.getCell(width);
    link(back, "▲ Index", at(sheet.name, indexTitle.number), C.white);
    back.font = { ...back.font, size: 9, bold: true };
    back.alignment = { vertical: "middle", horizontal: "center" };
    titleRow.height = 24;
    blockRow.set(s, titleRow.number);
    searchRow(`${s.name} ${s.detail}`, titleRow.number, jumpLabel(s));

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
      searchRow(
        `${p.sareeId} ${p.reference} ${s.name}`,
        row.number,
        `${p.sareeId} (${jumpLabel(s)})`,
      );
    });

    const last = totalRow(
      sheet,
      cols,
      cols.map((c) => (c.total ? c.total(s) : "")),
    );
    // Next supplier starts on a fresh printed page.
    if (index < withStock.length - 1) last.addPageBreak();
  });

  // Now every block's row is known: wire up the index links and the dropdown list.
  for (const { cell, source } of indexLinks) {
    link(cell, source.name, at(sheet.name, blockRow.get(source)!));
    cell.font = { ...cell.font, bold: true, size: 9 };
  }
  withStock.forEach((s, i) => {
    lookup.set(`${L.jumpLabel}${i + 1}`, jumpLabel(s));
    lookup.set(`${L.jumpRow}${i + 1}`, blockRow.get(s)!);
  });
}

export async function buildOutstandingStockWorkbook(
  report: OutstandingStockReport,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Beere Kesava & Brothers Silks ERP";
  workbook.created = report.generatedAt;
  // The jump and search cells are formulas: have Excel work them out on open.
  workbook.calcProperties.fullCalcOnLoad = true;

  const lookup: LookupCells = new Map();
  addSummarySheet(workbook, report);
  addStockSheet(workbook, lookup, report, "supplier");
  addStockSheet(workbook, lookup, report, "weaver");

  // Written last so it sits after the visible sheets; hidden, it is only the
  // list behind the dropdowns and the text the search boxes look through.
  const sheet = workbook.addWorksheet(LOOKUP_SHEET, { state: "hidden" });
  for (const [address, value] of lookup) sheet.getCell(address).value = value;

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
