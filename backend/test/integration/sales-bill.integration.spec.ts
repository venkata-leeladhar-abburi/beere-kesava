/**
 * POST /sales/bill against real Postgres: a whole counter bill is recorded in
 * one transaction — every saree or none — and sending the same bill again,
 * even while the first is still saving, never writes it twice.
 */
import { randomUUID } from "crypto";
import { createTestApp, loginAs, SEEDED, TestApp, unique, type Envelope } from "../utils/test-app";

interface Sale {
  saleRef: string;
  sareeId: string;
  amount: string;
  paymentMethod: string | null;
  payments: { method: string; amount: string }[];
}

describe("Sales — a whole bill in one request (integration)", () => {
  let testApp: TestApp;
  let token: string;
  let customerId: string;

  /** Sarees that entered stock as registered returns: sellable as they are. */
  const stock = async (count: number) => {
    const ids = Array.from({ length: count }, (_, i) => `ITBILL${unique()}X${"ABCDEFGH"[i]}`);
    await testApp.prisma.saree.createMany({
      data: ids.map((id) => ({ id, origin: "EXTERNAL", status: "UNSOLD" })),
    });
    return ids;
  };

  const postBill = (body: Record<string, unknown>) =>
    testApp.http.post("/sales/bill").set("Authorization", `Bearer ${token}`).send(body);

  const cashLine = (sareeId: string, amount: number) => ({
    sareeId,
    amount,
    paymentMethod: "cash",
    originalPrice: amount,
  });

  beforeAll(async () => {
    testApp = await createTestApp();
    token = await loginAs(testApp.http, SEEDED.superadmin.phone, testApp.prisma);
    const customer = await testApp.prisma.customer.create({
      data: { name: `IT Bill ${unique()}`, phone: "7000000001", type: "RETAIL" },
    });
    customerId = customer.id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it("records every saree of a split, GST bill in one go, in basket order", async () => {
    const ids = await stock(3);
    const billId = randomUUID();
    // 5% GST included in each amount; paid part cash, part UPI.
    const res = await postBill({
      billId,
      channel: "RETAIL",
      customerId,
      lines: [
        {
          sareeId: ids[0],
          amount: 1050,
          gstRate: 5,
          gstAmount: 50,
          paymentMethod: "split",
          payments: [
            { method: "cash", amount: 450 },
            { method: "upi", amount: 600, reference: "UTR1" },
          ],
        },
        { sareeId: ids[1], amount: 2100, gstRate: 5, gstAmount: 100, paymentMethod: "upi" },
        { sareeId: ids[2], amount: 3150, gstRate: 5, gstAmount: 150, paymentMethod: "upi" },
      ],
    });

    expect(res.status).toBe(201);
    const sales = (res.body as Envelope<Sale[]>).data;
    expect(sales.map((s) => s.sareeId)).toEqual(ids);
    const refNumbers = sales.map((s) => Number(s.saleRef.split("-").pop()));
    expect(refNumbers).toEqual([...refNumbers].sort((a, b) => a - b));
    expect(sales[0]!.paymentMethod).toBe("split");
    expect(sales[0]!.payments.map((p) => [p.method, Number(p.amount)]).sort()).toEqual([
      ["cash", 450],
      ["upi", 600],
    ]);

    // Stock and the bill everyone prints from agree with what was charged.
    const sarees = await testApp.prisma.saree.findMany({ where: { id: { in: ids } } });
    expect(sarees.every((s) => s.status === "RETAIL")).toBe(true);
    const inventory = await testApp.prisma.inventoryRecord.findMany({ where: { sareeId: { in: ids } } });
    expect(inventory.map((r) => r.status)).toEqual(["SOLD", "SOLD", "SOLD"]);
    const billRes = await testApp.http
      .get(`/sales/bills/${billId}`)
      .set("Authorization", `Bearer ${token}`);
    const printed = (billRes.body as Envelope<{ billRef: string; total: number; gst: { amount: number } }>)
      .data;
    expect(printed.billRef).toBe(sales[0]!.saleRef);
    expect(printed.total).toBe(6300);
    expect(printed.gst.amount).toBe(300);
  });

  it("records nothing when one saree on the bill is already sold", async () => {
    const ids = await stock(3);
    await testApp.prisma.saree.update({ where: { id: ids[1] }, data: { status: "RETAIL" } });
    const billId = randomUUID();

    const res = await postBill({
      billId,
      channel: "RETAIL",
      customerId,
      lines: ids.map((id) => cashLine(id, 1000)),
    });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(ids[1]);
    expect(await testApp.prisma.saleRecord.count({ where: { billId } })).toBe(0);
    const untouched = await testApp.prisma.saree.findMany({ where: { id: { in: [ids[0]!, ids[2]!] } } });
    expect(untouched.every((s) => s.status === "UNSOLD")).toBe(true);
  });

  it("hands back the saved bill when it is sent again, without a second copy", async () => {
    const ids = await stock(2);
    const body = { billId: randomUUID(), channel: "RETAIL", customerId, lines: ids.map((id) => cashLine(id, 1500)) };

    const first = await postBill(body);
    const again = await postBill(body);

    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    const refs = (r: typeof first) => (r.body as Envelope<Sale[]>).data.map((s) => s.saleRef);
    expect(refs(again)).toEqual(refs(first));
    expect(await testApp.prisma.saleRecord.count({ where: { billId: body.billId } })).toBe(2);
  });

  it("writes a bill once when a retry arrives while the first is still saving", async () => {
    const ids = await stock(3);
    const body = { billId: randomUUID(), channel: "RETAIL", customerId, lines: ids.map((id) => cashLine(id, 900)) };

    const results = await Promise.all([postBill(body), postBill(body), postBill(body)]);

    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await testApp.prisma.saleRecord.count({ where: { billId: body.billId } })).toBe(3);
  });

  it("refuses a bill with no sarees", async () => {
    const res = await postBill({ billId: randomUUID(), channel: "RETAIL", customerId, lines: [] });
    expect(res.status).toBe(400);
  });
});
