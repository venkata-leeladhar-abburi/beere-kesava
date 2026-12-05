import * as ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  buildOutstandingStockReport,
  OUTSTANDING_STOCK_REPORT_NAME,
} from "./outstanding-stock-report";
import { buildOutstandingStockWorkbook } from "./outstanding-stock-workbook";
import { buildScheduledWorkbook } from "./report-scheduler.service";

// Hoisted above the imports by ts-jest: keeps the scheduler's delivery deps out.
jest.mock("../whatsapp/whatsapp.service", () => ({ WhatsAppService: class {} }));
jest.mock("../common/storage/storage.service", () => ({ StorageService: class {} }));

const NOW = new Date("2026-12-05T03:30:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const line = (code: string, quantity: number) => ({
  code,
  quantity,
  returnedQuantity: 0,
  returnedPieceNos: [],
  price: 1000,
  sellPercent: 50,
  sareeType: "Kanchi Silk",
  color: "Red",
});

function sampleReport() {
  return buildOutstandingStockReport({
    now: NOW,
    purchases: [
      {
        id: "P1",
        supplierName: "Slow Silks",
        location: "Bangalore",
        date: daysAgo(100),
        invoiceNumber: "S-1",
        lines: [line("SLOW-S1-001", 3)],
      },
      {
        id: "P2",
        supplierName: "Fast Sarees",
        location: "Dharmavaram",
        date: daysAgo(10),
        invoiceNumber: "F-1",
        lines: [line("FAST-F1-001", 3)],
      },
      {
        id: "P3",
        supplierName: "Sold Out Co",
        location: "Kanchi",
        date: daysAgo(10),
        invoiceNumber: "O-1",
        lines: [line("OUT-O1-001", 1)],
      },
    ],
    woven: [],
    sales: [
      { sareeId: "FAST-F1-001-01", date: daysAgo(1), channel: "RETAIL", amount: 1500 },
      { sareeId: "FAST-F1-001-02", date: daysAgo(1), channel: "RETAIL", amount: 1500 },
      { sareeId: "OUT-O1-001-01", date: daysAgo(1), channel: "RETAIL", amount: 1500 },
    ],
    returns: [],
    wholesalePieces: [],
  });
}

async function load(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb;
}

/** Every non-empty cell's text in sheet order, one string per row. */
function rowsText(sheet: ExcelJS.Worksheet): string[] {
  const out: string[] = [];
  sheet.eachRow((row) => {
    const values: string[] = [];
    row.eachCell((cell) => {
      // A merged range reads back its value in every cell; keep the master's.
      if (cell.isMerged && cell.master !== cell) return;
      const v = cell.value;
      if (v === null || v === undefined || v === "") return;
      values.push(v instanceof Date ? v.toISOString().slice(0, 10) : cell.text);
    });
    out.push(values.join(" | "));
  });
  return out;
}

