/**
 * A counter bill, as the server hands it back, turned into the props the
 * printed bill is drawn from.
 * ═══════════════════════════════════════════════════════════════════════════
 * Every copy of a bill goes through here: the PDF sent to the customer on
 * WhatsApp and the reprint on All Sales. The customer's copy used to be drawn
 * from the till's own basket instead, which is how bill RETAIL-H-144-001
 * printed a saree twice and charged ₹74,046 for ₹66,338 of recorded sales —
 * the basket held a piece the database never did. Drawing every copy from the
 * sales themselves means a bill can no longer say something the shop's books
 * don't.
 *
 * Amounts come straight from the sales and are exact. How the discount is
 * *attributed* is reconstructed: a sale stores one blended discount per piece,
 * not the split between "this saree was 10% off" and "18% off the whole bill".
 * A discount note shared by every line is a bill-wide discount and is shown as
 * one row, which is how the counter writes it; anything else is shown against
 * the lines it came off. Either way the rows add up to what was paid.
 */
import type { RetailBill } from "../../shared/api/sales";
import type { PaymentLeg } from "./salePayment";

/** What a printed bill needs, independent of the component that draws it. */
export interface RetailBillDocumentData {
  billRef: string;
  billDate: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  lines: {
    sareeId: string;
    type?: string;
    soldPrice: number;
    source?: { kind: "weaver" | "factory" | "external"; name: string; detail?: string };
    originalPrice?: number;
    discountNote?: string;
  }[];
  total: number;
  billDiscount?: { amount: number; note?: string };
  gst?: {
    rate: number;
    amount: number;
    customerGstin?: string;
    sellerGstin?: string;
  };
  payments?: PaymentLeg[];
  paymentMethod?: string;
  paymentRef?: string;
  soldBy?: string;
  saleRefs?: string[];
}

/** "03 Nov 2026", as the bill prints its date. */
function billDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/**
 * The one note every discounted line shares, when there is one — the counter
 * applying a discount to the whole bill writes the same note on every piece.
 * Null when the lines disagree, or when nothing was discounted.
 */
function sharedDiscountNote(bill: RetailBill): string | null {
  const discounted = bill.lines.filter((l) => l.discount > 0);
  if (discounted.length === 0 || discounted.length !== bill.lines.length) return null;
  const [first, ...rest] = discounted;
  if (!first!.discountNote) return null;
  return rest.every((l) => l.discountNote === first!.discountNote) ? first!.discountNote : null;
}

export function toRetailBillDocumentData(bill: RetailBill): RetailBillDocumentData {
  const billWide = sharedDiscountNote(bill);
  const legs: PaymentLeg[] | undefined = bill.payments
    ? bill.payments.map((p) => ({
        method: p.method,
        amount: Number(p.amount),
        reference: p.reference,
      }))
    : undefined;

  return {
    billRef: bill.billRef,
    billDate: billDate(bill.date),
    customerName: bill.customer.name,
    customerPhone: bill.customer.phone ?? undefined,
    customerAddress: bill.customer.address ?? undefined,
    lines: bill.lines.map((l) => ({
      sareeId: l.sareeId,
      type: l.sareeType ?? undefined,
      // Printed on the admin copy only — RetailBillDocument drops it from the
      // customer's.
      source: l.source
        ? { kind: l.source.kind, name: l.source.name, detail: l.source.detail ?? undefined }
        : undefined,
      // On a bill-wide discount the lines stand at their full rate and the
      // discount is taken off once, below the table — the shape the counter
      // prints. Otherwise each line carries its own.
      soldPrice: billWide ? l.rate : l.amount - l.gstAmount,
      originalPrice: billWide ? undefined : l.rate,
      discountNote: billWide ? undefined : (l.discountNote ?? undefined),
    })),
    total: bill.total,
    billDiscount: billWide ? { amount: bill.discount, note: billWide } : undefined,
    gst: bill.gst
      ? {
          rate: bill.gst.rate,
          amount: bill.gst.amount,
          customerGstin: bill.gst.customerGstin ?? undefined,
          sellerGstin: bill.gst.sellerGstin ?? undefined,
        }
      : undefined,
    payments: legs,
    paymentMethod: bill.paymentMethod ?? undefined,
    paymentRef: bill.paymentRef ?? undefined,
    soldBy: bill.soldBy ?? undefined,
    saleRefs: bill.lines.length > 1 ? bill.lines.map((l) => l.saleRef) : undefined,
  };
}
