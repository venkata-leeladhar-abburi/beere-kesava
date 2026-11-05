/**
 * externalOutstandingColumns — ONE column list, three outputs.
 * ═══════════════════════════════════════════════════════════════════════════
 * The .xlsx, the CSV and the printed sheet used to each declare their own
 * columns, so the client opened three files and saw three different reports —
 * the CSV in particular carried only bill-level figures and a pipe-joined
 * string of codes. Every column any of the three shows is now declared once,
 * here, and each output renders the same list in its own skin:
 *
 *   .xlsx   → `width` (Excel characters), styled cells, real numbers
 *   .csv    → every column, raw values, no styling
 *   print   → `mm`, and a column with `mm: 0` is left off paper
 *
 * `mm: 0` is the single sanctioned difference, and it exists only on the
 * bill-level table: eighteen columns do not fit across 267mm of landscape A4
 * without the Purchase ID wrapping onto three lines. The piece-level
 * lists — the ones the stock check is actually done against — are identical
 * in all three.
 *
 * COLUMN ORDER IS DELIBERATE. Cost and sale price sit immediately after the
 * saree type, because that is the pair a buyer reads together when they look
 * at a piece on the rack: what it is, what it cost, what it sells for.
 */
import { boughtCount, type PurchaseOutstanding } from "@/features/customers";
import {
  BILL_STATE_LABEL,
  billState,
  listedUnsold,
  listedUnsoldCost,
  listedUnsoldValue,
  type ExternalOutstandingReport,
  type ReportSareeLine,
  type ReportTotals,
} from "./externalOutstandingReport";

/** How a cell is rendered and aligned, in whichever output is drawing it. */
export type ColumnKind =
  | "text"
  /** Monospaced identifier — saree code, purchase id, sale ref. */
  | "code"
  /** Whole number, right-aligned. */
  | "count"
  /** Rupee figure, right-aligned. Carried as a NUMBER, never a string. */
  | "money"
  /** The empty ruled square the stock-checker ticks in pen. */
  | "tick";

export interface ReportColumn<T> {
  key: string;
  head: string;
  kind: ColumnKind;
  /** Excel column width, in characters. */
  width: number;
  /** Printed width in mm. 0 keeps the column off paper (bill table only). */
  mm: number;
  value: (row: T) => string | number;
  /** The figure the closing totals row shows under this column, if any. */
  total?: (totals: ReportTotals) => number;
}

export const isNumeric = (c: { kind: ColumnKind }) => c.kind === "count" || c.kind === "money";

// ── Bill-level columns — the Purchases table ─────────────────────────────────

export function purchaseColumns(
  report: ExternalOutstandingReport
): ReportColumn<PurchaseOutstanding>[] {
  return [
    { key: "id", head: "Purchase ID", kind: "code", width: 28, mm: 32, value: (p) => p.id },
    {
      key: "supplier",
      head: "Supplier",
      kind: "text",
      width: 26,
      mm: 24,
      value: (p) => p.supplier,
    },
    // Off paper: recoverable from the supplier, and 24mm each is the
    // difference between a readable sheet and a wrapped one.
    { key: "location", head: "Location", kind: "text", width: 24, mm: 0, value: (p) => p.location },
    {
      key: "invoice",
      head: "Invoice No",
      kind: "text",
      width: 15,
      mm: 14,
      value: (p) => p.invoiceNumber,
    },
    { key: "gst", head: "GST No", kind: "text", width: 18, mm: 0, value: (p) => p.gstNumber },
    {
      key: "date",
      head: "Purchase Date",
      kind: "text",
      width: 14,
      mm: 16,
      value: (p) => p.date,
    },
    {
      key: "state",
      head: "Payment",
      kind: "text",
      width: 11,
      mm: 15,
      value: (p) => BILL_STATE_LABEL[billState(p)],
    },
    {
      key: "billAmount",
      head: "Bill Amount",
      kind: "money",
      width: 16,
      mm: 20,
      value: (p) => p.billAmount,
      total: (t) => t.billAmount,
    },
    {
      key: "credited",
      head: "Returns Credit",
      kind: "money",
      width: 16,
      mm: 0,
      value: (p) => p.creditedAmount,
    },
    {
      key: "paid",
      head: "Paid",
      kind: "money",
      width: 16,
      mm: 18,
      value: (p) => p.paidAmount,
      total: (t) => t.paid,
    },
    {
      key: "paidRecorded",
      head: "Payment Recorded",
      kind: "text",
      width: 18,
      mm: 0,
      value: (p) => (p.paidWithoutRecord ? "No — marked paid, nothing recorded" : "Yes"),
    },
    {
      key: "due",
      head: "Bill Due",
      kind: "money",
      width: 16,
      mm: 18,
      value: (p) => p.dueAmount,
      total: (t) => t.due,
    },
    {
      key: "bought",
      head: "Purchased",
      kind: "count",
      width: 11,
      mm: 16,
      value: (p) => boughtCount(p),
      total: (t) => t.bought,
    },
    {
      key: "sold",
      head: "Sold",
      kind: "count",
      width: 9,
      mm: 11,
      value: (p) => p.soldCount,
      total: (t) => t.sold,
    },
    {
      key: "unsold",
      head: "Outstanding",
      kind: "count",
      width: 12,
      mm: 20,
      value: (p) => listedUnsold(p),
      total: (t) => t.unsold,
    },
    {
      key: "custReturns",
      head: "Cust. Returns",
      kind: "count",
      width: 12,
      mm: 14,
      value: (p) => p.returnedCount,
      total: (t) => t.customerReturns,
    },
    {
      key: "sentBack",
      head: "Sent Back",
      kind: "count",
      width: 11,
      mm: 11,
      value: (p) => p.supplierReturnedCount,
      total: (t) => t.supplierReturns,
    },
    ...(report.showCost
      ? [
          {
            key: "unsoldCost",
            head: "Unsold Cost",
            kind: "money" as const,
            width: 16,
            mm: 16,
            value: (p: PurchaseOutstanding) => listedUnsoldCost(p),
            total: (t: ReportTotals) => t.unsoldCost,
          },
        ]
      : []),
    {
      key: "unsoldValue",
      head: "Unsold Sale Value",
      kind: "money",
      width: 18,
      mm: 18,
      value: (p) => listedUnsoldValue(p),
      total: (t) => t.unsoldValue,
    },
  ];
}

