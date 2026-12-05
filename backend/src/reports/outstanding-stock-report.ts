/**
 * Outstanding Stock Report — what is still on our shelves, by who supplied it,
 * with the suppliers (and weavers) who sell the most listed first.
 *
 * The owner reads it top-down to decide what to re-order and what to push:
 * the #1 supplier is the one whose sarees sell best, and directly under their
 * name is every piece of theirs still in stock. A supplier that sells well but
 * has little left is a re-order; a supplier low on the list with a long stock
 * list is money sitting on the racks.
 *
 * Every piece is placed by the same rules the Outstanding screen uses
 * (SalesContext + sale-status.ts on the frontend), so the WhatsApp file and the
 * screen never disagree about whether a saree is sold:
 *   - its latest sale, latest customer return and latest WHOLESALE dispatch
 *     decide where it stands;
 *   - a return dated before the latest sale is history (sold again);
 *   - a wholesale dispatch is the sale unless a return came in after it;
 *   - a piece sent back to the supplier is no longer stock at all;
 *   - a customer return counts as stock again only once it is restocked.
 *
 * This module is pure — ReportsService loads the rows, this ranks and lists
 * them — so the rules are tested without a database.
 */

/** The label the Scheduled Reports dropdown sends and ScheduledReport.reportName stores. */
export const OUTSTANDING_STOCK_REPORT_NAME = "Outstanding Stock Report";

// ── Inputs (as ReportsService loads them) ────────────────────────────────────

export interface StockPurchaseLine {
  code: string;
  quantity: number;
  returnedQuantity: number;
  returnedPieceNos: number[];
  price: number;
  sellPercent: number;
  sareeType: string | null;
  color: string | null;
}

export interface StockPurchase {
  id: string;
  supplierName: string;
  location: string;
  date: Date;
  invoiceNumber: string | null;
  lines: StockPurchaseLine[];
}

/** One QC-passed saree woven by an outside weaver (BatchSareeRow). */
export interface StockWovenSaree {
  sareeId: string;
  weaverId: string | null;
  weaverName: string | null;
  weaverCode: string | null;
  weaverVillage: string | null;
  batchId: string | null;
  designCode: string | null;
  sareeType: string | null;
  sellingPrice: number | null;
  /** Latest QC date, or when the row was created if it has none. */
  inSince: Date;
}

export interface StockSale {
  sareeId: string;
  date: Date;
  channel: "RETAIL" | "WHOLESALE";
  amount: number;
}

export interface StockReturn {
  sareeId: string;
  date: Date;
  restocked: boolean;
}

export interface StockWholesalePiece {
  sareeId: string;
  date: Date;
  amount: number;
}

export interface OutstandingStockInput {
  purchases: StockPurchase[];
  woven: StockWovenSaree[];
  sales: StockSale[];
  returns: StockReturn[];
  wholesalePieces: StockWholesalePiece[];
  now?: Date;
}

// ── Output ───────────────────────────────────────────────────────────────────

export interface StockPiece {
  sareeId: string;
  sareeType: string;
  /** Colour for a purchased piece, design code for a woven one. */
  detail: string;
  /** Supplier bill (invoice number) or weaving batch. */
  reference: string;
  inSince: Date;
  daysInStock: number;
  /** Buying price — purchased pieces only. */
  costPrice: number | null;
  sellingPrice: number | null;
  /** Anything the person checking the rack should know. */
  note: string;
}

export interface StockSource {
  /** 1 = sells the most. */
  rank: number;
  name: string;
  /** Supplier's town, or the weaver's code and village. */
  detail: string;
  /** Pieces we received from them (net of pieces sent back). */
  received: number;
  sold: number;
  retail: number;
  wholesale: number;
  /** Sold, then brought back by the customer and not sold again. */
  customerReturns: number;
  sellThroughPct: number;
  /** What their sold pieces fetched. */
  salesValue: number;
  inStock: number;
  /** Buying cost of the pieces in stock — null for weavers (not recorded per piece). */
  stockCost: number | null;
  /** In-stock pieces at their selling price. */
  stockValue: number;
  oldestDays: number;
  /** In-stock pieces, oldest first. */
  pieces: StockPiece[];
}

export interface StockGroupTotals {
  sources: number;
  sourcesWithStock: number;
  received: number;
  sold: number;
  inStock: number;
  salesValue: number;
  stockCost: number;
  stockValue: number;
}

