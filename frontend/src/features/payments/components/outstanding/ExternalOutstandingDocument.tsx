/**
 * ExternalOutstandingDocument — the printable stock-check sheet.
 * ═══════════════════════════════════════════════════════════════════════════
 * design-system/07-DOCUMENTS.md Parts C/D/J. Printed through
 * `useDocument().print()`, so it goes into the isolated `#document-print-root`
 * rather than printing the whole application (Part A.1).
 *
 * It is the one document in the app on A4 LANDSCAPE: the client checks stock
 * against saree codes, and the code table needs ten columns. On portrait's
 * 180mm the supplier and saree-type columns wrap onto three lines each and a
 * 200-piece list runs to twice the paper. Landscape is set via DocumentPage's
 * `size="a4-landscape"`, which binds to the `bk-landscape` named @page.
 *
 * Every table's header is a real `<thead>`, which print.css renders as
 * `table-header-group` — that is what reprints the column names at the top of
 * each sheet (Part J), without which a multi-page stock list is unusable.
 *
 * The content is the exact `ExternalOutstandingReport` the .xlsx is built
 * from, so paper and spreadsheet always say the same thing.
 */
import * as React from "react";
import { DocumentPage, Letterhead } from "@/shared/ui/document";
import type { PurchaseOutstanding } from "@/features/customers";
import {
  isNumeric,
  purchaseColumns,
  sareeColumns,
  type ReportColumn,
} from "./externalOutstandingColumns";
import {
  billState,
  filterSummary,
  formatStamp,
  listedUnsold,
  type ExternalOutstandingReport,
  type ReportSareeLine,
} from "./externalOutstandingReport";

// Rupee figures, printed plain — no lakh/crore shorthand, because this sheet
// is reconciled against supplier bills figure for figure.
const money = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const AGE_INK: Record<string, string> = {
  "0–30 days": "#1E6640",
  "31–60 days": "#9A5B00",
  "61–90 days": "#9A5B00",
  "Over 90 days": "#B02A1C",
};

function Tile({ label, value, ink }: { label: string; value: string; ink?: string }) {
  return (
    <div
      className="bk-doc__card"
      style={{ flex: "1 1 0", minWidth: 0, padding: "2.4mm 3mm", textAlign: "center" }}
    >
      <div className="bk-doc__eyebrow" style={{ fontSize: "6.5pt" }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: "var(--font-display)",
          fontSize: "12pt",
          fontWeight: 700,
          color: ink ?? "var(--doc-ink)",
          marginTop: "0.8mm",
          whiteSpace: "nowrap",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function SectionHeading({ children, note }: { children: string; note?: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: "4mm",
        marginTop: "6mm",
        marginBottom: "2mm",
        borderBottom: "0.4mm solid var(--doc-rule)",
        paddingBottom: "1.2mm",
        breakAfter: "avoid",
      }}
    >
      <h2
        style={{
          margin: 0,
          fontFamily: "var(--font-display)",
          fontSize: "var(--doc-heading)",
          fontWeight: 700,
          color: "var(--doc-burgundy)",
          letterSpacing: "0.01em",
        }}
      >
        {children}
      </h2>
      {note && (
        <span style={{ fontSize: "var(--doc-small)", color: "var(--doc-muted)" }}>{note}</span>
      )}
    </div>
  );
}

/** The empty ruled square the stock-checker ticks in pen. */
function TickBox() {
  return (
    <span
      style={{
        display: "inline-block",
        width: "3.6mm",
        height: "3.6mm",
        border: "0.35mm solid var(--doc-muted)",
        borderRadius: "0.6mm",
      }}
    />
  );
}

/** A column the printed sheet shows — `mm: 0` keeps it off paper. */
const onPaper = <T,>(cols: ReportColumn<T>[]) => cols.filter((c) => c.mm > 0);

// No font-size of their own: the table's own rule sets it, so a compact
// table shrinks its identifiers along with everything else.
const MONO: React.CSSProperties = { fontFamily: "var(--font-mono)" };
const CODE: React.CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: 700,
  color: "var(--doc-burgundy)",
};

/**
 * The printed form of a column list.
 *
 * The columns come from externalOutstandingColumns, the same list the .xlsx
 * and the CSV render, so a column added for one output appears in all three.
 * This component only decides how a cell LOOKS on paper.
 */
