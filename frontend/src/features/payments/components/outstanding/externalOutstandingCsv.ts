/**
 * externalOutstandingCsv — the same report, as plain text.
 * ═══════════════════════════════════════════════════════════════════════════
 * The CSV used to be its own thing: one flat table of bill-level figures with
 * every outstanding code crushed into a single pipe-joined cell, so the client
 * downloading the CSV and the client downloading the .xlsx were looking at two
 * different reports.
 *
 * It now carries EXACTLY what the workbook carries — the same four sections,
 * the same columns from externalOutstandingColumns, the same filtered rows —
 * in the one form a CSV can take: sections stacked in a single sheet, blank
 * line between them, values raw.
 *
 * Money is written as a bare number, never "₹38,97,716". A CSV exists to be
 * re-imported and summed; a formatted figure arrives as text and breaks every
 * total downstream. The .xlsx is where the formatting lives.
 */
import { purchaseColumns, sareeColumns } from "./externalOutstandingColumns";
import {
  filterSummary,
  formatStamp,
  reportFileStem,
  type ExternalOutstandingReport,
} from "./externalOutstandingReport";

type CsvValue = string | number;

export function buildExternalOutstandingCsv(report: ExternalOutstandingReport): CsvValue[][] {
  const { totals, filters } = report;
  const rows: CsvValue[][] = [];
  const blank = () => rows.push([]);

  rows.push(["Beere Kesava & Brothers — External Purchases Outstanding"]);
  rows.push([filterSummary(filters)]);
  rows.push([
    `Generated ${formatStamp(report.generatedAt)}`,
    `${totals.purchases} purchases`,
    `${totals.unsold} sarees outstanding`,
  ]);
  blank();

  rows.push(["FILTERS APPLIED"]);
  rows.push(["Supplier", filters.supplier]);
  rows.push(["Purchase", filters.purchase]);
  rows.push(["Ageing", filters.ageing]);
  rows.push(["Search", filters.search || "—"]);
  blank();

  rows.push(["STOCK"]);
  rows.push(["Purchases in this report", totals.purchases]);
  rows.push(["Sarees purchased", totals.bought]);
  rows.push(["Sold", totals.sold]);
  rows.push(["Outstanding (still in stock)", totals.unsold]);
  rows.push(["Returned by customers", totals.customerReturns]);
  rows.push(["Sent back to supplier", totals.supplierReturns]);
  blank();

  rows.push(["MONEY"]);
  rows.push(["Bill amount", totals.billAmount]);
  rows.push(["Paid to suppliers", totals.paid]);
  rows.push(["Bill amount still due", totals.due]);
  if (report.showCost) rows.push(["Unsold stock at cost", totals.unsoldCost]);
  rows.push(["Unsold stock at sale value", totals.unsoldValue]);
  if (report.unconfirmedPaid.count > 0) {
    rows.push([
      "NOTE",
      `${report.unconfirmedPaid.count} ${report.unconfirmedPaid.count === 1 ? "bill is" : "bills are"} marked paid with no supplier payment recorded (${report.unconfirmedPaid.amount}). "Bill amount still due" treats them as paid.`,
    ]);
  }
  blank();

  rows.push(["BY SUPPLIER"]);
  rows.push(["Supplier", "Bills", "Purchased", "Sold", "Outstanding", "Bill Due"]);
  for (const s of report.bySupplier) {
    rows.push([s.supplier, s.purchases, s.bought, s.sold, s.unsold, s.due]);
  }
  blank();

  const purchases = purchaseColumns(report);
  rows.push(["PURCHASES"]);
  rows.push(purchases.map((c) => c.head));
  for (const p of report.purchases) rows.push(purchases.map((c) => c.value(p)));
  rows.push(
    purchases.map((c, i) =>
      c.total ? c.total(totals) : i === 0 ? `TOTAL — ${totals.purchases} purchases` : ""
    )
  );
  blank();

  for (const [heading, mode, lines] of [
    ["OUTSTANDING SAREES", "outstanding", report.unsold],
    ["SOLD SAREES", "sold", report.sold],
  ] as const) {
    const cols = sareeColumns(report, mode);
    rows.push([heading, `${lines.length} sarees`]);
    rows.push(cols.map((c) => c.head));
    if (lines.length === 0) {
      rows.push([
        mode === "outstanding"
          ? "Nothing outstanding for the current filters."
          : "Nothing sold for the current filters.",
      ]);
    }
    for (const l of lines) rows.push(cols.map((c) => c.value(l)));
    if (heading === "OUTSTANDING SAREES") blank();
  }

  return rows;
}

export const externalOutstandingCsvName = (report: ExternalOutstandingReport) =>
  `${reportFileStem(report)}.csv`;
