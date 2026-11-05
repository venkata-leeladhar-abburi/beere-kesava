import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UnifiedSaree } from "@/features/customers";
import * as XLSX from "xlsx";
import { ExternalOutstanding } from "./ExternalOutstanding";

vi.mock("@/contexts/AuthContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/contexts/AuthContext")>();
  return { ...actual, useAuth: () => ({ user: { id: "u1", accessLevel: "FULL" } }) };
});

const { PURCHASES } = vi.hoisted(() => ({
  PURCHASES: [] as import("@/features/customers").PurchaseSummary[],
}));

vi.mock("@/features/customers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/customers")>();
  const base = actual.SEED_PURCHASE_SUMMARIES[0];
  PURCHASES.push(
    ...[
      { ...base, id: "EXT-A", supplier: "Alpha Silks", billAmount: 10_000, paidAmount: 4_000 },
      { ...base, id: "EXT-B", supplier: "Alpha Silks", billAmount: 5_000, paidAmount: 5_000 },
      { ...base, id: "EXT-C", supplier: "Beta Weaves", billAmount: 2_000, paidAmount: 0 },
    ].map((p) => ({ ...p, creditedAmount: 0, paidWithoutRecord: false }))
  );
  return { ...actual, useSales: () => ({ purchases: PURCHASES }) };
});

function ext(sareeId: string, purchaseId: string, o: Partial<UnifiedSaree> = {}): UnifiedSaree {
  return {
    sareeId,
    origin: "external",
    purchaseId,
    batchId: null,
    designCode: "",
    sareeTypeCode: "",
    sareeTypeName: "Silk",
    weight: "",
    qcDate: "",
    costPrice: 400,
    sellPercent: 25,
    finalAmount: 500,
    status: "unsold",
    sale: null,
    ret: null,
    ageDays: 10,
    ...o,
  };
}

const restocked = { returnRef: "R1", date: "x", reason: "x", refundAmount: 0, restocked: true };
const held = { ...restocked, returnRef: "R2", restocked: false };
const SAREES: UnifiedSaree[] = [
  ext("A1", "EXT-A", { status: "retail" }),
  ext("A2", "EXT-A", { status: "wholesale" }),
  ext("A3", "EXT-A"),
  ext("A4", "EXT-A", { status: "returned", ret: restocked }),
  ext("A5", "EXT-A", { status: "returned", ret: held }),
  ext("B1", "EXT-B", { status: "retail" }),
  ext("B2", "EXT-B", { status: "returned", returnedToSupplier: true }),
  ext("C1", "EXT-C"),
];

function rollupTable() {
  return screen.getByRole("table", { name: /supplier roll-up/i });
}

describe("ExternalOutstanding — supplier roll-up", () => {
  let csv: Promise<string> | null;

  beforeEach(() => {
    csv = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      csv = blob.text();
      return "blob:test";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  it("shows a Sold column between Purchased and Outstanding", () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    const headers = within(rollupTable())
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim());
    const at = headers.indexOf("Sold");
    expect(headers[at - 1]).toBe("Purchased");
    expect(headers[at + 1]).toBe("Outstanding");
  });

  it("counts each supplier's sold sarees, leaving out customer returns", () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    const table = rollupTable();
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim());
    const cells = (supplier: string) =>
      within(within(table).getByText(supplier).closest("tr")!)
        .getAllByRole("cell")
        .map((c) => c.textContent?.trim());
    const col = (name: string) => headers.indexOf(name);

    const alpha = cells("Alpha Silks");
    expect(alpha[col("Purchased")]).toBe("7");
    expect(alpha[col("Sold")]).toBe("3");
    expect(alpha[col("Outstanding")]).toBe("2");
    const beta = cells("Beta Weaves");
    expect(beta[col("Sold")]).toBe("0");
  });

  it("exports the roll-up, Sold included, as CSV", async () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    const buttons = screen.getAllByRole("button", { name: /export csv/i });
    await userEvent.click(buttons[buttons.length - 1]);

    const lines = (await csv!).split("\n");
    expect(lines[0]).toBe(
      '"Supplier","Purchases","Sarees Bought","Sold","Unsold","Customer Returns","Returned to Supplier","Unsold Sale Value","Bill Due"'
    );
    expect(lines[1]).toBe('"Alpha Silks","2","7","3","2","2","1","1000","6000"');
    expect(lines[2]).toBe('"Beta Weaves","1","1","0","1","0","0","500","2000"');
  });
});