function ReportTable<T>({
  cols,
  rows,
  rowKey,
  ink,
  foot,
  empty,
}: {
  cols: ReportColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Per-column emphasis, by column key. */
  ink?: (key: string, row: T) => React.CSSProperties | undefined;
  foot?: React.ReactNode;
  empty: string;
}) {
  if (rows.length === 0) {
    return (
      <p style={{ fontSize: "var(--doc-body)", color: "var(--doc-muted)", margin: "2mm 0" }}>
        {empty}
      </p>
    );
  }
  const shown = onPaper(cols);
  // Fixed layout, with each column's mm expressed as a share of the whole:
  // auto layout ignores a width hint it finds inconvenient and hands the slack
  // to whichever column has the longest word, which is how the saree type and
  // the dates ended up wrapping onto two lines on a thirteen-column sheet.
  const totalMm = shown.reduce((n, c) => n + c.mm, 0);
  const share = (c: ReportColumn<T>) => `${((c.mm / totalMm) * 100).toFixed(3)}%`;
  return (
    <table className="bk-doc__table bk-doc__table--compact" style={{ tableLayout: "fixed" }}>
      <thead>
        <tr>
          {shown.map((c) => (
            <th
              key={c.key}
              {...(isNumeric(c) ? { "data-num": true } : {})}
              style={{ width: share(c) }}
            >
              {c.kind === "tick" ? "✓" : c.head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)}>
            {shown.map((c) => (
              <td
                key={c.key}
                {...(isNumeric(c) ? { "data-num": true } : {})}
                {...(c.kind === "code" ? { "data-code": true } : {})}
                style={{
                  ...(c.kind === "code" ? MONO : null),
                  ...(c.kind === "tick" ? { textAlign: "center" as const } : null),
                  ...ink?.(c.key, row),
                }}
              >
                {c.kind === "tick" ? (
                  <TickBox />
                ) : c.kind === "money" ? (
                  money(Number(c.value(row)))
                ) : (
                  String(c.value(row))
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {foot}
    </table>
  );
}

/** Emphasis on a bill row, matching the workbook's own tones. */
function purchaseInk(key: string, p: PurchaseOutstanding): React.CSSProperties | undefined {
  const state = billState(p);
  const stateInk = state === "paid" ? "#1E6640" : state === "partial" ? "#9A5B00" : "#B02A1C";
  switch (key) {
    case "id":
      return { ...MONO, color: "var(--doc-burgundy)", fontWeight: 700 };
    case "supplier":
      return { fontWeight: 600 };
    case "state":
      return { color: stateInk, fontWeight: 700 };
    case "due":
      return { color: p.dueAmount > 0 ? stateInk : "#1E6640", fontWeight: 700 };
    case "sold":
      return { color: "#1E6640" };
    case "unsold":
      return listedUnsold(p) ? { color: "#B02A1C", fontWeight: 700 } : undefined;
    case "custReturns":
      return p.returnedCount > 0 ? { color: "#9A5B00" } : undefined;
    default:
      return undefined;
  }
}

function sareeInk(key: string, l: ReportSareeLine): React.CSSProperties | undefined {
  if (key === "code") return CODE;
  if (key === "ageBand")
    return { color: AGE_INK[l.ageBand] ?? "var(--doc-ink-soft)", fontWeight: 600 };
  if (key === "channel") return { color: "#1E6640" };
  return undefined;
}

export interface ExternalOutstandingDocumentProps {
  report: ExternalOutstandingReport;
  /** Omit the sold list when only the stock-check half is wanted. */
  includeSold?: boolean;
}

export function ExternalOutstandingDocument({
  report,
  includeSold = true,
}: ExternalOutstandingDocumentProps) {
  const { totals } = report;
  const purchases = purchaseColumns(report);
  const printedPurchases = onPaper(purchases);
  // The totals label runs across every printed column before the first figure
  // that has a total, so the row opens with a sentence, not a line of blanks.
  const firstTotal = printedPurchases.findIndex((c) => c.total);
  const purchaseLabelSpan = firstTotal === -1 ? printedPurchases.length : firstTotal;

  return (
    <DocumentPage
      size="a4-landscape"
      band={<Letterhead title="External Purchases — Outstanding Stock Check" />}
    >
      {/* What this sheet covers — printed, so a sheet found on a desk a week
          later still says which suppliers and which ageing band it is. */}
      <div
        className="bk-doc__card bk-doc__card--accent"
        style={{ marginTop: "4mm", display: "flex", justifyContent: "space-between", gap: "6mm" }}
      >
        <div style={{ minWidth: 0 }}>
          <div className="bk-doc__eyebrow">Filters</div>
          <div style={{ fontSize: "var(--doc-body)", marginTop: "0.8mm" }}>
            {filterSummary(report.filters)}
          </div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div className="bk-doc__eyebrow">Generated</div>
          <div style={{ fontSize: "var(--doc-body)", marginTop: "0.8mm" }}>
            {formatStamp(report.generatedAt)}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: "2.5mm", marginTop: "3.5mm" }}>
        <Tile label="Purchased" value={String(totals.bought)} />
        <Tile label="Sold" value={String(totals.sold)} ink="#1E6640" />
        <Tile label="Outstanding" value={String(totals.unsold)} ink="#B02A1C" />
        <Tile label="Cust. Returns" value={String(totals.customerReturns)} ink="#9A5B00" />
        <Tile label="Sent Back" value={String(totals.supplierReturns)} />
        <Tile
          label="Bill Due"
          value={money(totals.due)}
          ink={totals.due > 0 ? "#B02A1C" : "#1E6640"}
        />
        <Tile label="Unsold Stock Value" value={money(totals.unsoldValue)} />
      </div>

      {report.unconfirmedPaid.count > 0 && (
        <div
          className="bk-doc__card"
          style={{
            marginTop: "3mm",
            background: "#FDF1E0",
            borderColor: "#E8C99A",
            fontSize: "var(--doc-small)",
            color: "#7A4A00",
          }}
        >
          {report.unconfirmedPaid.count}{" "}
          {report.unconfirmedPaid.count === 1 ? "bill is" : "bills are"} marked paid with no
          supplier payment recorded ({money(report.unconfirmedPaid.amount)}). Bill Due treats{" "}
          {report.unconfirmedPaid.count === 1 ? "it" : "them"} as paid.
        </div>
      )}

      <SectionHeading note={`${report.purchases.length} bills`}>Purchases</SectionHeading>
      <ReportTable<PurchaseOutstanding>
        cols={purchases}
        rows={report.purchases}
        rowKey={(p) => p.id}
        ink={purchaseInk}
        empty="No purchases for the current filters."
        foot={
          <tfoot>
            <tr>
              <td colSpan={purchaseLabelSpan} style={{ fontWeight: 700 }}>
                Total — {totals.purchases} purchases
              </td>
              {printedPurchases.slice(purchaseLabelSpan).map((c) => (
                <td
                  key={c.key}
                  {...(isNumeric(c) ? { "data-num": true } : {})}
                  style={{ fontWeight: 700 }}
                >
                  {c.total ? (c.kind === "money" ? money(c.total(totals)) : c.total(totals)) : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        }
      />

      <SectionHeading note={`${report.unsold.length} sarees · tick each one found`}>
        Outstanding Sarees
      </SectionHeading>
      <ReportTable<ReportSareeLine>
        cols={sareeColumns(report, "outstanding")}
        rows={report.unsold}
        rowKey={(l) => l.sareeCode}
        ink={sareeInk}
        empty="Nothing outstanding for the current filters."
      />

      {includeSold && (
        <>
          <SectionHeading note={`${report.sold.length} sarees`}>Sold Sarees</SectionHeading>
          <ReportTable<ReportSareeLine>
            cols={sareeColumns(report, "sold")}
            rows={report.sold}
            rowKey={(l) => l.sareeCode}
            ink={sareeInk}
            empty="Nothing sold for the current filters."
          />
        </>
      )}

      <div
        className="bk-doc__signature"
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: "10mm",
          marginTop: "10mm",
          paddingTop: "4mm",
        }}
      >
        {["Checked by", "Verified by", "Date"].map((l) => (
          <div key={l} style={{ flex: 1 }}>
            <div
              style={{ borderTop: "0.35mm solid var(--doc-muted)", paddingTop: "1.5mm" }}
              aria-hidden
            />
            <span style={{ fontSize: "var(--doc-small)", color: "var(--doc-muted)" }}>{l}</span>
          </div>
        ))}
      </div>
    </DocumentPage>
  );
}
