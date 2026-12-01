import { apiClient, SLOW_REQUEST_TIMEOUT_MS } from "./client";
import type { BackendActorSummary } from "./batches";

export type SalesChannel = "RETAIL" | "WHOLESALE";

/** One method's share of a split counter payment (SalePayment row). */
export interface BackendSalePaymentLeg {
  method: string;
  amount: string; // Prisma Decimal serialised as string
  reference: string | null;
}

// Raw shapes exactly as Prisma serialises SaleRecord / ReturnRecord — kept
// private so a backend field-name change can only ever break this one file.
interface RawSaleRecord {
  saleRef: string;
  sareeId: string;
  channel: SalesChannel;
  date: string;
  customerId: string | null;
  amount: string; // Prisma Decimal serialised as string
  /** "cash" | "upi" | "card" | "other", or "split" — see lib/domain/salePayment. */
  paymentMethod: string | null;
  paymentRef: string | null;
  /** This saree's share of each method on a split bill; empty otherwise. */
  payments?: BackendSalePaymentLeg[];
  /** Shared by every saree on one counter bill; null on older rows. */
  billId?: string | null;
  /** GST rate (%) on the bill this sale belongs to; null when none was charged. */
  gstRate?: string | null;
  /** This saree's share of the bill's GST — INCLUDED in `amount`. */
  gstAmount?: string | null;
  /** Buyer's GSTIN, when they gave one. */
  customerGstin?: string | null;
  /** Shop's GSTIN as recorded at sale time. */
  sellerGstin?: string | null;
  // Included by SalesService's saleInclude, but only the fields this app
  // actually reads are declared here.
  saree?: {
    designCode: string | null;
    sareeTypeCode: string | null;
    sareeType: { type: string } | null;
  } | null;
  customer?: {
    id: string;
    name: string;
    /** Returned by the backend's `customer: true` include; read for bills. */
    code?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
  } | null;
  /** Shop Staff / Accountant who rang up this sale. */
  soldBy?: BackendActorSummary | null;
  /** Free-text type from the purchase line, for external pieces with no sareeTypeCode. */
  externalSareeType?: string | null;
}

interface RawReturnRecord {
  returnRef: string;
  sareeId: string;
  reason: string | null;
  refundAmount: string | null;
  restocked: boolean;
  createdAt: string;
}

// Normalised shapes the rest of the app reads — `saleDate` / `returnDate`
// instead of Prisma's `date` / `createdAt`, since that's what every existing
// call site already expected (the previous version of this file declared
// those names but never actually produced them, so every reader silently got
// `undefined`).
export interface BackendSaleRecord {
  saleRef: string;
  sareeId: string;
  channel: SalesChannel;
  customerId: string | null;
  amount: string;
  saleDate: string;
  /** "cash" | "upi" | "card" | "other", or "split" — see lib/domain/salePayment. */
  paymentMethod: string | null;
  paymentRef: string | null;
  /** This saree's share of each method on a split bill; empty otherwise. */
  payments?: BackendSalePaymentLeg[];
  /** Shared by every saree on one counter bill; null on older rows. */
  billId?: string | null;
  /** GST rate (%) on the bill this sale belongs to; null when none was charged. */
  gstRate?: string | null;
  /** This saree's share of the bill's GST — INCLUDED in `amount`. */
  gstAmount?: string | null;
  /** Buyer's GSTIN, when they gave one. */
  customerGstin?: string | null;
  /** Shop's GSTIN as recorded at sale time. */
  sellerGstin?: string | null;
  saree?: {
    designCode: string | null;
    sareeTypeCode: string | null;
    sareeType: { type: string } | null;
  } | null;
  customer?: {
    id: string;
    name: string;
    /** Returned by the backend's `customer: true` include; read for bills. */
    code?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
  } | null;
  /** Shop Staff / Accountant who rang up this sale. */
  soldBy?: BackendActorSummary | null;
  /** Free-text type from the purchase line, for external pieces with no sareeTypeCode. */
  externalSareeType?: string | null;
}

