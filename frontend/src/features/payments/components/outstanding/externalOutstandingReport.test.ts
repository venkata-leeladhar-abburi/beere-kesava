/**
 * The report model and the workbook built from it.
 *
 * The rule under test is the one the whole feature rests on: a download and a
 * printout must describe exactly the pieces they list. The easy way to get
 * that wrong is to take a purchase row's own `unsoldCount`, which still
 * describes the whole bill after the caller has narrowed `unsoldSarees` to one
 * ageing band — so the headline says 140 above a list of 2.
 */
import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import type { PurchaseOutstanding, UnifiedSaree } from "@/features/customers";
import {
  ALL_LABEL,
  buildExternalOutstandingReport,
  filterSummary,
  reportFileStem,
} from "./externalOutstandingReport";
import { buildExternalOutstandingWorkbook } from "./externalOutstandingWorkbook";
import { buildWorkbookBlob, buildWorkbookParts } from "@/shared/ui/data/styledWorkbook";
import { sareeColumns } from "./externalOutstandingColumns";

function saree(sareeId: string, o: Partial<UnifiedSaree> = {}): UnifiedSaree {
  return {
    sareeId,
    origin: "external",
    purchaseId: "EXT-A",
    batchId: null,
    designCode: "D-1",
    sareeTypeCode: "SSS-07",
    sareeTypeName: "Soft Silk",
    weight: "650g",
    qcDate: "2026-10-18",
    costPrice: 680,
    sellPercent: 25,
    finalAmount: 1500,
    status: "unsold",
    sale: null,
    ret: null,
    ageDays: 18,
    ...o,
  };
}

/** One bill whose per-row totals deliberately describe MORE than it lists. */
function purchase(unsoldSarees: UnifiedSaree[], sold: UnifiedSaree[] = []): PurchaseOutstanding {
  return {
    id: "EXT-MASFASHIONS-033-001",
    supplier: "MAS FASHIONS",
    location: "BANGALORE, KARNATAKA",
    date: "2026-10-18",
    invoiceNumber: "4899",
    gstNumber: "29AAXFM7287Q1ZP",
    billAmount: 142_581,
    creditedAmount: 19_380,
    paidAmount: 123_201,
    status: "Paid",
    sareeCount: 206,
    sarees: [...unsoldSarees, ...sold],
    unsoldSarees,
    returnedSarees: [],
    soldCount: sold.length,
    // Bill-wide figures — wider than what `unsoldSarees` lists, on purpose.
    unsoldCount: 140,
    returnedCount: 1,
    supplierReturnedCount: 28,
    unsoldValue: 210_000,
    unsoldCost: 95_200,
    refundValue: 0,
    dueAmount: 0,
  };
}

const FILTERS = {
  supplier: "MAS FASHIONS",
  purchase: ALL_LABEL.purchase,
  ageing: "0-30 days",
  search: "",
};

describe("buildExternalOutstandingReport", () => {
  it("counts the pieces it lists, not the whole bill", () => {
    const report = buildExternalOutstandingReport({
      purchases: [purchase([saree("MAS-4899-001-01"), saree("MAS-4899-001-02")])],
      filters: FILTERS,
      showCost: true,
    });

    expect(report.unsold).toHaveLength(2);
    expect(report.totals.unsold).toBe(2); // not the row's own 140
    expect(report.totals.unsoldCost).toBe(1360); // 2 × 680, not 95,200
    expect(report.totals.unsoldValue).toBe(3000); // 2 × 1,500, not 210,000
    expect(report.bySupplier[0]!.unsold).toBe(2);
  });

  it("splits sold pieces out and keeps their sale detail", () => {
    const sold = saree("MAS-4899-001-09", {
      status: "retail",
      sale: {
        saleRef: "SALE-77",
        channel: "retail",
        date: "12 Jun 2026",
        customer: "Lakshmi",
        amount: 1450,
      },
    });
    const report = buildExternalOutstandingReport({
      purchases: [purchase([saree("MAS-4899-001-01")], [sold])],
      filters: FILTERS,
      showCost: true,
    });

    expect(report.unsold.map((l) => l.sareeCode)).toEqual(["MAS-4899-001-01"]);
    expect(report.sold).toHaveLength(1);
    expect(report.sold[0]).toMatchObject({
      sareeCode: "MAS-4899-001-09",
      customer: "Lakshmi",
      saleAmount: 1450,
      status: "Sold · Retail",
    });
  });

  it("names the file and the filter line after what was actually exported", () => {
    const report = buildExternalOutstandingReport({
      purchases: [purchase([saree("MAS-4899-001-01")])],
      filters: FILTERS,
      showCost: true,
      now: new Date(2026, 10, 5),
    });
    expect(reportFileStem(report)).toBe("external-purchases-outstanding_MAS-FASHIONS_2026-11-05");
    expect(filterSummary(FILTERS)).toContain("Supplier: MAS FASHIONS");
    expect(filterSummary(FILTERS)).toContain("Ageing: 0-30 days");
    expect(filterSummary({ ...ALL_LABEL, search: "" } as typeof FILTERS)).toMatch(/No filters/);
  });
});

