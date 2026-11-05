/**
 * externalOutstandingWorkbook — the downloadable .xlsx.
 * ═══════════════════════════════════════════════════════════════════════════
 * Four sheets, in the order the client works through them:
 *
 *   1. Summary            what was exported, the filters, and the totals.
 *   2. Purchases          one row per bill — the money view.
 *   3. Outstanding Sarees one row per piece still in stock, with an empty
 *                         "Found ✓" column to tick while walking the racks.
 *   4. Sold Sarees        one row per piece sold — the other side of the tally.
 *
 * Every sheet is print-ready as it stands: landscape, fitted to one page
 * wide, header row frozen on screen AND reprinted at the top of every printed
 * page, autofilter on, and columns sized from the real content so nothing
 * arrives as `####`.
 */
import {
  downloadWorkbook,
  type Cell,
  type CellStyle,
  type Row,
  type Sheet,
} from "@/shared/ui/data/styledWorkbook";
import { boughtCount } from "@/features/customers";
import {
  BILL_STATE_LABEL,
  billState,
  filterSummary,
  formatStamp,
  listedUnsold,
  listedUnsoldCost,
  listedUnsoldValue,
  reportFileStem,
  type ExternalOutstandingReport,
  type ReportSareeLine,
} from "./externalOutstandingReport";

// ── Palette ──────────────────────────────────────────────────────────────────
// Brand colours as Excel wants them: RRGGBB, no alpha, no "#". Fills are the
// pale end of each ramp so black body text stays readable on paper and on a
// photocopy; the saturated end is used only behind white header text.
const C = {
  burgundy: "6E0F2D",
  wine: "4A061B",
  white: "FFFFFF",
  ink: "1D1814",
  muted: "4F4A45",
  cream: "F5E8D0",
  zebra: "FAF8F6",
  rule: "D9D2C8",
  greenInk: "1E6640",
  greenFill: "E6F2EA",
  redInk: "B02A1C",
  redFill: "FBE8E5",
  amberInk: "9A5B00",
  amberFill: "FDF1E0",
  goldFill: "F7EEDA",
} as const;

const MONEY = '"₹"#,##0';
const COUNT = "#,##0";

// ── Reusable cell styles ─────────────────────────────────────────────────────
const title: CellStyle = {
  bold: true,
  size: 15,
  color: C.white,
  fill: C.burgundy,
  align: "left",
  vAlign: "middle",
};
const subtitle: CellStyle = { size: 10, color: C.white, fill: C.wine, vAlign: "middle" };
const th: CellStyle = {
  bold: true,
  size: 10,
  color: C.white,
  fill: C.burgundy,
  border: true,
  wrap: true,
  align: "left",
  vAlign: "middle",
};
const thNum: CellStyle = { ...th, align: "right" };
const td: CellStyle = { border: true, size: 10, color: C.ink, vAlign: "middle" };
const tdZebra: CellStyle = { ...td, fill: C.zebra };
const sectionHead: CellStyle = { bold: true, size: 11, color: C.burgundy, fill: C.cream };
const label: CellStyle = { size: 10, color: C.muted };
const value: CellStyle = { bold: true, size: 10, color: C.ink };

/** Body cell, alternating fill, with any extra style layered on top. */
const body = (rowIndex: number, extra?: CellStyle): CellStyle => ({
  ...(rowIndex % 2 ? tdZebra : td),
  ...extra,
});

const money = (v: number, rowIndex: number, extra?: CellStyle): Cell => ({
  v,
  s: { ...body(rowIndex, extra), numFmt: MONEY, align: "right" },
});
const count = (v: number, rowIndex: number, extra?: CellStyle): Cell => ({
  v,
  s: { ...body(rowIndex, extra), numFmt: COUNT, align: "right" },
});
const text = (v: string, rowIndex: number, extra?: CellStyle): Cell => ({
  v,
  s: body(rowIndex, extra),
});

/** Emphasis for a figure that is the point of its column. */
const tone = {
  good: { color: C.greenInk, fill: C.greenFill, bold: true },
  bad: { color: C.redInk, fill: C.redFill, bold: true },
  warn: { color: C.amberInk, fill: C.amberFill, bold: true },
} satisfies Record<string, CellStyle>;

const AGE_TONE: Record<string, CellStyle> = {
  "0–30 days": { color: C.greenInk, fill: C.greenFill },
  "31–60 days": { color: C.amberInk, fill: C.goldFill },
  "61–90 days": { color: C.amberInk, fill: C.amberFill },
  "Over 90 days": { color: C.redInk, fill: C.redFill, bold: true },
};

// ── Sheet banner ─────────────────────────────────────────────────────────────