export interface BackendSaleReturn {
  returnRef: string;
  sareeId: string;
  reason: string | null;
  refundAmount: string | null;
  restocked: boolean;
  returnDate: string;
}

function normalizeSale(raw: RawSaleRecord): BackendSaleRecord {
  const { date, ...rest } = raw;
  return { ...rest, saleDate: date };
}

function normalizeReturn(raw: RawReturnRecord): BackendSaleReturn {
  const { createdAt, ...rest } = raw;
  return { ...rest, returnDate: createdAt };
}

interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreateSalePayload {
  sareeId: string;
  channel: SalesChannel;
  /** Required when channel === 'WHOLESALE' */
  customerId?: string;
  amount: number;
  /** How the customer paid at the counter — "cash" | "upi" | "card" | "other". */
  paymentMethod?: string;
  /** UPI transaction id or last-4 card digits, when the method has one. */
  paymentRef?: string;
  /** A bill paid with several methods: this saree's share of each, adding up
   *  to `amount`. Sent with `paymentMethod: "split"`. */
  payments?: { method: string; amount: number; reference?: string }[];
  /** Retail rate before the counter discount, and "10%" when it was a
   *  percentage — shown in the admin notification, not stored on the sale. */
  originalPrice?: number;
  discountNote?: string;
  /** Shared by every saree on one counter bill — one admin notification per bill. */
  billId?: string;
  /** GST rate (%) on the whole bill, when charged. Sent with `gstAmount`. */
  gstRate?: number;
  /** This saree's share of the bill's GST, in rupees — already inside `amount`. */
  gstAmount?: number;
  /** Buyer's GSTIN (15 characters), when they gave one. */
  customerGstin?: string;
}

/** One saree on a whole counter bill — a CreateSalePayload without who and which bill. */
export type BillLinePayload = Omit<CreateSalePayload, "channel" | "customerId" | "billId">;

/** A whole counter bill, saved in one request: every saree on it or none. */
export interface CreateBillPayload {
  /** The till's id for this bill — sending it again returns what was saved. */
  billId: string;
  channel: SalesChannel;
  customerId: string;
  lines: BillLinePayload[];
}

export interface CreateReturnPayload {
  sareeId: string;
  reason?: string;
  refundAmount?: number;
  restocked?: boolean;
}

/**
 * A wholesale return whose piece was never tracked: it arrives with no barcode,
 * so it is registered from the operator's description under the tag id being
 * attached to it. Use createReturn instead when the saree was sold by us.
 */
export interface RegisterReturnedSareePayload {
  sareeId: string;
  sourceName: string;
  reason: string;
  weightG: number;
  costPrice?: number;
  sareeType?: string;
  color?: string;
  /** Server-relative path from POST /uploads/photo. */
  photoUrl?: string;
}

/** One piece on a multi-saree wholesale return consignment. */
export interface ReturnedSareeItem {
  /** Omit when the piece has no physical tag — the server generates one. */
  sareeId?: string;
  reason: string;
  /** Free text captured when `reason` is "Other". */
  reasonNote?: string;
  weightG: number;
  costPrice?: number;
  /** A SareeTypeRate code or its human name. */
  sareeType?: string;
  color?: string;
  photoUrl?: string;
}

/** A whole consignment sent back by one vendor, registered in one write. */
export interface RegisterReturnedSareesPayload {
  sourceName: string;
  /** The wholesale Customer the source resolves to, when picked from the list. */
  sourceCustomerId?: string;
  items: ReturnedSareeItem[];
}

/** One piece coming back off a wholesale dispatch we raised. */
export interface DispatchedReturnItem {
  sareeId: string;
  reason: string;
  /** Free text captured when `reason` is "Other". */
  reasonNote?: string;
  /** Server-relative path from POST /uploads/photo. */
  photoUrl?: string;
  /** Overrides the dispatch's per-saree price for this piece only. */
  refundAmount?: number;
}

/** A wholesale buyer returning part of one consignment, in one write. */
export interface RegisterDispatchedReturnsPayload {
  /** The WHOLESALE DispatchRecord the pieces went out on. */
  dispatchId: string;
  items: DispatchedReturnItem[];
}