// ── Piece-level columns — the Outstanding and Sold lists ─────────────────────

export function sareeColumns(
  report: ExternalOutstandingReport,
  mode: "outstanding" | "sold"
): ReportColumn<ReportSareeLine>[] {
  const outstanding = mode === "outstanding";
  return [
    // The tick box comes first: on paper this is the column the hand moves
    // down, so it belongs at the left edge, not past the fold.
    ...(outstanding
      ? [
          {
            key: "tick",
            head: "Found ✓",
            kind: "tick" as const,
            width: 9,
            mm: 7,
            value: () => "",
          },
        ]
      : []),
    { key: "code", head: "Saree Code", kind: "code", width: 22, mm: 29, value: (l) => l.sareeCode },
    {
      key: "supplier",
      head: "Supplier",
      kind: "text",
      width: 24,
      mm: 24,
      value: (l) => l.supplier,
    },
    {
      key: "purchaseId",
      head: "Purchase ID",
      kind: "code",
      width: 28,
      mm: 34,
      value: (l) => l.purchaseId,
    },
    {
      key: "invoice",
      head: "Invoice No",
      kind: "text",
      width: 14,
      mm: 13,
      value: (l) => l.invoiceNumber,
    },
    { key: "type", head: "Saree Type", kind: "text", width: 30, mm: 40, value: (l) => l.sareeType },
    // Cost and price, right beside the type — the three facts about a piece
    // that are read together.
    ...(report.showCost
      ? [
          {
            key: "cost",
            head: "Cost",
            kind: "money" as const,
            width: 13,
            mm: 14,
            value: (l: ReportSareeLine) => l.costPrice,
          },
        ]
      : []),
    {
      key: "price",
      head: outstanding ? "Sale Price" : "Sold For",
      kind: "money",
      width: 14,
      mm: 15,
      value: (l) => (outstanding ? l.sellPrice : l.saleAmount),
    },
    { key: "design", head: "Design", kind: "text", width: 12, mm: 18, value: (l) => l.designCode },
    { key: "weight", head: "Weight", kind: "text", width: 10, mm: 12, value: (l) => l.weight },
    ...(outstanding
      ? [
          {
            key: "qcDate",
            head: "QC Date",
            kind: "text" as const,
            width: 13,
            mm: 20,
            value: (l: ReportSareeLine) => l.qcDate,
          },
          {
            key: "ageDays",
            head: "Days In Stock",
            kind: "count" as const,
            width: 12,
            mm: 13,
            value: (l: ReportSareeLine) => l.ageDays,
          },
          {
            key: "ageBand",
            head: "Ageing",
            kind: "text" as const,
            width: 14,
            mm: 17,
            value: (l: ReportSareeLine) => l.ageBand,
          },
        ]
      : [
          {
            key: "saleDate",
            head: "Sold On",
            kind: "text" as const,
            width: 14,
            mm: 20,
            value: (l: ReportSareeLine) => l.saleDate || "—",
          },
          {
            key: "saleRef",
            head: "Sale Ref",
            kind: "code" as const,
            width: 16,
            mm: 20,
            value: (l: ReportSareeLine) => l.saleRef || "—",
          },
          {
            key: "customer",
            head: "Customer",
            kind: "text" as const,
            width: 24,
            mm: 26,
            value: (l: ReportSareeLine) => l.customer || "—",
          },
          {
            key: "channel",
            head: "Channel",
            kind: "text" as const,
            width: 15,
            mm: 18,
            value: (l: ReportSareeLine) => l.status,
          },
        ]),
  ];
}