/**
 * The three-row banner every sheet opens with. Rows 1–3 are also the rows
 * reprinted at the top of each printed page, together with the column header
 * on row 4 — so a sheet that runs to twelve pages says what it is on all
 * twelve.
 */
function banner(report: ExternalOutstandingReport, sheetTitle: string, width: number): Row[] {
  return [
    [{ v: `Beere Kesava & Brothers — ${sheetTitle}`, s: title, span: width }],
    [{ v: filterSummary(report.filters), s: subtitle, span: width }],
    [
      {
        v: `Generated ${formatStamp(report.generatedAt)}   ·   ${report.totals.purchases} purchases   ·   ${report.totals.unsold} sarees outstanding`,
        s: { size: 9, color: C.muted, vAlign: "middle" },
        span: width,
      },
    ],
  ];
}

const PRINT = (repeatThrough: number) =>
  ({
    orientation: "landscape",
    fitToWidth: true,
    repeatRows: [1, repeatThrough],
    footer: '&L&"Calibri"&8Beere Kesava & Brothers — stock check&R&"Calibri"&8Page &P of &N',
  }) satisfies Sheet["print"];

// ── Sheet 1 — Summary ────────────────────────────────────────────────────────

function summarySheet(report: ExternalOutstandingReport): Sheet {
  const { totals, filters } = report;
  const rows: Row[] = [...banner(report, "External Purchases Outstanding", 6), []];

  const kv = (l: string, v: Cell | string | number): Row => [{ v: l, s: label }, v];
  const num = (v: number, extra?: CellStyle): Cell => ({
    v,
    s: { ...value, numFmt: COUNT, align: "left", ...extra },
  });
  const amt = (v: number, extra?: CellStyle): Cell => ({
    v,
    s: { ...value, numFmt: MONEY, align: "left", ...extra },
  });

  rows.push([{ v: "FILTERS APPLIED", s: sectionHead, span: 6 }]);
  rows.push(kv("Supplier", { v: filters.supplier, s: value }));
  rows.push(kv("Purchase", { v: filters.purchase, s: value }));
  rows.push(kv("Ageing", { v: filters.ageing, s: value }));
  rows.push(kv("Search", { v: filters.search || "—", s: value }));
  rows.push([]);

  rows.push([{ v: "STOCK", s: sectionHead, span: 6 }]);
  rows.push(kv("Purchases in this report", num(totals.purchases)));
  rows.push(kv("Sarees purchased", num(totals.bought)));
  rows.push(kv("Sold", num(totals.sold, tone.good)));
  rows.push(kv("Outstanding (still in stock)", num(totals.unsold, tone.bad)));
  rows.push(kv("Returned by customers", num(totals.customerReturns, tone.warn)));
  rows.push(kv("Sent back to supplier", num(totals.supplierReturns)));
  rows.push([]);

  rows.push([{ v: "MONEY", s: sectionHead, span: 6 }]);
  rows.push(kv("Bill amount", amt(totals.billAmount)));
  rows.push(kv("Paid to suppliers", amt(totals.paid, tone.good)));
  rows.push(kv("Bill amount still due", amt(totals.due, totals.due > 0 ? tone.bad : tone.good)));
  if (report.showCost) rows.push(kv("Unsold stock at cost", amt(totals.unsoldCost)));
  rows.push(kv("Unsold stock at sale value", amt(totals.unsoldValue)));

  if (report.unconfirmedPaid.count > 0) {
    rows.push([]);
    rows.push([
      {
        v:
          `NOTE — ${report.unconfirmedPaid.count} ${report.unconfirmedPaid.count === 1 ? "bill is" : "bills are"} marked paid with no supplier ` +
          `payment recorded (₹${report.unconfirmedPaid.amount.toLocaleString("en-IN")}). "Bill amount still due" treats them as paid.`,
        s: { size: 10, color: C.amberInk, fill: C.amberFill, wrap: true, border: true },
        span: 6,
      },
    ]);
  }

  rows.push([]);
  rows.push([{ v: "BY SUPPLIER", s: sectionHead, span: 6 }]);
  const headerRow = rows.length + 1;
  rows.push([
    { v: "Supplier", s: th },
    { v: "Bills", s: thNum },
    { v: "Purchased", s: thNum },
    { v: "Sold", s: thNum },
    { v: "Outstanding", s: thNum },
    { v: "Bill Due", s: thNum },
  ]);
  report.bySupplier.forEach((s, i) => {
    rows.push([
      text(s.supplier, i, { bold: true }),
      count(s.purchases, i),
      count(s.bought, i),
      count(s.sold, i, { color: C.greenInk }),
      count(s.unsold, i, s.unsold > 0 ? { color: C.redInk, bold: true } : undefined),
      money(s.due, i, s.due > 0 ? tone.bad : undefined),
    ]);
  });

  return {
    name: "Summary",
    widths: [34, 12, 13, 10, 14, 16],
    rows,
    freeze: { rows: 3 },
    autoFilterRow: headerRow,
    print: PRINT(3),
  };
}