/**
 * One returned saree as the shop's Inventory screen shows it. `category` is
 * decided server-side by whether the original sale exists, and `inInventory`
 * is the gate: a return is only sellable once it has been sent to inventory.
 */
export interface ReturnStockItem {
  returnRef: string;
  sareeId: string;
  category: "retail" | "wholesale";
  returnDate: string;
  reason: string | null;
  refundAmount: number | null;
  photoUrl: string | null;
  inInventory: boolean;
  source: string | null;
  saleRef: string | null;
  saleDate: string | null;
  designCode: string | null;
  sareeTypeCode: string | null;
  sareeTypeLabel: string | null;
  color: string | null;
  weightG: number | null;
  costPrice: number | null;
  retailPrice: number | null;
}

/** One saree on a counter bill, as the bill printed it. */
export interface RetailBillLine {
  saleRef: string;
  sareeId: string;
  sareeType: string | null;
  /** Where the piece came from. Printed on the admin copy only. */
  source: { kind: "weaver" | "factory" | "external"; name: string; detail: string | null } | null;
  /** The rate before any discount. */
  rate: number;
  discount: number;
  discountNote: string | null;
  /** What was paid for the piece — GST included when the bill charged it. */
  amount: number;
  gstAmount: number;
  payments: BackendSalePaymentLeg[] | null;
}

/**
 * A whole counter bill, rebuilt by the server from its sales — the only
 * authority on what the shop charged. See salesApi.findBill.
 */
export interface RetailBill {
  billId: string | null;
  /** The bill's number: its first sale's ref, as printed. */
  billRef: string;
  date: string;
  channel: SalesChannel;
  customer: { id: string; name: string; phone: string | null; address: string | null };
  soldBy: string | null;
  lines: RetailBillLine[];
  sareeCount: number;
  /** Before discount. */
  retailTotal: number;
  discount: number;
  /** What the customer paid. */
  total: number;
  gst: {
    rate: number;
    amount: number;
    customerGstin: string | null;
    sellerGstin: string | null;
  } | null;
  paymentMethod: string | null;
  paymentRef: string | null;
  /** One line per method on a split bill; null on a single-method bill. */
  payments: BackendSalePaymentLeg[] | null;
}

