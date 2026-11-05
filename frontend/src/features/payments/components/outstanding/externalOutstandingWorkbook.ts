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
 * The columns themselves are NOT declared here: they come from
 * externalOutstandingColumns, which the CSV and the printed sheet also read,
 * so the three outputs can no longer drift apart. This file only decides how
 * a column is dressed — fills, tones, number formats, widths, print setup.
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
import type { PurchaseOutstanding } from "@/features/customers";
import {
  isNumeric,
  purchaseColumns,
  sareeColumns,
  type ReportColumn,
} from "./externalOutstandingColumns";
import {
  billState,
  filterSummary,
  formatStamp,
  listedUnsold,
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

/**
 * Rupees in the Indian numbering system — ₹38,97,716, not ₹3,897,716.
 *
 * Excel has no lakh/crore grouping of its own: `#,##0` always groups in
 * thousands. The standard workaround is a three-section CONDITIONAL format —
 * one section for crores, one for lakhs, one for everything below a lakh —
 * with the inner separators escaped as `\,` so they are literal text rather
 * than another thousands group. The sections must stay in descending order,
 * because Excel takes the first whose condition holds.
 */
const MONEY = '[>=10000000]"₹"#\\,##\\,##\\,##0;[>=100000]"₹"#\\,##\\,##0;"₹"#,##0';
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

/** One body cell, dressed by the column's kind and any per-key emphasis. */
function cellFor<T>(col: ReportColumn<T>, row: T, i: number, extra?: CellStyle): Cell {
  const v = col.value(row);
  if (col.kind === "money") return money(Number(v), i, extra);
  if (col.kind === "count") return count(Number(v), i, extra);
  // Deliberately empty and boxed — a ruled square to tick in pen.
  if (col.kind === "tick") return { v: "", s: { ...body(i), border: true } };
  return text(String(v), i, extra);
}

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

/** The header row for a column list — right-aligned over the figure columns. */
const headerRowFor = <T>(cols: ReportColumn<T>[]): Row =>
  cols.map((c) => ({ v: c.head, s: isNumeric(c) ? thNum : th }));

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
    widths: [34, 14, 13, 10, 14, 18],
    rows,
    freeze: { rows: 3 },
    autoFilterRow: headerRow,
    print: PRINT(3),
  };
}

// ── Sheet 2 — Purchases ──────────────────────────────────────────────────────

function purchasesSheet(report: ExternalOutstandingReport): Sheet {
  const cols = purchaseColumns(report);
  const rows: Row[] = [
    ...banner(report, "Purchases — bill by bill", cols.length),
    headerRowFor(cols),
  ];

  report.purchases.forEach((p, i) => {
    const state = billState(p);
    const stateTone = state === "paid" ? tone.good : state === "partial" ? tone.warn : tone.bad;
    rows.push(cols.map((c) => cellFor(c, p, i, purchaseTone(c.key, p, stateTone))));
  });

  rows.push(totalsRow(cols, report));

  return {
    name: "Purchases",
    widths: cols.map((c) => c.width),
    rows,
    freeze: { rows: 4, cols: 1 },
    autoFilterRow: 4,
    print: PRINT(4),
  };
}

/** Per-column emphasis on a bill row — the figures that carry the meaning. */
function purchaseTone(
  key: string,
  p: PurchaseOutstanding,
  stateTone: CellStyle
): CellStyle | undefined {
  switch (key) {
    case "id":
      return { bold: true, color: C.burgundy };
    case "supplier":
      return { bold: true };
    case "state":
      return { ...stateTone, align: "center" };
    case "due":
      return p.dueAmount > 0 ? stateTone : tone.good;
    case "sold":
      return { color: C.greenInk };
    case "unsold":
      return listedUnsold(p) > 0 ? { color: C.redInk, bold: true } : undefined;
    case "custReturns":
      return p.returnedCount > 0 ? { color: C.amberInk } : undefined;
    default:
      return undefined;
  }
}

/** The closing row of figures, styled so it reads as a total, not a record. */
function totalsRow(
  cols: ReportColumn<PurchaseOutstanding>[],
  report: ExternalOutstandingReport
): Row {
  const { totals } = report;
  const tStyle: CellStyle = { bold: true, size: 10, color: C.white, fill: C.wine, border: true };

  // The label runs across every column before the first one that totals, so
  // the row opens with a sentence rather than a line of blanks.
  const firstTotal = cols.findIndex((c) => c.total);
  const span = firstTotal === -1 ? cols.length : firstTotal;
  const row: Row = [{ v: `TOTAL — ${totals.purchases} purchases`, s: tStyle, span }];

  for (const c of cols.slice(span)) {
    row.push(
      c.total
        ? { v: c.total(totals), s: { ...tStyle, numFmt: c.kind === "money" ? MONEY : COUNT } }
        : { v: "", s: tStyle }
    );
  }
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
  const cols = sareeColumns(report, mode);
  const rows: Row[] = [...banner(report, sheetTitle, cols.length), headerRowFor(cols)];

  lines.forEach((l, i) => {
    rows.push(cols.map((c) => cellFor(c, l, i, sareeTone(c.key, l, outstanding))));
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

function sareeTone(key: string, l: ReportSareeLine, outstanding: boolean): CellStyle | undefined {
  switch (key) {
    case "code":
      return { bold: true, color: C.burgundy };
    case "ageBand":
      return { ...(AGE_TONE[l.ageBand] ?? {}), align: "center" };
    case "channel":
      return { color: C.greenInk };
    case "price":
      return outstanding ? undefined : tone.good;
    default:
      return undefined;
  }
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
