import { describe, it, expect } from "vitest";
import { toRetailBillDocumentData } from "./retailBill";
import type { RetailBill, RetailBillLine } from "../../shared/api/sales";

const line = (over: Partial<RetailBillLine> = {}): RetailBillLine => ({
  saleRef: "RETAIL-H-1-001",
  sareeId: "NA-EXOL-001-07",
  sareeType: "SAREE",
  source: null,
  rate: 9000,
  discount: 1620,
  discountNote: "bill discount 18%",
  amount: 7380,
  gstAmount: 0,
  payments: null,
  ...over,
});

const bill = (over: Partial<RetailBill> = {}): RetailBill => ({
  billId: "b1",
  billRef: "RETAIL-H-1-001",
  date: "2026-11-03T07:40:45.000Z",
  channel: "RETAIL",
  customer: { id: "c1", name: "H L patil", phone: "7829990797", address: null },
  soldBy: "BEERE VAMSI KUMAR",
  lines: [line()],
  sareeCount: 1,
  retailTotal: 9000,
  discount: 1620,
  total: 7380,
  gst: null,
  paymentMethod: "cash",
  paymentRef: null,
  payments: null,
  ...over,
});

describe("toRetailBillDocumentData", () => {
  it("prints a discount every line shares as one bill-wide row", () => {
    const data = toRetailBillDocumentData(
      bill({
        lines: [line(), line({ saleRef: "RETAIL-H-1-002", sareeId: "NA-EXOL-001-06" })],
        sareeCount: 2,
        retailTotal: 18000,
        discount: 3240,
        total: 14760,
      })
    );

    // The lines stand at their full rate and the discount comes off once —
    // the shape the counter prints a bill discount in.
    expect(data.lines.map((l) => l.soldPrice)).toEqual([9000, 9000]);
    expect(data.lines.every((l) => l.originalPrice === undefined)).toBe(true);
    expect(data.billDiscount).toEqual({ amount: 3240, note: "bill discount 18%" });
    expect(data.total).toBe(14760);
  });

  it("keeps discounts on their own lines when they differ", () => {
    const data = toRetailBillDocumentData(
      bill({
        lines: [
          line({ discountNote: "10% off", rate: 9000, discount: 900, amount: 8100 }),
          line({
            saleRef: "RETAIL-H-1-002",
            sareeId: "NA-EXOL-001-06",
            discountNote: "festival offer",
            rate: 8000,
            discount: 500,
            amount: 7500,
          }),
        ],
        sareeCount: 2,
        retailTotal: 17000,
        discount: 1400,
        total: 15600,
      })
    );

    expect(data.billDiscount).toBeUndefined();
    expect(data.lines.map((l) => l.originalPrice)).toEqual([9000, 8000]);
    expect(data.lines.map((l) => l.soldPrice)).toEqual([8100, 7500]);
    expect(data.lines.map((l) => l.discountNote)).toEqual(["10% off", "festival offer"]);
  });

  it("leaves an undiscounted bill with no discount rows at all", () => {
    const data = toRetailBillDocumentData(
      bill({
        lines: [line({ rate: 9000, discount: 0, discountNote: null, amount: 9000 })],
        retailTotal: 9000,
        discount: 0,
        total: 9000,
      })
    );

    expect(data.billDiscount).toBeUndefined();
    expect(data.lines[0]!.soldPrice).toBe(9000);
  });

  it("shows a line's price before GST, which is charged on the bill", () => {
    const data = toRetailBillDocumentData(
      bill({
        lines: [
          line({ rate: 9000, discount: 0, discountNote: null, amount: 9450, gstAmount: 450 }),
        ],
        retailTotal: 9000,
        discount: 0,
        total: 9450,
        gst: { rate: 5, amount: 450, customerGstin: null, sellerGstin: "29ABCDE1234F1Z5" },
      })
    );

    expect(data.lines[0]!.soldPrice).toBe(9000);
    expect(data.gst).toEqual({
      rate: 5,
      amount: 450,
      customerGstin: undefined,
      sellerGstin: "29ABCDE1234F1Z5",
    });
  });

  it("carries every ref on a multi-saree bill and none on a single", () => {
    expect(toRetailBillDocumentData(bill()).saleRefs).toBeUndefined();
    expect(
      toRetailBillDocumentData(
        bill({ lines: [line(), line({ saleRef: "RETAIL-H-1-002" })], sareeCount: 2 })
      ).saleRefs
    ).toEqual(["RETAIL-H-1-001", "RETAIL-H-1-002"]);
  });

  it("names each saree's source, for the admin copy", () => {
    const data = toRetailBillDocumentData(
      bill({
        lines: [
          line({ source: { kind: "external", name: "PAARVATHI SAREES", detail: "Invoice EXOL" } }),
        ],
      })
    );

    expect(data.lines[0]!.source).toEqual({
      kind: "external",
      name: "PAARVATHI SAREES",
      detail: "Invoice EXOL",
    });
  });
});
