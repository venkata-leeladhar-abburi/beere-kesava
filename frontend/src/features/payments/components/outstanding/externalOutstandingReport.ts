/**
 * externalOutstandingReport — one report model, two outputs.
 * ═══════════════════════════════════════════════════════════════════════════
 * The External Purchases outstanding view is exported in two ways and they
 * must agree exactly: a formatted .xlsx the shop owner downloads, and an A4
 * landscape sheet they print and carry round the racks. Both are built from
 * the single `ExternalOutstandingReport` assembled here, from the SAME
 * filtered rows the screen is showing — so what is on screen, what is in the
 * file, and what comes out of the printer can never disagree.
 *
 * WHY SAREE CODES ARE THE POINT. The client does the stock check against the
 * codes, not the totals: they read `MAS-4899-001-01` off the ticket and look
 * for it on the sheet. So the piece-level sheets are the primary deliverable
 * and the bill-level sheet is the summary, not the other way round.
 */
import {
  ageBucket,
  boughtCount,
  type PurchaseOutstanding,
  type SupplierRollup,
  type UnifiedSaree,
} from "@/features/customers";

/**
 * Outstanding figures for one bill, counted from the pieces this report
 * actually lists.
 *
 * A row's own `unsoldCount` / `unsoldCost` / `unsoldValue` describe the whole
 * bill, but under an ageing filter the caller has already narrowed
 * `unsoldSarees` to one band — taking the precomputed totals would print
 * "140 outstanding" above a list of 12 rows. Every outstanding figure in the
 * report, per row and in the totals, comes through these.
 */
export const listedUnsold = (p: PurchaseOutstanding) => p.unsoldSarees.length;
export const listedUnsoldCost = (p: PurchaseOutstanding) =>
  p.unsoldSarees.reduce((a, s) => a + s.costPrice, 0);
export const listedUnsoldValue = (p: PurchaseOutstanding) =>
  p.unsoldSarees.reduce((a, s) => a + s.finalAmount, 0);

// ── The report model ─────────────────────────────────────────────────────────

/** The filter state, already resolved to the labels a reader will recognise. */
export interface ReportFilters {
  supplier: string;
  purchase: string;
  ageing: string;
  search: string;
}

/** One physical saree, flattened for a spreadsheet row. */
export interface ReportSareeLine {
  sareeCode: string;
  purchaseId: string;
  supplier: string;
  invoiceNumber: string;
  purchaseDate: string;
  sareeType: string;
  designCode: string;
  weight: string;
  qcDate: string;
  ageDays: number;
  ageBand: string;
  costPrice: number;
  sellPrice: number;
  status: string;
  saleDate: string;
  saleRef: string;
  customer: string;
  saleAmount: number;
}

export interface ReportTotals {
  purchases: number;
  bought: number;
  sold: number;
  unsold: number;
  customerReturns: number;
  supplierReturns: number;
  billAmount: number;
  paid: number;
  due: number;
  unsoldCost: number;
  unsoldValue: number;
}

export interface ExternalOutstandingReport {
  generatedAt: Date;
  filters: ReportFilters;
  totals: ReportTotals;
  purchases: PurchaseOutstanding[];
  bySupplier: SupplierRollup[];
  /** Still in stock — the stock-check list. */
  unsold: ReportSareeLine[];
  /** Already sold — the other half of the tally. */
  sold: ReportSareeLine[];
  unconfirmedPaid: { count: number; amount: number };
  /** False for roles that may not see cost; cost columns are then omitted. */
  showCost: boolean;
}

// ── Building it ──────────────────────────────────────────────────────────────

const SALE_STATUS: Record<string, string> = {
  unsold: "In Stock",
  retail: "Sold · Retail",
  wholesale: "Sold · Wholesale",
  returned: "Returned",
};

const AGE_BAND_LABEL: Record<string, string> = {
  "0-30": "0–30 days",
  "31-60": "31–60 days",
  "61-90": "61–90 days",
  "90+": "Over 90 days",
};

function sareeLine(s: UnifiedSaree, p: PurchaseOutstanding): ReportSareeLine {
  const band = ageBucket(s.ageDays);
  return {
    sareeCode: s.sareeId,
    purchaseId: p.id,
    supplier: p.supplier,
    invoiceNumber: p.invoiceNumber,
    purchaseDate: p.date,
    // "EX-000" is the placeholder type code; showing it adds nothing.
    sareeType:
      s.sareeTypeCode && s.sareeTypeCode !== "EX-000"
        ? `${s.sareeTypeCode} · ${s.sareeTypeName}`
        : s.sareeTypeName,
    designCode: s.designCode || "—",
    weight: s.weight || "—",
    qcDate: s.qcDate || "—",
    ageDays: s.ageDays,
    ageBand: AGE_BAND_LABEL[band] ?? band,
    costPrice: s.costPrice,
    sellPrice: s.finalAmount,
    status: s.returnedToSupplier ? "Sent back to supplier" : (SALE_STATUS[s.status] ?? s.status),
    saleDate: s.sale?.date ?? "",
    saleRef: s.sale?.saleRef ?? "",
    customer: s.sale?.customer ?? "",
    saleAmount: s.sale?.amount ?? 0,
  };
}