export interface OutstandingStockReport {
  generatedAt: Date;
  suppliers: StockSource[];
  weavers: StockSource[];
  supplierTotals: StockGroupTotals;
  weaverTotals: StockGroupTotals;
}

// ── Rules shared with the frontend ───────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** Same as the frontend's pieceCodeFromLineCode: RAVI-34-003 → RAVI-34-003-01. */
export function pieceCode(lineCode: string, pieceNo: number): string {
  return `${lineCode}-${String(pieceNo).padStart(2, "0")}`;
}

/** Cost plus mark-up, rounded to paise (sales/saree-details.ts sellingPerPiece). */
function sellingPerPiece(price: number, sellPercent: number): number {
  return Math.round((price + (price * sellPercent) / 100) * 100) / 100;
}

/** Same rule as purchases/returned-pieces.ts — duplicated to keep this module import-free for tests. */
function returnedPieceSet(
  quantity: number,
  returnedQuantity: number,
  named: readonly number[],
): Set<number> {
  const count = Math.min(Math.max(returnedQuantity, 0), quantity);
  const set = new Set<number>();
  for (const n of named) {
    if (set.size >= count) break;
    if (n >= 1 && n <= quantity) set.add(n);
  }
  for (let n = 1; set.size < count && n <= quantity; n++) set.add(n);
  return set;
}

/** Newest row per saree, whatever order the rows arrived in. */
function latestBySaree<T extends { sareeId: string; date: Date }>(
  rows: readonly T[],
): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) {
    const seen = map.get(row.sareeId);
    if (!seen || row.date.getTime() > seen.date.getTime()) map.set(row.sareeId, row);
  }
  return map;
}

type PieceState =
  | { kind: "sold"; channel: "retail" | "wholesale"; amount: number }
  | { kind: "inStock"; restockedReturn: boolean }
  | { kind: "returnHeld" };

/**
 * Where one saree stands. Mirrors resolveSaleStatus + currentReturn +
 * isOutstanding on the frontend (features/customers/contexts).
 */
export function resolvePiece(
  sale: StockSale | undefined,
  latestReturn: StockReturn | undefined,
  dispatch: StockWholesalePiece | undefined,
): PieceState {
  // A return older than (or as old as) the latest sale was undone by that sale.
  const ret =
    latestReturn && sale && latestReturn.date.getTime() <= sale.date.getTime()
      ? undefined
      : latestReturn;

  const dispatchCounts =
    dispatch !== undefined &&
    (!ret || ret.date.getTime() < dispatch.date.getTime()) &&
    (!sale || sale.date.getTime() <= dispatch.date.getTime());

  if (dispatchCounts) return { kind: "sold", channel: "wholesale", amount: dispatch.amount };
  if (ret)
    return ret.restocked ? { kind: "inStock", restockedReturn: true } : { kind: "returnHeld" };
  if (sale) {
    return {
      kind: "sold",
      channel: sale.channel === "WHOLESALE" ? "wholesale" : "retail",
      amount: sale.amount,
    };
  }
  return { kind: "inStock", restockedReturn: false };
}

// ── Building the report ──────────────────────────────────────────────────────

interface Tally {
  name: string;
  detail: string;
  received: number;
  sold: number;
  retail: number;
  wholesale: number;
  customerReturns: number;
  salesValue: number;
  pieces: StockPiece[];
}