describe("ExternalOutstanding — download & print toolbar", () => {
  let blob: Blob | null;

  beforeEach(() => {
    blob = null;
    URL.createObjectURL = vi.fn((b: Blob) => {
      blob = b;
      return "blob:test";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(window, "print").mockImplementation(() => {});
  });

  it("offers Download Excel, CSV and Print on the report band", () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    expect(screen.getByRole("button", { name: /download excel/i })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^csv$/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /print/i })).toBeInTheDocument();
  });

  it("downloads a four-sheet workbook carrying the outstanding saree codes", async () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    await userEvent.click(screen.getByRole("button", { name: /download excel/i }));
    await vi.waitFor(() => expect(blob).not.toBeNull());

    const wb = XLSX.read(new Uint8Array(await blob!.arrayBuffer()), { type: "array" });
    expect(wb.SheetNames).toEqual(["Summary", "Purchases", "Outstanding Sarees", "Sold Sarees"]);

    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Outstanding Sarees"]!, {
      header: 1,
      blankrows: false,
    });
    // Row 4 is the column header; the codes follow.
    expect(rows[3]!.slice(0, 2)).toEqual(["Found ✓", "Saree Code"]);
    expect(rows.slice(4).map((r) => r[1])).toEqual(["A3", "A4", "C1"]);
  });

  it("gives the CSV the same four sections, and the same columns, as the workbook", async () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    await userEvent.click(screen.getAllByRole("button", { name: /^csv$/i })[0]!);
    const lines = (await blob!.text()).split("\n");
    const at = (heading: string) => lines.findIndex((l) => l.startsWith(`"${heading}"`));

    for (const heading of ["FILTERS APPLIED", "STOCK", "MONEY", "BY SUPPLIER", "PURCHASES"]) {
      expect(at(heading), heading).toBeGreaterThan(-1);
    }

    // One row per saree code, not every code crushed into one cell.
    const start = at("OUTSTANDING SAREES");
    const header = lines[start + 1]!.split(",").map((c) => c.replace(/"/g, ""));
    expect(header.slice(0, 2)).toEqual(["Found ✓", "Saree Code"]);
    // Cost and price sit beside the saree type, as they do on screen.
    expect(header[header.indexOf("Saree Type") + 1]).toBe("Cost");
    expect(header[header.indexOf("Saree Type") + 2]).toBe("Sale Price");
    expect(lines.slice(start + 2, start + 5).map((l) => l.split(",")[1])).toEqual([
      '"A3"',
      '"A4"',
      '"C1"',
    ]);
    expect(at("SOLD SAREES")).toBeGreaterThan(start);
  });

  it("writes the CSV and the workbook from one column list", async () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    await userEvent.click(screen.getAllByRole("button", { name: /^csv$/i })[0]!);
    const csv = (await blob!.text()).split("\n");
    const start = csv.findIndex((l) => l.startsWith('"OUTSTANDING SAREES"'));
    const csvHeader = csv[start + 1]!.split(",").map((c) => c.replace(/"/g, ""));

    blob = null;
    await userEvent.click(screen.getByRole("button", { name: /download excel/i }));
    await vi.waitFor(() => expect(blob).not.toBeNull());
    const wb = XLSX.read(new Uint8Array(await blob!.arrayBuffer()), { type: "array" });
    const sheetHeader = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Outstanding Sarees"]!, {
      header: 1,
      blankrows: false,
    })[3]!;

    // The tick column is empty in the sheet's own body but named in both headers.
    expect(sheetHeader).toEqual(csvHeader);
  });

  it("prints through the isolated document root, not the whole app", async () => {
    render(<ExternalOutstanding sarees={SAREES} search="" ageFilter="all" />);
    // useDocument() needs the portal target index.html declares.
    const root = document.createElement("div");
    root.id = "document-print-root";
    document.body.appendChild(root);

    await userEvent.click(screen.getByRole("button", { name: /print/i }));
    await vi.waitFor(() => expect(root.textContent).toContain("Outstanding Sarees"));
    expect(root.textContent).toContain("A3");
  });
});
