import { NotFoundException } from "@nestjs/common";
import { notificationMocks, type NotificationsStub } from "../common/testing/notifications.stub";
import { SalesService } from "./sales.service";
import { SalesChannel } from "../generated/prisma/client";
import { passthroughSareeCodes } from "../saree-codes/testing";

/**
 * findBill rebuilds a counter bill from its sales. Every copy of a bill — the
 * PDF sent to the customer, the reprint on All Sales — is drawn from it, so a
 * copy can no longer show something the sales don't: bill RETAIL-H-144-001
 * printed a saree twice and charged ₹74,046 against ₹66,338 of records.
 */
describe("SalesService — one bill, rebuilt from its sales", () => {
  let prisma: any;
  let service: SalesService;

  const customer = {
    id: "c1",
    name: "H L patil",
    phone: "7829990797",
    address: null,
  };

  const row = (over: Record<string, unknown> = {}) => ({
    saleRef: "RETAIL-H-144-001",
    sareeId: "NA-EXOL-001-07",
    billId: "b1",
    channel: SalesChannel.RETAIL,
    date: new Date("2026-11-03T07:40:45.000Z"),
    amount: 7380,
    gstRate: null,
    gstAmount: null,
    customerGstin: null,
    sellerGstin: null,
    originalPrice: 9000,
    discountNote: "bill discount 18%",
    paymentMethod: "cash",
    paymentRef: null,
    payments: [],
    customer,
    soldBy: { id: "u1", firstName: "BEERE", lastName: "VAMSI KUMAR", role: "SHOP" },
    saree: { sareeTypeCode: null, sareeType: null },
    ...over,
  });

  beforeEach(() => {
    prisma = {
      saleRecord: { findMany: jest.fn(), findUnique: jest.fn() },
      // No saree resolves to a weave/purchase row, so loadSareeDetails
      // returns nothing and the stored rate is what gets printed.
      batchSareeRow: { findMany: jest.fn().mockResolvedValue([]) },
      saree: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseSareeLine: { findMany: jest.fn().mockResolvedValue([]) },
    };
    service = new SalesService(
      prisma,
      {} as any,
      {} as any,
      notificationMocks() as unknown as NotificationsStub,
      passthroughSareeCodes,
    );
  });

  it("totals the bill from its sales and prints the rate each piece was billed at", async () => {
    prisma.saleRecord.findMany.mockResolvedValue([
      row(),
      row({
        saleRef: "RETAIL-H-144-002",
        sareeId: "NA-EXOL-002-07",
        amount: 7708,
        originalPrice: 9400,
      }),
    ]);

    const bill = await service.findBill("b1");

    expect(bill.billRef).toBe("RETAIL-H-144-001");
    expect(bill.sareeCount).toBe(2);
    expect(bill.retailTotal).toBe(18400);
    expect(bill.discount).toBe(3312);
    expect(bill.total).toBe(15088);
    expect(bill.lines.map((l) => l.rate)).toEqual([9000, 9400]);
    expect(bill.lines.map((l) => l.discount)).toEqual([1620, 1692]);
    expect(bill.customer.name).toBe("H L patil");
    expect(bill.soldBy).toBe("BEERE VAMSI KUMAR");
  });

  it("shows no discount on a sale written before the rate was kept", async () => {
    prisma.saleRecord.findMany.mockResolvedValue([
      row({ originalPrice: null, discountNote: null, amount: 7380 }),
    ]);

    const bill = await service.findBill("b1");

    // Nothing to compare the amount against, so the piece simply prints at
    // what was paid — as these reprints always have.
    expect(bill.lines[0].rate).toBe(7380);
    expect(bill.lines[0].discount).toBe(0);
    expect(bill.retailTotal).toBe(7380);
    expect(bill.total).toBe(7380);
  });

  it("keeps a GST bill's totals exact to the paisa", async () => {
    prisma.saleRecord.findMany.mockResolvedValue([
      row({
        amount: 7749,
        gstAmount: 369,
        gstRate: 5,
        originalPrice: 9000,
        sellerGstin: "29ABCDE1234F1Z5",
      }),
      row({
        saleRef: "RETAIL-H-144-002",
        amount: 7749.45,
        gstAmount: 369.02,
        gstRate: 5,
        originalPrice: 9000,
      }),
    ]);

    const bill = await service.findBill("b1");

    expect(bill.total).toBe(15498.45);
    expect(bill.gst).toEqual({
      rate: 5,
      amount: 738.02,
      customerGstin: null,
      sellerGstin: "29ABCDE1234F1Z5",
    });
  });

  it("sums a split bill's legs by method", async () => {
    prisma.saleRecord.findMany.mockResolvedValue([
      row({
        paymentMethod: "split",
        payments: [
          { method: "cash", amount: 5000, reference: null },
          { method: "upi", amount: 2380, reference: "TXN1" },
        ],
      }),
      row({
        saleRef: "RETAIL-H-144-002",
        paymentMethod: "split",
        payments: [{ method: "cash", amount: 7380, reference: null }],
      }),
    ]);

    const bill = await service.findBill("b1");

    expect(bill.payments).toEqual([
      { method: "cash", amount: 12380, reference: null },
      { method: "upi", amount: 2380, reference: "TXN1" },
    ]);
  });

  it("finds the whole bill from any one of its sale refs", async () => {
    prisma.saleRecord.findMany
      .mockResolvedValueOnce([]) // nothing has billId "RETAIL-H-144-002"
      .mockResolvedValueOnce([row(), row({ saleRef: "RETAIL-H-144-002" })]);
    prisma.saleRecord.findUnique.mockResolvedValue({ billId: "b1" });

    const bill = await service.findBill("RETAIL-H-144-002");

    expect(bill.sareeCount).toBe(2);
    expect(bill.billRef).toBe("RETAIL-H-144-001");
  });

  it("treats a sale from before counter bills had an id as a bill of one", async () => {
    prisma.saleRecord.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row({ billId: null })]);
    prisma.saleRecord.findUnique.mockResolvedValue({ billId: null });

    const bill = await service.findBill("RETAIL-H-144-001");

    expect(bill.sareeCount).toBe(1);
    expect(bill.billId).toBeNull();
  });

  it("refuses a bill that does not exist", async () => {
    prisma.saleRecord.findMany.mockResolvedValue([]);
    prisma.saleRecord.findUnique.mockResolvedValue(null);

    await expect(service.findBill("nope")).rejects.toBeInstanceOf(NotFoundException);
  });
});