function newTally(name: string, detail: string): Tally {
  return {
    name,
    detail,
    received: 0,
    sold: 0,
    retail: 0,
    wholesale: 0,
    customerReturns: 0,
    salesValue: 0,
    pieces: [],
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Most sarees sold first; then most sales value; then most stock; then by name, so ties are stable. */
function rank(tallies: Iterable<Tally>, withCost: boolean): StockSource[] {
  return [...tallies]
    .sort(
      (a, b) =>
        b.sold - a.sold ||
        b.salesValue - a.salesValue ||
        b.pieces.length - a.pieces.length ||
        a.name.localeCompare(b.name),
    )
    .map((t, i) => {
      const pieces = [...t.pieces].sort(
        (a, b) => b.daysInStock - a.daysInStock || a.sareeId.localeCompare(b.sareeId),
      );
      return {
        rank: i + 1,
        name: t.name,
        detail: t.detail,
        received: t.received,
        sold: t.sold,
        retail: t.retail,
        wholesale: t.wholesale,
        customerReturns: t.customerReturns,
        sellThroughPct: t.received ? Math.round((t.sold / t.received) * 100) : 0,
        salesValue: round2(t.salesValue),
        inStock: pieces.length,
        stockCost: withCost ? round2(pieces.reduce((a, p) => a + (p.costPrice ?? 0), 0)) : null,
        stockValue: round2(pieces.reduce((a, p) => a + (p.sellingPrice ?? 0), 0)),
        oldestDays: pieces[0]?.daysInStock ?? 0,
        pieces,
      };
    });
}

function totalsOf(sources: StockSource[]): StockGroupTotals {
  const sum = (fn: (s: StockSource) => number) => round2(sources.reduce((a, s) => a + fn(s), 0));
  return {
    sources: sources.length,
    sourcesWithStock: sources.filter((s) => s.inStock > 0).length,
    received: sum((s) => s.received),
    sold: sum((s) => s.sold),
    inStock: sum((s) => s.inStock),
    salesValue: sum((s) => s.salesValue),
    stockCost: sum((s) => s.stockCost ?? 0),
    stockValue: sum((s) => s.stockValue),
  };
}

function record(t: Tally, state: PieceState, piece: () => StockPiece): void {
  t.received += 1;
  if (state.kind === "sold") {
    t.sold += 1;
    t[state.channel] += 1;
    t.salesValue += state.amount;
  } else if (state.kind === "returnHeld") {
    t.customerReturns += 1;
  } else {
    t.pieces.push(piece());
  }
}

const RESTOCKED_NOTE = "Customer return, back in stock";

export function buildOutstandingStockReport(input: OutstandingStockInput): OutstandingStockReport {
  const now = input.now ?? new Date();
  const days = (since: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));

  const sales = latestBySaree(input.sales);
  const returns = latestBySaree(input.returns);
  const dispatches = latestBySaree(input.wholesalePieces);
  const stateOf = (id: string) => resolvePiece(sales.get(id), returns.get(id), dispatches.get(id));

  // ── Suppliers ──
  // Grouped by name, as the Outstanding screen's "who is selling more" does.
  const suppliers = new Map<string, Tally>();
  for (const p of input.purchases) {
    const name = p.supplierName.trim() || "External Supplier";
    const key = name.toLowerCase();
    let t = suppliers.get(key);
    if (!t) {
      t = newTally(name, p.location.trim() || "—");
      suppliers.set(key, t);
    }
    for (const line of p.lines) {
      const qty = Math.max(1, Math.floor(line.quantity) || 1);
      const sentBack = returnedPieceSet(qty, line.returnedQuantity, line.returnedPieceNos);
      for (let n = 1; n <= qty; n++) {
        if (sentBack.has(n)) continue; // no longer ours, not stock and not a sale
        const sareeId = pieceCode(line.code, n);
        const state = stateOf(sareeId);
        record(t, state, () => ({
          sareeId,
          sareeType: line.sareeType?.trim() || "—",
          detail: line.color?.trim() || "—",
          reference: p.invoiceNumber?.trim() || p.id,
          inSince: p.date,
          daysInStock: days(p.date),
          costPrice: line.price,
          sellingPrice: sellingPerPiece(line.price, line.sellPercent),
          note: state.kind === "inStock" && state.restockedReturn ? RESTOCKED_NOTE : "",
        }));
      }
    }
  }

  // ── Weavers ──
  const weavers = new Map<string, Tally>();
  for (const s of input.woven) {
    const key = s.weaverId ?? "unknown";
    let t = weavers.get(key);
    if (!t) {
      const detail = [s.weaverCode, s.weaverVillage].filter(Boolean).join(" · ") || "—";
      t = newTally(s.weaverName?.trim() || "Unknown weaver", detail);
      weavers.set(key, t);
    }
    const state = stateOf(s.sareeId);
    record(t, state, () => ({
      sareeId: s.sareeId,
      sareeType: s.sareeType?.trim() || "—",
      detail: s.designCode?.trim() || "—",
      reference: s.batchId ?? "—",
      inSince: s.inSince,
      daysInStock: days(s.inSince),
      costPrice: null,
      sellingPrice: s.sellingPrice,
      note: state.kind === "inStock" && state.restockedReturn ? RESTOCKED_NOTE : "",
    }));
  }

  const rankedSuppliers = rank(suppliers.values(), true);
  const rankedWeavers = rank(weavers.values(), false);
  return {
    generatedAt: now,
    suppliers: rankedSuppliers,
    weavers: rankedWeavers,
    supplierTotals: totalsOf(rankedSuppliers),
    weaverTotals: totalsOf(rankedWeavers),
  };
}