// ── Sheet 2 — Purchases ──────────────────────────────────────────────────────

function purchasesSheet(report: ExternalOutstandingReport): Sheet {
  const cols: { head: string; width: number; num?: boolean }[] = [
    { head: "Purchase ID", width: 28 },
    { head: "Supplier", width: 26 },
    { head: "Location", width: 24 },
    { head: "Invoice No", width: 15 },
    { head: "GST No", width: 18 },
    { head: "Purchase Date", width: 14 },
    { head: "Payment", width: 11 },
    { head: "Bill Amount", width: 14, num: true },
    { head: "Returns Credit", width: 14, num: true },
    { head: "Paid", width: 14, num: true },
    { head: "Bill Due", width: 14, num: true },
    { head: "Purchased", width: 11, num: true },
    { head: "Sold", width: 9, num: true },
    { head: "Outstanding", width: 12, num: true },
    { head: "Cust. Returns", width: 12, num: true },
    { head: "Sent Back", width: 11, num: true },
    ...(report.showCost ? [{ head: "Unsold Cost", width: 14, num: true }] : []),
    { head: "Unsold Sale Value", width: 16, num: true },
  ];

  const rows: Row[] = [
    ...banner(report, "Purchases — bill by bill", cols.length),
    cols.map((c) => ({ v: c.head, s: c.num ? thNum : th })),
  ];

  report.purchases.forEach((p, i) => {
    const state = billState(p);
    const stateTone = state === "paid" ? tone.good : state === "partial" ? tone.warn : tone.bad;
    const row: Row = [
      text(p.id, i, { bold: true, color: C.burgundy }),
      text(p.supplier, i, { bold: true }),
      text(p.location, i),
      text(p.invoiceNumber, i),
      text(p.gstNumber, i),
      text(p.date, i),
      { v: BILL_STATE_LABEL[state], s: { ...body(i), ...stateTone, align: "center" } },
      money(p.billAmount, i),
      money(p.creditedAmount, i),
      money(p.paidAmount, i),
      money(p.dueAmount, i, p.dueAmount > 0 ? stateTone : tone.good),
      count(boughtCount(p), i),
      count(p.soldCount, i, { color: C.greenInk }),
      count(listedUnsold(p), i, listedUnsold(p) > 0 ? { color: C.redInk, bold: true } : undefined),
      count(p.returnedCount, i, p.returnedCount > 0 ? { color: C.amberInk } : undefined),
      count(p.supplierReturnedCount, i),
    ];
    if (report.showCost) row.push(money(listedUnsoldCost(p), i));
    row.push(money(listedUnsoldValue(p), i));
    rows.push(row);
  });

  rows.push(totalsRow(cols.length, report, "purchases"));

  return {
    name: "Purchases",
    widths: cols.map((c) => c.width),
    rows,
    freeze: { rows: 4, cols: 1 },
    autoFilterRow: 4,
    print: PRINT(4),
  };
}

/** The closing row of figures, styled so it reads as a total, not a record. */
function totalsRow(width: number, report: ExternalOutstandingReport, sheet: "purchases"): Row {
  const { totals } = report;
  const tStyle: CellStyle = { bold: true, size: 10, color: C.white, fill: C.wine, border: true };
  const tNum = (v: number, numFmt: string): Cell => ({
    v,
    s: { ...tStyle, numFmt, align: "right" },
  });
  if (sheet !== "purchases") return [];
  const row: Row = [
    { v: `TOTAL — ${totals.purchases} purchases`, s: tStyle, span: 7 },
    tNum(totals.billAmount, MONEY),
    { v: "", s: tStyle },
    tNum(totals.paid, MONEY),
    tNum(totals.due, MONEY),
    tNum(totals.bought, COUNT),
    tNum(totals.sold, COUNT),
    tNum(totals.unsold, COUNT),
    tNum(totals.customerReturns, COUNT),
    tNum(totals.supplierReturns, COUNT),
  ];
  if (report.showCost) row.push(tNum(totals.unsoldCost, MONEY));
  row.push(tNum(totals.unsoldValue, MONEY));

  // Guard against the column list and the totals row drifting apart. Count
  // COLUMNS, not array entries: the label cell spans seven of them, so
  // measuring `row.length` would pad six phantom columns past the last real
  // one — widening the sheet, the autofilter and the printed page with it.
  const spanned = row.reduce<number>(
    (n, c) => n + (typeof c === "object" && c !== null && "span" in c ? (c.span ?? 1) : 1),
    0
  );
  for (let i = spanned; i < width; i++) row.push({ v: "", s: tStyle });
  return row;
}

