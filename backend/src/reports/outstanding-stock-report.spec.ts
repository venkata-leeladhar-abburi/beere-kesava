import {
  buildOutstandingStockReport,
  pieceCode,
  resolvePiece,
  type StockPurchase,
  type StockPurchaseLine,
  type StockWovenSaree,
} from "./outstanding-stock-report";

const NOW = new Date("2026-12-05T03:30:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const line = (
  code: string,
  quantity: number,
  extra: Partial<StockPurchaseLine> = {},
): StockPurchaseLine => ({
  code,
  quantity,
  returnedQuantity: 0,
  returnedPieceNos: [],
  price: 1000,
  sellPercent: 50,
  sareeType: "Kanchi Silk",
  color: "Red",
  ...extra,
});

const purchase = (
  id: string,
  supplierName: string,
  lines: StockPurchaseLine[],
  ageDays = 10,
): StockPurchase => ({
  id,
  supplierName,
  location: "Dharmavaram",
  date: daysAgo(ageDays),
  invoiceNumber: `INV-${id}`,
  lines,
});

const retail = (sareeId: string, amount = 1500, ageDays = 1) => ({
  sareeId,
  date: daysAgo(ageDays),
  channel: "RETAIL" as const,
  amount,
});

describe("buildOutstandingStockReport", () => {
  it("ranks suppliers by sarees sold, best seller first, and lists their stock under them", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [
        purchase("P1", "Slow Silks", [line("SLOW-1-001", 5)]),
        purchase("P2", "Fast Sarees", [line("FAST-2-001", 5)]),
      ],
      woven: [],
      sales: [
        retail(pieceCode("FAST-2-001", 1)),
        retail(pieceCode("FAST-2-001", 2)),
        retail(pieceCode("FAST-2-001", 3)),
        retail(pieceCode("SLOW-1-001", 1)),
      ],
      returns: [],
      wholesalePieces: [],
    });

    expect(report.suppliers.map((s) => [s.rank, s.name, s.sold, s.inStock])).toEqual([
      [1, "Fast Sarees", 3, 2],
      [2, "Slow Silks", 1, 4],
    ]);
    expect(report.suppliers[0].pieces.map((p) => p.sareeId)).toEqual([
      "FAST-2-001-04",
      "FAST-2-001-05",
    ]);
    expect(report.suppliers[0].sellThroughPct).toBe(60);
    expect(report.suppliers[0].salesValue).toBe(4500);
    // 2 pieces in stock at ₹1,000 cost, ₹1,500 selling.
    expect(report.suppliers[0].stockCost).toBe(2000);
    expect(report.suppliers[0].stockValue).toBe(3000);
    expect(report.supplierTotals).toMatchObject({ sources: 2, received: 10, sold: 4, inStock: 6 });
  });

  it("breaks a tie in sarees sold by sales value", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [
        purchase("P1", "Cheap", [line("A-1-001", 2)]),
        purchase("P2", "Dear", [line("B-1-001", 2)]),
      ],
      woven: [],
      sales: [retail("A-1-001-01", 1000), retail("B-1-001-01", 9000)],
      returns: [],
      wholesalePieces: [],
    });
    expect(report.suppliers.map((s) => s.name)).toEqual(["Dear", "Cheap"]);
  });

  it("groups every purchase from one supplier together, whatever the bill", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [
        purchase("P1", "Ravi Silks", [line("RAVI-1-001", 1)]),
        purchase("P2", "ravi silks ", [line("RAVI-2-001", 1)]),
      ],
      woven: [],
      sales: [],
      returns: [],
      wholesalePieces: [],
    });
    expect(report.suppliers).toHaveLength(1);
    expect(report.suppliers[0].pieces.map((p) => p.reference).sort()).toEqual(["INV-P1", "INV-P2"]);
  });

  it("leaves out pieces sent back to the supplier, named ones first, then the lowest positions", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [
        purchase("P1", "Ravi", [
          line("RAVI-1-001", 4, { returnedQuantity: 2, returnedPieceNos: [3] }),
        ]),
      ],
      woven: [],
      sales: [],
      returns: [],
      wholesalePieces: [],
    });
    const ravi = report.suppliers[0];
    expect(ravi.received).toBe(2);
    expect(ravi.pieces.map((p) => p.sareeId)).toEqual(["RAVI-1-001-02", "RAVI-1-001-04"]);
  });

  it("puts a restocked customer return back in stock, and holds one that is not restocked", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [purchase("P1", "Ravi", [line("RAVI-1-001", 2)])],
      woven: [],
      sales: [retail("RAVI-1-001-01", 1500, 5), retail("RAVI-1-001-02", 1500, 5)],
      returns: [
        { sareeId: "RAVI-1-001-01", date: daysAgo(2), restocked: true },
        { sareeId: "RAVI-1-001-02", date: daysAgo(2), restocked: false },
      ],
      wholesalePieces: [],
    });
    const ravi = report.suppliers[0];
    expect(ravi.sold).toBe(0);
    expect(ravi.customerReturns).toBe(1);
    expect(ravi.pieces.map((p) => [p.sareeId, p.note])).toEqual([
      ["RAVI-1-001-01", "Customer return, back in stock"],
    ]);
  });

  it("orders each supplier's stock oldest first", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [
        purchase("NEW", "Ravi", [line("RAVI-2-001", 1)], 5),
        purchase("OLD", "Ravi", [line("RAVI-1-001", 1)], 120),
      ],
      woven: [],
      sales: [],
      returns: [],
      wholesalePieces: [],
    });
    expect(report.suppliers[0].pieces.map((p) => [p.sareeId, p.daysInStock])).toEqual([
      ["RAVI-1-001-01", 120],
      ["RAVI-2-001-01", 5],
    ]);
    expect(report.suppliers[0].oldestDays).toBe(120);
  });

  it("keeps a sold-out supplier in the ranking with nothing listed", () => {
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [purchase("P1", "Gone", [line("GONE-1-001", 1)])],
      woven: [],
      sales: [retail("GONE-1-001-01")],
      returns: [],
      wholesalePieces: [],
    });
    expect(report.suppliers[0]).toMatchObject({ rank: 1, sold: 1, inStock: 0, pieces: [] });
    expect(report.supplierTotals.sourcesWithStock).toBe(0);
  });

  it("ranks weavers the same way, valued at selling price with no cost", () => {
    const woven = (sareeId: string, weaverId: string, name: string): StockWovenSaree => ({
      sareeId,
      weaverId,
      weaverName: name,
      weaverCode: `Wea-${weaverId}`,
      weaverVillage: "Mudireddipalli",
      batchId: "BATCH-1",
      designCode: "D-7",
      sareeType: "ST-001 · Pure Silk",
      sellingPrice: 8000,
      inSince: daysAgo(30),
    });
    const report = buildOutstandingStockReport({
      now: NOW,
      purchases: [],
      woven: [
        woven("W1-A", "1", "Ramesh"),
        woven("W2-A", "2", "Suresh"),
        woven("W2-B", "2", "Suresh"),
      ],
      sales: [retail("W2-A", 8000)],
      returns: [],
      wholesalePieces: [],
    });
    expect(report.weavers.map((w) => [w.rank, w.name, w.sold, w.inStock])).toEqual([
      [1, "Suresh", 1, 1],
      [2, "Ramesh", 0, 1],
    ]);
    expect(report.weavers[0]).toMatchObject({
      stockCost: null,
      stockValue: 8000,
      detail: "Wea-2 · Mudireddipalli",
    });
    expect(report.weavers[0].pieces[0]).toMatchObject({
      costPrice: null,
      reference: "BATCH-1",
      detail: "D-7",
    });
  });
});

describe("resolvePiece", () => {
  const at = (n: number) => daysAgo(n);

  it("treats a return older than the latest sale as history — sold again", () => {
    expect(
      resolvePiece(
        { sareeId: "X", date: at(1), channel: "RETAIL", amount: 100 },
        { sareeId: "X", date: at(5), restocked: true },
        undefined,
      ),
    ).toEqual({ kind: "sold", channel: "retail", amount: 100 });
  });

  it("counts a wholesale dispatch as the sale", () => {
    expect(resolvePiece(undefined, undefined, { sareeId: "X", date: at(3), amount: 700 })).toEqual({
      kind: "sold",
      channel: "wholesale",
      amount: 700,
    });
  });

  it("undoes a wholesale dispatch when a return came in after it", () => {
    expect(
      resolvePiece(
        undefined,
        { sareeId: "X", date: at(1), restocked: true },
        { sareeId: "X", date: at(3), amount: 700 },
      ),
    ).toEqual({ kind: "inStock", restockedReturn: true });
  });

  it("leaves a piece with no sale, return or dispatch in stock", () => {
    expect(resolvePiece(undefined, undefined, undefined)).toEqual({
      kind: "inStock",
      restockedReturn: false,
    });
  });
});
