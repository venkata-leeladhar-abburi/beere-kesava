import { BadRequestException } from "@nestjs/common";
import { WhatsAppSalesService } from "./whatsapp-sales.service";
import { UNCONFIRMED_SEND } from "./whatsapp.service";

/**
 * The bill PDF is drawn by the till and the server cannot read inside it, so
 * the till declares what it printed and it is checked against the sales
 * before anything goes out. Bill RETAIL-H-144-001 reached a customer showing
 * ten sarees and ₹74,046 while its nine sales came to ₹66,338; nothing
 * stopped it.
 */
describe("WhatsAppSalesService — a bill that disagrees with its sales is not sent", () => {
  let prisma: any;
  let storage: any;
  let whatsapp: any;
  let service: WhatsAppSalesService;

  const file = { originalname: "bill.pdf", buffer: Buffer.from("%PDF") } as any;

  const sale = (saleRef: string, amount: number) => ({
    saleRef,
    sareeId: `S-${saleRef}`,
    amount,
    date: new Date("2026-11-03T07:40:45.000Z"),
    paymentMethod: "cash",
    paymentRef: null,
    payments: [],
    customer: { name: "H L patil", phone: "7829990797" },
    soldBy: { firstName: "BEERE", lastName: "VAMSI KUMAR" },
  });

  beforeEach(() => {
    prisma = {
      saleRecord: {
        findMany: jest
          .fn()
          .mockResolvedValue([sale("RETAIL-H-144-001", 7380), sale("RETAIL-H-144-002", 7708)]),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      whatsAppMessage: { findMany: jest.fn().mockResolvedValue([]) },
    };
    storage = {
      upload: jest.fn().mockResolvedValue("documents/x.pdf"),
      resolveUrl: jest.fn().mockResolvedValue("https://r2/x.pdf"),
    };
    whatsapp = {
      sendTemplate: jest.fn().mockResolvedValue({ status: "SENT" }),
      sanitiseParam: (v: string) => v,
    };
    service = new WhatsAppSalesService({ get: () => "" } as any, prisma, storage, whatsapp);
  });

  it("refuses a bill whose printed total is not what the sales come to", async () => {
    await expect(
      service.sendSaleBill(["RETAIL-H-144-001", "RETAIL-H-144-002"], file, "u1", undefined, 74046),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Nothing was uploaded and nothing was sent — the customer never sees it.
    expect(storage.upload).not.toHaveBeenCalled();
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  it("refuses a bill that carries the same sale twice", async () => {
    await expect(
      service.sendSaleBill(["RETAIL-H-144-001", "RETAIL-H-144-001"], file, "u1"),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  it("sends a bill whose total matches the sales", async () => {
    await service.sendSaleBill(
      ["RETAIL-H-144-001", "RETAIL-H-144-002"],
      file,
      "u1",
      undefined,
      15088,
    );

    expect(whatsapp.sendTemplate).toHaveBeenCalled();
    const sent = whatsapp.sendTemplate.mock.calls[0]![0];
    expect(sent.destination).toBe("7829990797");
    expect(sent.templateParams).toContain("15,088");
  });

  it("sends a bill that declares no total at all, as an older till does", async () => {
    await service.sendSaleBill(["RETAIL-H-144-001", "RETAIL-H-144-002"], file, "u1");

    expect(whatsapp.sendTemplate).toHaveBeenCalled();
  });

  it("allows the paisa rounding a GST bill carries", async () => {
    await service.sendSaleBill(
      ["RETAIL-H-144-001", "RETAIL-H-144-002"],
      file,
      "u1",
      undefined,
      15088.001,
    );

    expect(whatsapp.sendTemplate).toHaveBeenCalled();
  });
});

/**
 * A customer received the same bill twice on WhatsApp: the counter retried a
 * send that had in fact gone through. AiSensy can't recognise a repeat, so
 * the server's own log of what went out is what stops it.
 */
describe("WhatsAppSalesService — one bill is never sent twice", () => {
  const BILL = "RETAIL-H-200-001";
  const file = { originalname: "bill.pdf", buffer: Buffer.from("%PDF") } as any;
  let log: any[];
  let whatsapp: any;
  let service: WhatsAppSalesService;

  const sale = (phone: string | null = "7829990797") => ({
    saleRef: BILL,
    customerId: "c1",
    amount: 5000,
    date: new Date("2026-11-30T07:40:45.000Z"),
    paymentMethod: "cash",
    payments: [],
    customer: { name: "Asha", phone },
    soldBy: { firstName: "Ravi", lastName: "K" },
  });

  const build = (phone: string | null = "7829990797", status = "SENT", error?: string) => {
    log = [];
    let id = 0;
    const prisma = {
      saleRecord: { findMany: jest.fn().mockResolvedValue([sale(phone)]) },
      user: { findMany: jest.fn().mockResolvedValue([{ mobile: "9000000001" }]) },
      whatsAppMessage: {
        findMany: jest.fn(({ where }: any) =>
          Promise.resolve(log.filter((m) => m.relatedId === where.relatedId).reverse()),
        ),
      },
    };
    const storage = {
      upload: jest.fn().mockResolvedValue("documents/x.pdf"),
      resolveUrl: jest.fn().mockResolvedValue("https://r2/x.pdf"),
    };
    whatsapp = {
      sanitiseParam: (v: string) => v,
      sendTemplate: jest.fn(async (input: any) => {
        // A real AiSensy call takes a moment — long enough for a second tap.
        await new Promise((r) => setTimeout(r, 5));
        const row = {
          id: String(++id),
          campaignName: input.campaignName,
          relatedId: input.relatedId,
          status: input.campaignName === "bk_retail_bill_" ? status : "SENT",
          errorMessage: input.campaignName === "bk_retail_bill_" ? (error ?? null) : null,
        };
        log.push(row);
        return row;
      }),
    };
    service = new WhatsAppSalesService(
      { get: () => "" } as any,
      prisma as any,
      storage as any,
      whatsapp,
    );
  };

  const customerSends = () =>
    whatsapp.sendTemplate.mock.calls.filter((c: any[]) => c[0].campaignName === "bk_retail_bill_")
      .length;
  const adminSends = () =>
    whatsapp.sendTemplate.mock.calls.filter(
      (c: any[]) => c[0].campaignName === "bk_admin_sale_alert_",
    ).length;
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("sends once when the button is tapped three times at once", async () => {
    build();
    const results = await Promise.all([
      service.sendSaleBill([BILL], file, "u1"),
      service.sendSaleBill([BILL], file, "u1"),
      service.sendSaleBill([BILL], file, "u1"),
    ]);
    await settle();

    expect(customerSends()).toBe(1);
    expect(adminSends()).toBe(1);
    expect(results.filter((r) => r.alreadySent)).toHaveLength(2);
  });

  it("answers 'already sent' to a retry after the bill went out", async () => {
    build();
    await service.sendSaleBill([BILL], file, "u1");
    await settle();
    const retry = await service.sendSaleBill([BILL], file, "u1");
    await settle();

    expect(customerSends()).toBe(1);
    expect(adminSends()).toBe(1);
    expect(retry.alreadySent).toBe(true);
    expect(retry.customer?.status).toBe("SENT");
  });

  it("retries a customer copy WhatsApp refused, without telling the owners again", async () => {
    build("7829990797", "FAILED", "Invalid template");
    const first = await service.sendSaleBill([BILL], file, "u1");
    await settle();
    expect(first.customer?.status).toBe("FAILED");

    await service.sendSaleBill([BILL], file, "u1");
    await settle();

    expect(customerSends()).toBe(2);
    expect(adminSends()).toBe(1);
  });

  it("does not resend a copy that timed out unless staff ask to", async () => {
    build("7829990797", "FAILED", `${UNCONFIRMED_SEND} The operation was aborted due to timeout`);
    const first = await service.sendSaleBill([BILL], file, "u1");
    await settle();
    expect(first.unconfirmed).toBe(true);

    const retry = await service.sendSaleBill([BILL], file, "u1");
    await settle();
    expect(customerSends()).toBe(1);
    expect(retry.unconfirmed).toBe(true);

    await service.sendSaleBill([BILL], file, "u1", undefined, undefined, {
      resendUnconfirmed: true,
    });
    await settle();
    expect(customerSends()).toBe(2);
    expect(adminSends()).toBe(1);
  });

  it("does not alert the owners twice for a walk-in with no number", async () => {
    build(null);
    await service.sendSaleBill([BILL], file, "u1");
    await settle();
    const retry = await service.sendSaleBill([BILL], file, "u1");
    await settle();

    expect(customerSends()).toBe(0);
    expect(adminSends()).toBe(1);
    expect(retry.alreadySent).toBe(true);
  });
});