describe("buildOutstandingStockWorkbook", () => {
  it("writes Summary, Suppliers and Weavers sheets, print-ready on A4 landscape", async () => {
    const wb = await load(await buildOutstandingStockWorkbook(sampleReport()));
    expect(wb.worksheets.map((s) => [s.name, s.state])).toEqual([
      ["Summary", "visible"],
      ["Suppliers", "visible"],
      ["Weavers", "visible"],
      ["Lookup", "hidden"],
    ]);
    for (const sheet of wb.worksheets.slice(0, 3)) {
      expect(sheet.pageSetup).toMatchObject({
        paperSize: 9,
        orientation: "landscape",
        fitToWidth: 1,
        fitToHeight: 0,
      });
    }
  });

  it("lists suppliers best-selling first on the summary, sold-out ones included", async () => {
    const wb = await load(await buildOutstandingStockWorkbook(sampleReport()));
    const ranks = rowsText(wb.getWorksheet("Summary")!).filter((r) => /^\d+ \| /.test(r));
    expect(ranks.map((r) => r.split(" | ").slice(0, 2).join(" "))).toEqual([
      "1 Fast Sarees",
      "2 Sold Out Co",
      "3 Slow Silks",
    ]);
    expect(ranks[1]).toContain("Sold out");
  });

  it("gives each supplier with stock its own block and page, in rank order, oldest pieces first", async () => {
    const wb = await load(await buildOutstandingStockWorkbook(sampleReport()));
    const sheet = wb.getWorksheet("Suppliers")!;
    const text = rowsText(sheet);
    const blocks = text.filter((r) => r.startsWith("#"));
    expect(blocks).toEqual([
      "#1   Fast Sarees   ·   Dharmavaram | ▲ Index",
      "#3   Slow Silks   ·   Bangalore | ▲ Index",
    ]);

    const codes = text.filter((r) => /^\d+ \| [A-Z]+-/.test(r)).map((r) => r.split(" | ")[1]);
    expect(codes).toEqual(["FAST-F1-001-03", "SLOW-S1-001-01", "SLOW-S1-001-02", "SLOW-S1-001-03"]);
  });

  it("starts each supplier on a new printed page", async () => {
    // ExcelJS does not read page breaks back, so check the sheet XML itself.
    const zip = await JSZip.loadAsync(await buildOutstandingStockWorkbook(sampleReport()));
    const suppliersXml = await zip.file("xl/worksheets/sheet2.xml")!.async("string");
    // One after the index, one between the two blocks, none after the last.
    expect(suppliersXml.match(/<brk /g)).toHaveLength(2);
  });

  it("leaves out the Colour column when no purchase line has a colour", async () => {
    const report = sampleReport();
    const headers = async () => {
      const wb = await load(await buildOutstandingStockWorkbook(report));
      return rowsText(wb.getWorksheet("Suppliers")!).find((r) => r.startsWith("S.No"));
    };
    expect(await headers()).toContain("Colour");
    for (const s of report.suppliers) for (const p of s.pieces) p.detail = "—";
    expect(await headers()).not.toContain("Colour");
  });

  it("says plainly when there is no weaver stock", async () => {
    const wb = await load(await buildOutstandingStockWorkbook(sampleReport()));
    expect(rowsText(wb.getWorksheet("Weavers")!).join("\n")).toContain(
      "No weaver sarees are in stock",
    );
  });

  it("is the layout the scheduler delivers for this report", async () => {
    const wb = await load(
      await buildScheduledWorkbook(OUTSTANDING_STOCK_REPORT_NAME, sampleReport()),
    );
    expect(wb.worksheets.map((s) => s.name)).toEqual(["Summary", "Suppliers", "Weavers", "Lookup"]);
  });

  it("sizes the summary's town column to the longest town", async () => {
    const report = sampleReport();
    report.suppliers[0].detail = "RAMIREDDIPATTI, TAMIL NADU, INDIA";
    const wb = await load(await buildOutstandingStockWorkbook(report));
    expect(wb.getWorksheet("Summary")!.getColumn(3).width).toBeGreaterThanOrEqual(
      "RAMIREDDIPATTI, TAMIL NADU, INDIA".length,
    );
  });

  describe("finding a supplier on the Suppliers sheet", () => {
    async function suppliers() {
      const wb = await load(await buildOutstandingStockWorkbook(sampleReport()));
      const sheet = wb.getWorksheet("Suppliers")!;
      const lookup = wb.getWorksheet("Lookup")!;
      const titleRow = (name: string) => {
        let found = 0;
        sheet.eachRow((row, n) => {
          if (row.getCell(1).text.startsWith("#") && row.getCell(1).text.includes(name)) found = n;
        });
        return found;
      };
      return { sheet, lookup, titleRow };
    }

    it("keeps the navigator frozen at the top", async () => {
      const { sheet } = await suppliers();
      expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 5 });
    });

    it("offers every supplier with stock in a dropdown, and jumps to its block", async () => {
      const { sheet, lookup, titleRow } = await suppliers();
      const pick = sheet.getCell("C3");
      expect(pick.value).toBe("#1 Fast Sarees");
      expect(pick.dataValidation).toMatchObject({ type: "list", formulae: ["Lookup!$A$1:$A$2"] });
      expect([lookup.getCell("A1").value, lookup.getCell("B1").value]).toEqual([
        "#1 Fast Sarees",
        titleRow("Fast Sarees"),
      ]);
      expect([lookup.getCell("A2").value, lookup.getCell("B2").value]).toEqual([
        "#3 Slow Silks",
        titleRow("Slow Silks"),
      ]);
      const go = sheet.getCell("F3").value as ExcelJS.CellFormulaValue;
      expect(go.formula).toContain('HYPERLINK("#Suppliers!A"&VLOOKUP(C3,Lookup!$A:$B,2,FALSE)');
    });

    it("searches saree codes and supplier names, pointing at the right row", async () => {
      const { sheet, lookup, titleRow } = await suppliers();
      const search = sheet.getCell("F4").value as ExcelJS.CellFormulaValue;
      expect(search.formula).toContain('MATCH("*"&C4&"*",Lookup!$C:$C,0)');

      const rows: [string, number][] = [];
      lookup
        .getColumn("C")
        .eachCell((cell, n) => rows.push([cell.text, Number(lookup.getCell(`D${n}`).value)]));
      // The supplier's own title comes before its pieces, so a name search lands on the block.
      expect(rows[0]).toEqual(["Fast Sarees Dharmavaram", titleRow("Fast Sarees")]);
      const piece = rows.find(([text]) => text.startsWith("SLOW-S1-001-02"))!;
      expect(sheet.getCell(`B${piece[1]}`).text).toBe("SLOW-S1-001-02");
    });

    it("links each index name to its block, and each block back to the index", async () => {
      const { sheet, titleRow } = await suppliers();
      const links: { text: string; formula: string }[] = [];
      sheet.eachRow((row) =>
        row.eachCell((cell) => {
          if (cell.isMerged && cell.master !== cell) return;
          const v = cell.value as ExcelJS.CellFormulaValue;
          if (v && typeof v === "object" && "formula" in v && v.formula.startsWith("HYPERLINK(")) {
            links.push({ text: cell.text, formula: v.formula });
          }
        }),
      );
      const indexLinks = links.filter((l) => !l.text.startsWith("▲"));
      expect(indexLinks).toEqual([
        {
          text: "Fast Sarees",
          formula: `HYPERLINK("#Suppliers!A${titleRow("Fast Sarees")}","Fast Sarees")`,
        },
        {
          text: "Slow Silks",
          formula: `HYPERLINK("#Suppliers!A${titleRow("Slow Silks")}","Slow Silks")`,
        },
      ]);
      expect(links.filter((l) => l.text === "▲ Index")).toHaveLength(2);
    });
  });
});
