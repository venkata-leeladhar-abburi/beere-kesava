import { BadRequestException } from "@nestjs/common";
import { notificationMocks, type NotificationsStub } from "../common/testing/notifications.stub";
import { SalesService } from "./sales.service";
import { SalesChannel } from "../generated/prisma/client";
import { passthroughSareeCodes } from "../saree-codes/testing";
import type { CreateBillDto, SaleLineFields } from "./dto/create-sale.dto";

/**
 * A counter bill is saved in one request and one transaction: every saree on
 * it is recorded, or none is. Sending the same bill again returns what was
 * saved instead of failing or writing it twice.
 */
describe("SalesService.createBill", () => {
  let prisma: any;
  let idGenerator: { nextScoped: jest.Mock };
  let auditLog: { recordAction: jest.Mock };
  let notifications: ReturnType<typeof notificationMocks> & { notifyRoleGrouped: jest.Mock };
  let service: SalesService;
  // Sales the fake database holds, as the transactions wrote them.
  let saved: Record<string, any>[];
  let refCounter: number;

  const customer = { id: "c1", name: "Chetan", phone: "7793960939", type: "RETAIL", code: null };
  const wovenRow = (sareeId: string) => ({
    sareeId,
    qcPassed: true,
    recipientType: "WEAVER",
    weaverId: "w1",
    factoryLoomId: null,
    batchId: "b-1",
    designCode: "D1",
    sareeTypeCode: "KJ-001",
  });

  const line = (sareeId: string, amount: number, extra: Partial<SaleLineFields> = {}): SaleLineFields => ({
    sareeId,
    amount,
    paymentMethod: "cash",
    originalPrice: amount,
    ...extra,
  });
  const bill = (lines: SaleLineFields[], extra: Partial<CreateBillDto> = {}): CreateBillDto => ({
    billId: "11111111-1111-4111-8111-111111111111",
    channel: SalesChannel.RETAIL,
    customerId: "c1",
    lines,
    ...extra,
  });

  beforeEach(() => {
    saved = [];
    refCounter = 0;
    prisma = {
      batchSareeRow: {
        findUnique: jest.fn(({ where }) => Promise.resolve(wovenRow(where.sareeId))),
        findMany: jest.fn().mockResolvedValue([]),
      },
      saree: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn((args) => ({ op: "saree", args })),
      },
      purchaseSareeLine: { findMany: jest.fn().mockResolvedValue([]) },
      dispatchSaree: { findMany: jest.fn().mockResolvedValue([]) },
      inventoryRecord: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn((args) => ({ op: "inventory", args })),
      },
      returnRecord: { findFirst: jest.fn().mockResolvedValue(null) },
      customer: { findUnique: jest.fn().mockResolvedValue(customer) },
      firm: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      saleRecord: {
        // Only "is this saree already sold?" reaches findFirst here.
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            saved
              .filter((s) => s.billId === where.billId)
              .sort((a, b) => a.date.getTime() - b.date.getTime()),
          ),
        ),
        create: jest.fn((args) => ({ op: "sale", args })),
      },
      $transaction: jest.fn((ops: { op: string; args: any }[]) => {
        for (const o of ops) if (o.op === "sale") saved.push({ ...o.args.data });
        return Promise.resolve(ops);
      }),
    };
    idGenerator = {
      nextScoped: jest.fn(() => Promise.resolve(`RETAIL-Chetan-${String(++refCounter).padStart(3, "0")}`)),
    };
    auditLog = { recordAction: jest.fn().mockResolvedValue(undefined) };
    notifications = { ...notificationMocks(), notifyRoleGrouped: jest.fn().mockResolvedValue(null) };
    service = new SalesService(
      prisma,
      idGenerator as any,
      auditLog as any,
      notifications as unknown as NotificationsStub,
      passthroughSareeCodes,
    );
  });

  it("writes every saree in one transaction, numbered and dated in basket order", async () => {
    const result = await service.createBill(
      bill([line("SAREE-A", 1350), line("SAREE-B", 1500), line("SAREE-C", 2000)]),
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(saved.map((s) => [s.sareeId, s.saleRef])).toEqual([
      ["SAREE-A", "RETAIL-Chetan-001"],
      ["SAREE-B", "RETAIL-Chetan-002"],
      ["SAREE-C", "RETAIL-Chetan-003"],
    ]);
    const times = saved.map((s) => s.date.getTime());
    expect(times[0]).toBeLessThan(times[1]);
    expect(times[1]).toBeLessThan(times[2]);
    expect(saved.every((s) => s.billId === "11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(result.map((s: any) => s.saleRef)).toEqual([
      "RETAIL-Chetan-001",
      "RETAIL-Chetan-002",
      "RETAIL-Chetan-003",
    ]);
    // One audit entry per saree, and the bill's one feed notification.
    expect(auditLog.recordAction).toHaveBeenCalledTimes(3);
    expect(notifications.notifyRoleGrouped).toHaveBeenCalledTimes(1);
  });

  it("records nothing when one saree on the bill can't be sold, and names it", async () => {
    prisma.saleRecord.findFirst.mockImplementation(({ where }: any) =>
      Promise.resolve(where.sareeId === "SAREE-B" ? { date: new Date("2026-11-01") } : null),
    );

    await expect(
      service.createBill(bill([line("SAREE-A", 1350), line("SAREE-B", 1500)])),
    ).rejects.toThrow("Saree SAREE-B has already been sold");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    expect(idGenerator.nextScoped).not.toHaveBeenCalled();
  });

  it("returns the saved bill when the same bill is sent again, writing nothing", async () => {
    const sent = bill([line("SAREE-A", 1350), line("SAREE-B", 1500)]);
    await service.createBill(sent);
    prisma.$transaction.mockClear();

    const again = await service.createBill(sent);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(again.map((s: any) => s.sareeId)).toEqual(["SAREE-A", "SAREE-B"]);
    expect(saved).toHaveLength(2);
  });

  it("writes only the sarees a resend adds to a bill already saved", async () => {
    await service.createBill(bill([line("SAREE-A", 1350)]));

    await service.createBill(bill([line("SAREE-A", 1350), line("SAREE-B", 1500)]));

    expect(saved.map((s) => s.sareeId)).toEqual(["SAREE-A", "SAREE-B"]);
  });

  it("refuses a resend that leaves out a saree the bill was saved with", async () => {
    await service.createBill(bill([line("SAREE-A", 1350), line("SAREE-B", 1500)]));

    await expect(service.createBill(bill([line("SAREE-A", 1350)]))).rejects.toThrow(
      /already saved with SAREE-B/,
    );
    expect(saved).toHaveLength(2);
  });

  it("refuses the same saree twice on one bill", async () => {
    await expect(
      service.createBill(bill([line("SAREE-A", 1350), line("SAREE-A", 1350)])),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("never writes a bill twice when a retry arrives while the first is still saving", async () => {
    const sent = bill([line("SAREE-A", 1350), line("SAREE-B", 1500)]);

    const [first, second] = await Promise.all([service.createBill(sent), service.createBill(sent)]);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(2);
    expect(second.map((s: any) => s.saleRef)).toEqual(first.map((s: any) => s.saleRef));
  });

  it("holds every line to the same GST and payment rules as a single sale", async () => {
    await expect(
      service.createBill(
        bill([
          line("SAREE-A", 1050, { gstRate: 5, gstAmount: 50 }),
          // 5% of 1,000 is 50, not 90.
          line("SAREE-B", 1090, { gstRate: 5, gstAmount: 90 }),
        ]),
      ),
    ).rejects.toThrow(/does not match 5%/);
    expect(saved).toEqual([]);

    await expect(
      service.createBill(
        bill([
          line("SAREE-A", 1500, {
            paymentMethod: "split",
            payments: [
              { method: "cash", amount: 500 },
              { method: "upi", amount: 900 },
            ],
          }),
        ]),
      ),
    ).rejects.toThrow(/Payments add up to/);
    expect(saved).toEqual([]);
  });

  it("records a split payment's legs on each saree", async () => {
    await service.createBill(
      bill([
        line("SAREE-A", 1500, {
          paymentMethod: "split",
          payments: [
            { method: "cash", amount: 600 },
            { method: "upi", amount: 900, reference: "UTR123" },
          ],
        }),
      ]),
    );

    expect(saved[0]).toMatchObject({
      paymentMethod: "split",
      payments: {
        create: [
          { method: "cash", amount: 600, reference: null },
          { method: "upi", amount: 900, reference: "UTR123" },
        ],
      },
    });
  });
});