export const salesApi = {
  /** POST /sales — record a completed retail or wholesale sale */
  create: async (payload: CreateSalePayload) =>
    normalizeSale(await apiClient.post<RawSaleRecord>("/sales", payload)),

  /**
   * POST /sales/bill — a whole counter bill in one request, recorded
   * all-or-nothing. Returns every sale on the bill, in the order rung up.
   * Sending the same billId again returns the sales already saved, so a
   * retry after a lost answer is safe.
   */
  createBill: async (payload: CreateBillPayload) =>
    (
      await apiClient.post<RawSaleRecord[]>("/sales/bill", payload, {
        timeoutMs: SLOW_REQUEST_TIMEOUT_MS,
      })
    ).map(normalizeSale),

  /**
   * GET /sales — paginated list of sales. Pass `customerId` to pull one
   * customer's full purchase history instead of slicing the global list, which
   * silently truncated any customer whose sales fell outside the first page.
   */
  list: async (
    pageSize = 100,
    opts?: { customerId?: string; channel?: SalesChannel; page?: number }
  ): Promise<PaginatedResponse<BackendSaleRecord>> => {
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (opts?.page) params.set("page", String(opts.page));
    if (opts?.customerId) params.set("customerId", opts.customerId);
    if (opts?.channel) params.set("channel", opts.channel);
    const res = await apiClient.get<PaginatedResponse<RawSaleRecord>>(
      `/sales?${params.toString()}`
    );
    return { ...res, items: res.items.map(normalizeSale) };
  },

  /** GET /sales/:saleRef */
  findOne: async (saleRef: string) =>
    normalizeSale(await apiClient.get<RawSaleRecord>(`/sales/${saleRef}`)),

  /**
   * GET /sales/bills/:id — one counter bill as it was billed, rebuilt from
   * its sales. `id` is the bill's id or any saleRef on it.
   *
   * Every copy of a bill is drawn from this: the PDF sent to the customer and
   * the reprint on All Sales. The customer's copy used to be drawn from the
   * till's own basket, which is how a bill once printed a saree twice and
   * charged for it while the database held it once.
   */
  findBill: (id: string, opts?: { priority?: boolean }) =>
    apiClient.get<RetailBill>(`/sales/bills/${id}`, opts),

  /** POST /sales/returns — record a returned saree */
  createReturn: async (payload: CreateReturnPayload) =>
    normalizeReturn(await apiClient.post<RawReturnRecord>("/sales/returns", payload)),

  /** POST /sales/returns/untracked — register a barcode-less wholesale return */
  registerReturnedSaree: async (payload: RegisterReturnedSareePayload) =>
    normalizeReturn(await apiClient.post<RawReturnRecord>("/sales/returns/untracked", payload)),

  /** POST /sales/returns/untracked/bulk — register a whole consignment at once */
  registerReturnedSarees: async (payload: RegisterReturnedSareesPayload) => {
    const raw = await apiClient.post<RawReturnRecord[]>("/sales/returns/untracked/bulk", payload);
    return raw.map(normalizeReturn);
  },

  /**
   * POST /sales/returns/dispatched — a wholesale buyer sending back pieces off
   * a consignment we dispatched to them. The sarees already exist and the
   * dispatch proves where they went, so unlike the untracked path nothing is
   * created from a description.
   */
  registerDispatchedReturns: async (payload: RegisterDispatchedReturnsPayload) => {
    const raw = await apiClient.post<RawReturnRecord[]>("/sales/returns/dispatched", payload);
    return raw.map(normalizeReturn);
  },

  /** GET /sales/returns/stock — every return, categorised, for Inventory */
  listReturnStock: (limit?: number) =>
    apiClient.get<ReturnStockItem[]>(`/sales/returns/stock${limit ? `?limit=${limit}` : ""}`),

  /** POST /sales/returns/:ref/restock — make a held return sellable */
  sendReturnToInventory: (returnRef: string) =>
    apiClient.post<RawReturnRecord>(`/sales/returns/${encodeURIComponent(returnRef)}/restock`, {}),

  /** GET /sales/returns/all */
  listReturns: async (pageSize = 100, page = 1): Promise<PaginatedResponse<BackendSaleReturn>> => {
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (page > 1) params.set("page", String(page));
    const res = await apiClient.get<PaginatedResponse<RawReturnRecord>>(
      `/sales/returns/all?${params.toString()}`
    );
    return { ...res, items: res.items.map(normalizeReturn) };
  },

  /**
   * Every sale on record, walking the paginated endpoint (the server caps a
   * page at 500). Pages after the first are fetched in parallel. `maxPages`
   * is a safety stop, not an expected limit.
   */
  listAll: async (maxPages = 40): Promise<BackendSaleRecord[]> => {
    const first = await salesApi.list(ALL_PAGE_SIZE, { page: 1 });
    const pages = Math.min(Math.ceil(first.total / ALL_PAGE_SIZE), maxPages);
    if (pages <= 1) return first.items;
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => salesApi.list(ALL_PAGE_SIZE, { page: i + 2 }))
    );
    return dedupeBy(
      [first, ...rest].flatMap((r) => r.items),
      (s) => s.saleRef
    );
  },

  /** Every return on record — same page walk as `listAll`. */
  listAllReturns: async (maxPages = 40): Promise<BackendSaleReturn[]> => {
    const first = await salesApi.listReturns(ALL_PAGE_SIZE, 1);
    const pages = Math.min(Math.ceil(first.total / ALL_PAGE_SIZE), maxPages);
    if (pages <= 1) return first.items;
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => salesApi.listReturns(ALL_PAGE_SIZE, i + 2))
    );
    return dedupeBy(
      [first, ...rest].flatMap((r) => r.items),
      (r) => r.returnRef
    );
  },
};

const ALL_PAGE_SIZE = 500;

/** A row recorded between two page fetches shifts every later page by one,
 *  so the same record can arrive twice — keep the first copy. */
function dedupeBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