/**
 * Assemble the report from the rows the screen is currently showing.
 *
 * `purchases` must already be filtered — supplier, purchase, search — and
 * each row's `unsoldSarees` already narrowed to the chosen ageing band, which
 * is exactly what ExternalOutstanding hands over. Nothing is re-filtered here,
 * so the export cannot drift from the view by applying a rule twice or not at
 * all.
 */
export function buildExternalOutstandingReport({
  purchases,
  filters,
  showCost,
  now = new Date(),
}: {
  purchases: PurchaseOutstanding[];
  filters: ReportFilters;
  showCost: boolean;
  now?: Date;
}): ExternalOutstandingReport {
  const unsold: ReportSareeLine[] = [];
  const sold: ReportSareeLine[] = [];

  for (const p of purchases) {
    for (const s of p.unsoldSarees) unsold.push(sareeLine(s, p));
    for (const s of p.sarees) {
      if (s.status === "retail" || s.status === "wholesale") sold.push(sareeLine(s, p));
    }
  }

  const bySupplierThenCode = (a: ReportSareeLine, b: ReportSareeLine) =>
    a.supplier.localeCompare(b.supplier) || a.sareeCode.localeCompare(b.sareeCode);
  unsold.sort(bySupplierThenCode);
  sold.sort(bySupplierThenCode);

  const sum = (fn: (p: PurchaseOutstanding) => number) => purchases.reduce((a, p) => a + fn(p), 0);
  const unconfirmed = purchases.filter((p) => p.paidWithoutRecord);

  // Rolled up here rather than through `supplierRollup`, for the same reason
  // `listedUnsold` exists: that helper reads the per-bill totals, which an
  // ageing filter makes wider than what this report lists.
  const bySupplier = new Map<string, SupplierRollup>();
  for (const p of purchases) {
    let r = bySupplier.get(p.supplier);
    if (!r) {
      r = {
        supplier: p.supplier,
        purchases: 0,
        bought: 0,
        sold: 0,
        unsold: 0,
        returned: 0,
        supplierReturned: 0,
        due: 0,
        unsoldValue: 0,
      };
      bySupplier.set(p.supplier, r);
    }
    r.purchases += 1;
    r.bought += boughtCount(p);
    r.sold += p.soldCount;
    r.unsold += listedUnsold(p);
    r.returned += p.returnedCount;
    r.supplierReturned += p.supplierReturnedCount;
    r.due += p.dueAmount;
    r.unsoldValue += listedUnsoldValue(p);
  }

  return {
    generatedAt: now,
    filters,
    showCost,
    purchases,
    bySupplier: [...bySupplier.values()].sort((a, b) => b.unsold - a.unsold),
    unsold,
    sold,
    unconfirmedPaid: {
      count: unconfirmed.length,
      amount: unconfirmed.reduce((a, p) => a + p.paidAmount, 0),
    },
    totals: {
      purchases: purchases.length,
      bought: sum(boughtCount),
      sold: sum((p) => p.soldCount),
      unsold: unsold.length,
      customerReturns: sum((p) => p.returnedCount),
      supplierReturns: sum((p) => p.supplierReturnedCount),
      billAmount: sum((p) => p.billAmount),
      paid: sum((p) => p.paidAmount),
      due: sum((p) => p.dueAmount),
      unsoldCost: sum(listedUnsoldCost),
      unsoldValue: sum(listedUnsoldValue),
    },
  };
}

// ── Shared presentation helpers ──────────────────────────────────────────────

/** Payment state of one bill, as both outputs label and colour it. */
export function billState(p: PurchaseOutstanding): "paid" | "partial" | "due" {
  if (p.dueAmount <= 0) return "paid";
  return p.paidAmount > 0 ? "partial" : "due";
}

export const BILL_STATE_LABEL: Record<ReturnType<typeof billState>, string> = {
  paid: "PAID",
  partial: "PART PAID",
  due: "DUE",
};

/** A filename stem that records what was exported, not just when. */
export function reportFileStem(report: ExternalOutstandingReport): string {
  const slug = (s: string) =>
    s
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
  const parts = ["external-purchases-outstanding"];
  if (report.filters.purchase !== ALL_LABEL.purchase) parts.push(slug(report.filters.purchase));
  else if (report.filters.supplier !== ALL_LABEL.supplier)
    parts.push(slug(report.filters.supplier));
  const d = report.generatedAt;
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${parts.join("_")}_${stamp}`;
}

/** The "no filter applied" labels, shared so both outputs read identically. */
export const ALL_LABEL = {
  supplier: "All suppliers",
  purchase: "All purchases",
  ageing: "All ages",
  search: "—",
} as const;

/** The filter line both outputs print under the title. */
export function filterSummary(filters: ReportFilters): string {
  const parts: string[] = [];
  if (filters.supplier !== ALL_LABEL.supplier) parts.push(`Supplier: ${filters.supplier}`);
  if (filters.purchase !== ALL_LABEL.purchase) parts.push(`Purchase: ${filters.purchase}`);
  if (filters.ageing !== ALL_LABEL.ageing) parts.push(`Ageing: ${filters.ageing}`);
  if (filters.search && filters.search !== ALL_LABEL.search)
    parts.push(`Search: "${filters.search}"`);
  return parts.length ? parts.join("   ·   ") : "No filters — every supplier, every purchase";
}

/** Date as the report prints it, e.g. "5 Nov 2026, 4:12 pm". */
export function formatStamp(d: Date): string {
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
