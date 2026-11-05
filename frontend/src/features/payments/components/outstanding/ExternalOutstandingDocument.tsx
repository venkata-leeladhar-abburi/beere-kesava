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
import { DocumentPage, Letterhead } from "@/shared/ui/document";
import {
  BILL_STATE_LABEL,
  billState,
  filterSummary,
  formatStamp,
  listedUnsold,
  type ExternalOutstandingReport,
  type ReportSareeLine,
} from "./externalOutstandingReport";
import { boughtCount } from "@/features/customers";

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

function OutstandingTable({ lines, showCost }: { lines: ReportSareeLine[]; showCost: boolean }) {
  if (lines.length === 0) {
    return (
      <p style={{ fontSize: "var(--doc-body)", color: "var(--doc-muted)", margin: "2mm 0" }}>
        Nothing outstanding for the current filters.
      </p>
    );
  }
  return (
    <table className="bk-doc__table">
      <thead>
        <tr>
          <th style={{ width: "8mm", textAlign: "center" }}>✓</th>
          <th style={{ width: "40mm" }}>Saree Code</th>
          <th style={{ width: "32mm" }}>Supplier</th>
          <th style={{ width: "44mm" }}>Purchase ID</th>
          <th style={{ width: "16mm" }}>Invoice</th>
          <th style={{ width: "38mm" }}>Saree Type</th>
          <th style={{ width: "20mm" }}>QC Date</th>
          <th data-num style={{ width: "12mm" }}>
            Days
          </th>
          <th style={{ width: "20mm" }}>Ageing</th>
          {showCost && (
            <th data-num style={{ width: "18mm" }}>
              Cost
            </th>
          )}
          <th data-num style={{ width: "19mm" }}>
            Sale Price
          </th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.sareeCode}>
            <td style={{ textAlign: "center" }}>
              <TickBox />
            </td>
            <td
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 700,
                color: "var(--doc-burgundy)",
              }}
            >
              {l.sareeCode}
            </td>
            <td>{l.supplier}</td>
            <td style={{ fontFamily: "var(--font-mono)", fontSize: "var(--doc-code)" }}>
              {l.purchaseId}
            </td>
            <td>{l.invoiceNumber}</td>
            <td>{l.sareeType}</td>
            <td>{l.qcDate}</td>
            <td data-num>{l.ageDays}</td>
            <td style={{ color: AGE_INK[l.ageBand] ?? "var(--doc-ink-soft)", fontWeight: 600 }}>
              {l.ageBand}
            </td>
            {showCost && <td data-num>{money(l.costPrice)}</td>}
            <td data-num>{money(l.sellPrice)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SoldTable({ lines }: { lines: ReportSareeLine[] }) {
  if (lines.length === 0) {
    return (
      <p style={{ fontSize: "var(--doc-body)", color: "var(--doc-muted)", margin: "2mm 0" }}>
        Nothing sold for the current filters.
      </p>
    );
  }
  return (
    <table className="bk-doc__table">
      <thead>
        <tr>
          <th style={{ width: "40mm" }}>Saree Code</th>
          <th style={{ width: "34mm" }}>Supplier</th>
          <th style={{ width: "48mm" }}>Purchase ID</th>
          <th style={{ width: "42mm" }}>Saree Type</th>
          <th style={{ width: "22mm" }}>Sold On</th>
          <th style={{ width: "24mm" }}>Sale Ref</th>
          <th style={{ width: "34mm" }}>Customer</th>
          <th data-num style={{ width: "23mm" }}>
            Sold For
          </th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.sareeCode}>
            <td
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 700,
                color: "var(--doc-burgundy)",
              }}
            >
              {l.sareeCode}
            </td>
            <td>{l.supplier}</td>
            <td style={{ fontFamily: "var(--font-mono)", fontSize: "var(--doc-code)" }}>
              {l.purchaseId}
            </td>
            <td>{l.sareeType}</td>
            <td>{l.saleDate || "—"}</td>
            <td>{l.saleRef || "—"}</td>
            <td>{l.customer || "—"}</td>
            <td data-num>{money(l.saleAmount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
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
  const { totals, showCost } = report;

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
      <table className="bk-doc__table">
        <thead>
          <tr>
            <th style={{ width: "50mm" }}>Purchase ID</th>
            <th style={{ width: "32mm" }}>Supplier</th>
            <th style={{ width: "20mm" }}>Invoice</th>
            <th style={{ width: "20mm" }}>Date</th>
            <th style={{ width: "18mm" }}>Payment</th>
            <th data-num style={{ width: "25mm" }}>
              Bill Amount
            </th>
            <th data-num style={{ width: "23mm" }}>
              Paid
            </th>
            <th data-num style={{ width: "23mm" }}>
              Bill Due
            </th>
            <th data-num style={{ width: "16mm" }}>
              Bought
            </th>
            <th data-num style={{ width: "13mm" }}>
              Sold
            </th>
            <th data-num style={{ width: "17mm" }}>
              Unsold
            </th>
          </tr>
        </thead>
        <tbody>
          {report.purchases.map((p) => {
            const state = billState(p);
            const ink = state === "paid" ? "#1E6640" : state === "partial" ? "#9A5B00" : "#B02A1C";
            return (
              <tr key={p.id}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: "var(--doc-code)" }}>
                  {p.id}
                </td>
                <td style={{ fontWeight: 600 }}>{p.supplier}</td>
                <td>{p.invoiceNumber}</td>
                <td>{p.date}</td>
                <td style={{ color: ink, fontWeight: 700 }}>{BILL_STATE_LABEL[state]}</td>
                <td data-num>{money(p.billAmount)}</td>
                <td data-num>{money(p.paidAmount)}</td>
                <td data-num style={{ color: ink, fontWeight: 700 }}>
                  {money(p.dueAmount)}
                </td>
                <td data-num>{boughtCount(p)}</td>
                <td data-num style={{ color: "#1E6640" }}>
                  {p.soldCount}
                </td>
                <td
                  data-num
                  style={{ color: listedUnsold(p) ? "#B02A1C" : undefined, fontWeight: 700 }}
                >
                  {listedUnsold(p)}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5} style={{ fontWeight: 700 }}>
              Total — {totals.purchases} purchases
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {money(totals.billAmount)}
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {money(totals.paid)}
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {money(totals.due)}
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {totals.bought}
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {totals.sold}
            </td>
            <td data-num style={{ fontWeight: 700 }}>
              {totals.unsold}
            </td>
          </tr>
        </tfoot>
      </table>

      <SectionHeading note={`${report.unsold.length} sarees · tick each one found`}>
        Outstanding Sarees
      </SectionHeading>
      <OutstandingTable lines={report.unsold} showCost={showCost} />

      {includeSold && (
        <>
          <SectionHeading note={`${report.sold.length} sarees`}>Sold Sarees</SectionHeading>
          <SoldTable lines={report.sold} />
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