// ── Sheets 3 & 4 — piece by piece ────────────────────────────────────────────

function sareeSheet({
  report,
  name,
  sheetTitle,
  lines,
  mode,
}: {
  report: ExternalOutstandingReport;
  name: string;
  sheetTitle: string;
  lines: ReportSareeLine[];
  mode: "outstanding" | "sold";
}): Sheet {
  const outstanding = mode === "outstanding";
  const cols: { head: string; width: number; num?: boolean }[] = [
    // The tick box comes first: on paper this is the column the hand moves
    // down, so it belongs at the left edge, not past the fold.
    ...(outstanding ? [{ head: "Found ✓", width: 9 }] : []),
    { head: "Saree Code", width: 22 },
    { head: "Supplier", width: 24 },
    { head: "Purchase ID", width: 28 },
    { head: "Invoice No", width: 14 },
    { head: "Saree Type", width: 30 },
    { head: "Design", width: 12 },
    { head: "Weight", width: 10 },
    ...(outstanding
      ? [
          { head: "QC Date", width: 13 },
          { head: "Days In Stock", width: 12, num: true },
          { head: "Ageing", width: 14 },
        ]
      : [
          { head: "Sold On", width: 14 },
          { head: "Sale Ref", width: 16 },
          { head: "Customer", width: 24 },
          { head: "Channel", width: 15 },
        ]),
    ...(report.showCost ? [{ head: "Cost", width: 12, num: true }] : []),
    outstanding
      ? { head: "Sale Price", width: 13, num: true }
      : { head: "Sold For", width: 13, num: true },
  ];

  const rows: Row[] = [
    ...banner(report, sheetTitle, cols.length),
    cols.map((c) => ({ v: c.head, s: c.num ? thNum : th })),
  ];

  lines.forEach((l, i) => {
    const row: Row = [];
    if (outstanding) {
      // Deliberately empty and boxed — a ruled square to tick in pen.
      row.push({ v: "", s: { ...body(i), border: true } });
    }
    row.push(
      text(l.sareeCode, i, { bold: true, color: C.burgundy }),
      text(l.supplier, i),
      text(l.purchaseId, i),
      text(l.invoiceNumber, i),
      text(l.sareeType, i),
      text(l.designCode, i),
      text(l.weight, i)
    );
    if (outstanding) {
      row.push(text(l.qcDate, i), count(l.ageDays, i), {
        v: l.ageBand,
        s: { ...body(i), ...(AGE_TONE[l.ageBand] ?? {}), align: "center" },
      });
    } else {
      row.push(
        text(l.saleDate || "—", i),
        text(l.saleRef || "—", i),
        text(l.customer || "—", i),
        text(l.status, i, { color: C.greenInk })
      );
    }
    if (report.showCost) row.push(money(l.costPrice, i));
    row.push(
      money(outstanding ? l.sellPrice : l.saleAmount, i, outstanding ? undefined : tone.good)
    );
    rows.push(row);
  });

  if (lines.length === 0) {
    rows.push([
      {
        v: outstanding
          ? "Nothing outstanding for the current filters."
          : "Nothing sold for the current filters.",
        s: { size: 10, color: C.muted, italic: true },
        span: cols.length,
      },
    ]);
  }

  return {
    name,
    widths: cols.map((c) => c.width),
    rows,
    // Freeze through the saree code so it stays visible while scrolling right.
    freeze: { rows: 4, cols: outstanding ? 2 : 1 },
    autoFilterRow: 4,
    print: PRINT(4),
  };
}

// ── Public entry point ───────────────────────────────────────────────────────

export function buildExternalOutstandingWorkbook(report: ExternalOutstandingReport): Sheet[] {
  return [
    summarySheet(report),
    purchasesSheet(report),
    sareeSheet({
      report,
      name: "Outstanding Sarees",
      sheetTitle: "Outstanding Sarees — stock check list",
      lines: report.unsold,
      mode: "outstanding",
    }),
    sareeSheet({
      report,
      name: "Sold Sarees",
      sheetTitle: "Sold Sarees",
      lines: report.sold,
      mode: "sold",
    }),
  ];
}

export function downloadExternalOutstandingWorkbook(
  report: ExternalOutstandingReport
): Promise<void> {
  return downloadWorkbook(
    `${reportFileStem(report)}.xlsx`,
    buildExternalOutstandingWorkbook(report)
  );
}