describe("buildExternalOutstandingWorkbook", () => {
  const report = buildExternalOutstandingReport({
    purchases: [
      purchase(
        [saree("MAS-4899-001-01"), saree("MAS-4899-001-02", { ageDays: 120 })],
        [
          saree("MAS-4899-001-09", {
            status: "retail",
            sale: {
              saleRef: "SALE-77",
              channel: "retail",
              date: "12 Jun 2026",
              customer: "Lakshmi",
              amount: 1450,
            },
          }),
        ]
      ),
    ],
    filters: FILTERS,
    showCost: true,
  });

  it("writes the four sheets the client works through", () => {
    expect(buildExternalOutstandingWorkbook(report).map((s) => s.name)).toEqual([
      "Summary",
      "Purchases",
      "Outstanding Sarees",
      "Sold Sarees",
    ]);
  });

  it("puts the saree codes in the stock-check sheet, behind a tick column", async () => {
    const blob = await buildWorkbookBlob(buildExternalOutstandingWorkbook(report));
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Outstanding Sarees"]!, {
      header: 1,
      blankrows: false,
    });

    // Rows 1–3 are the banner; row 4 is the column header.
    expect(rows[3]!.slice(0, 3)).toEqual(["Found ✓", "Saree Code", "Supplier"]);
    const codes = rows.slice(4).map((r) => r[1]);
    expect(codes).toEqual(["MAS-4899-001-01", "MAS-4899-001-02"]);
    // The tick column is left genuinely empty, to be filled in by hand.
    expect(rows[4]![0]).toBeUndefined();
  });

  it("carries the sold pieces onto their own sheet for the tally", async () => {
    const blob = await buildWorkbookBlob(buildExternalOutstandingWorkbook(report));
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Sold Sarees"]!, {
      header: 1,
      blankrows: false,
    });
    expect(rows[3]![0]).toBe("Saree Code");
    expect(rows[4]![0]).toBe("MAS-4899-001-09");
    expect(rows[4]).toContain("Lakshmi");
  });

  it("totals the Purchases sheet from the listed pieces", async () => {
    const blob = await buildWorkbookBlob(buildExternalOutstandingWorkbook(report));
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets.Purchases!, {
      header: 1,
      blankrows: false,
    });
    const totals = rows[rows.length - 1]!;
    expect(String(totals[0])).toBe("TOTAL — 1 purchases");
    // Outstanding column: 2 listed pieces, not the bill's own 140.
    expect(totals).toContain(2);
    // The label cell spans seven columns, so the totals row must not pad the
    // sheet out past the last real column.
    const header = rows[3]!;
    expect(totals.length).toBe(header.length);
    const lastCol = XLSX.utils.decode_range(wb.Sheets.Purchases!["!ref"]!).e.c + 1;
    expect(lastCol).toBe(header.length);
  });

  it("formats rupees in the Indian numbering system, not thousands", async () => {
    const parts = buildWorkbookParts(buildExternalOutstandingWorkbook(report));
    const styles = parts.find((p) => p.path === "xl/styles.xml")!.data;
    // Excel groups in thousands unless the format says otherwise, so the money
    // format is a three-section conditional one: crores, lakhs, the rest.
    // ₹38,97,716 — never ₹3,897,716.
    expect(styles).toContain("[&gt;=10000000]");
    expect(styles).toContain("[&gt;=100000]");
    expect(styles).toMatch(/formatCode="\[&gt;=10000000\][^"]*##\\,##\\,##0/);
  });

  it("puts cost and sale price immediately after the saree type", () => {
    const heads = sareeColumns(report, "outstanding").map((c) => c.head);
    const at = heads.indexOf("Saree Type");
    expect(heads[at + 1]).toBe("Cost");
    expect(heads[at + 2]).toBe("Sale Price");
    expect(sareeColumns(report, "sold").map((c) => c.head)).toContain("Sold For");
  });

  it("drops every cost column for a role that may not see cost", () => {
    const noCost = buildExternalOutstandingReport({
      purchases: [purchase([saree("MAS-4899-001-01")])],
      filters: FILTERS,
      showCost: false,
    });
    const headers = buildExternalOutstandingWorkbook(noCost)
      .flatMap((s) => s.rows[3] ?? [])
      .map((c) => (typeof c === "object" && c && "v" in c ? String(c.v) : String(c)));
    expect(headers).not.toContain("Cost");
    expect(headers).not.toContain("Unsold Cost");
  });
});
