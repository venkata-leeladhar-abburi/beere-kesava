import { BadRequestException } from "@nestjs/common";
import { WhatsAppSalesService } from "./whatsapp-sales.service";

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
