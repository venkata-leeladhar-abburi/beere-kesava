/**
 * styledWorkbook — package-level tests.
 *
 * The thing that can go wrong here is not the data, it is the container: a
 * malformed zip or an out-of-order OOXML element makes Excel refuse the whole
 * file with "we found a problem with some content", which no unit test on the
 * cell model would catch. So these tests unzip the produced bytes and assert
 * on the actual parts — including that the styles SheetJS silently drops are
 * really in `xl/styles.xml`, which is the entire reason this module exists.
 */
import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { buildWorkbookBlob, buildWorkbookParts, columnLetter, type Sheet } from "./styledWorkbook";

function partsOf(sheets: Sheet[]): Record<string, string> {
  return Object.fromEntries(buildWorkbookParts(sheets).map((p) => [p.path, p.data]));
}

const SAMPLE: Sheet[] = [
  {
    name: "Purchases",
    widths: [24, 18, 12],
    freeze: { rows: 2 },
    autoFilterRow: 2,
    print: {
      orientation: "landscape",
      fitToWidth: true,
      repeatRows: [1, 2],
      footer: "&RPage &P of &N",
    },
    rows: [
      [{ v: "External Purchases", s: { bold: true, fill: "6E0F2D", color: "FFFFFF" }, span: 3 }],
      [
        { v: "Purchase ID", s: { bold: true, fill: "6E0F2D", color: "FFFFFF", border: true } },
        { v: "Supplier", s: { bold: true, fill: "6E0F2D", color: "FFFFFF", border: true } },
        { v: "Bill Due", s: { bold: true, fill: "6E0F2D", color: "FFFFFF", border: true } },
      ],
      [
        "EXT-MASFASHIONS-033-001",
        "MAS FASHIONS",
        { v: 58414, s: { numFmt: '"₹"#,##0', align: "right" } },
      ],
      ["EXT-AONE-031-001", "A ONE", { v: 0, s: { numFmt: '"₹"#,##0', align: "right" } }],
    ],
  },
  { name: "Sarees", rows: [["Code"], ["MAS-4899-001-01"], [{ v: new Date(2026, 9, 18) }]] },
];

describe("styledWorkbook", () => {
  it("writes a package a third-party reader can open", async () => {
    const blob = await buildWorkbookBlob(SAMPLE);
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    expect(wb.SheetNames).toEqual(["Purchases", "Sarees"]);

    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets.Purchases!, { header: 1 });
    expect(rows[1]).toEqual(["Purchase ID", "Supplier", "Bill Due"]);
    expect(rows[2]).toEqual(["EXT-MASFASHIONS-033-001", "MAS FASHIONS", 58414]);
  });

  it("keeps an entity code as text, never a number or a date", async () => {
    const blob = await buildWorkbookBlob([
      { name: "S", rows: [["007"], ["1E5"], ["MAS-4899-001-01"]] },
    ]);
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    const sheet = wb.Sheets.S!;
    expect(sheet.A1!.t).toBe("s");
    expect(sheet.A1!.v).toBe("007");
    expect(sheet.A2!.v).toBe("1E5");
    expect(sheet.A3!.v).toBe("MAS-4899-001-01");
  });

  it("writes real fills, fonts and number formats into styles.xml", async () => {
    const parts = partsOf(SAMPLE);
    const styles = parts["xl/styles.xml"];
    expect(styles).toBeTruthy();
    expect(styles).toContain('<fgColor rgb="FF6E0F2D"/>');
    expect(styles).toContain('<color rgb="FFFFFFFF"/>');
    expect(styles).toContain("<b/>");
    expect(styles).toContain('numFmtId="164"');
    // Excel's two reserved fills must stay at indices 0 and 1.
    expect(styles).toMatch(
      /<fills count="\d+"><fill><patternFill patternType="none"\/><\/fill><fill><patternFill patternType="gray125"\/>/
    );
  });

  it("writes the print setup a paper stock-check needs", async () => {
    const parts = partsOf(SAMPLE);
    const sheet = parts["xl/worksheets/sheet1.xml"]!;
    expect(sheet).toContain('<pageSetUpPr fitToPage="1"/>');
    expect(sheet).toContain('orientation="landscape"');
    expect(sheet).toContain('fitToWidth="1" fitToHeight="0"');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<autoFilter ref="A2:C4"/>');
    expect(sheet).toContain('<mergeCell ref="A1:C1"/>');
    // The repeating header row is a workbook-level defined name.
    expect(parts["xl/workbook.xml"]).toContain("'Purchases'!$1:$2");
  });

  it("escapes XML-hostile text instead of corrupting the package", async () => {
    const blob = await buildWorkbookBlob([
      { name: "Odd:Name/With*Chars?That[Are]Reserved", rows: [['A & B <"C"> \u0007']] },
    ]);
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array" });
    expect(wb.SheetNames[0]!.length).toBeLessThanOrEqual(31);
    expect(wb.Sheets[wb.SheetNames[0]!]!.A1!.v).toBe('A & B <"C"> ');
  });

  it("numbers columns the way Excel does", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(25)).toBe("Z");
    expect(columnLetter(26)).toBe("AA");
    expect(columnLetter(51)).toBe("AZ");
    expect(columnLetter(52)).toBe("BA");
  });
});
