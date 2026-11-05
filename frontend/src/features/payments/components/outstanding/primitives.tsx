import React from "react";
import { Download, FileSpreadsheet, Package, Printer, type LucideIcon } from "lucide-react";
import { T, F } from "../../theme";
import { ageBucket } from "@/features/customers";
import { useDownloadsAllowed } from "../../../../shared/ui/DownloadAccess";
import { Button } from "../../../../shared/ui/primitives";
import { rupees, formatMoney } from "@/lib/domain/money";

export const inr = (n: number) => formatMoney(rupees(n));

export const AGE_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
export type AgeKey = (typeof AGE_BUCKETS)[number] | "all";

export const getAgeColor = (bucket: string) => {
  switch (bucket) {
    case "0-30":
      return T.green;
    case "31-60":
      return T.antiqueGold;
    case "61-90":
      return T.orange;
    case "90+":
      return T.crimson;
    default:
      return T.green;
  }
};

export const AGE_COLOR: Record<string, string> = new Proxy({} as Record<string, string>, {
  get: (_, prop: string) => getAgeColor(prop),
});

// ── Small building blocks ────────────────────────────────────────────────────
export function StatChip({
  label,
  value,
  tone = "plain",
}: {
  label: string;
  value: string;
  tone?: "plain" | "gold" | "green" | "red";
}) {
  const c =
    tone === "gold"
      ? T.antiqueGold
      : tone === "green"
        ? "#6DCE9A"
        : tone === "red"
          ? "#F0857D"
          : "#FFFDF9";
  const bg =
    tone === "gold"
      ? "rgba(200,155,71,0.18)"
      : tone === "green"
        ? "rgba(30,102,64,0.20)"
        : tone === "red"
          ? "rgba(224,82,82,0.18)"
          : "rgba(255,253,249,0.10)";
  const bd =
    tone === "gold"
      ? "rgba(200,155,71,0.38)"
      : tone === "green"
        ? "rgba(30,102,64,0.35)"
        : tone === "red"
          ? "rgba(224,82,82,0.35)"
          : "rgba(255,253,249,0.15)";
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        background: bg,
        border: `1px solid ${bd}`,
        borderRadius: 99,
        padding: "9px 18px",
      }}
    >
      <span style={{ fontFamily: F.display, fontSize: 20, fontWeight: 700, color: c }}>
        {value}
      </span>
      <span
        style={{
          fontFamily: F.ui,
          fontSize: 12,
          color: tone === "plain" ? "rgba(255,253,249,0.68)" : c,
        }}
      >
        {label}
      </span>
    </div>
  );
}

export function Pill({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <span
      style={{
        fontFamily: F.ui,
        fontWeight: 600,
        fontSize: 12,
        color,
        background: bg,
        borderRadius: 999,
        padding: "3px 10px",
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

/** Shows only how many days the saree has been sitting in our inventory. */
export function AgePill({ days }: { days: number }) {
  const c = getAgeColor(ageBucket(days));
  return <Pill label={`${days} ${days === 1 ? "day" : "days"}`} color={c} bg={`${c}1A`} />;
}

export function Card({ children, pad = 22 }: { children: React.ReactNode; pad?: number }) {
  return (
    <div
      style={{
        background: "#FFFFFF",
        borderRadius: 18,
        border: `1px solid ${T.borderDef}`,
        boxShadow: "0 4px 20px rgba(74,6,27,0.06)",
        padding: pad,
      }}
    >
      {children}
    </div>
  );
}

export function SectionTitle({
  title,
  sub,
  right,
}: {
  title: string;
  sub?: string;
  right?: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "space-between",
        gap: 16,
        marginBottom: 16,
      }}
    >
      <div>
        <h3
          style={{
            fontFamily: F.display,
            fontSize: 20,
            fontWeight: 700,
            color: T.luxuryBrown,
            margin: 0,
          }}
        >
          {title}
        </h3>
        {sub && (
          <p style={{ fontFamily: F.ui, fontSize: 13, color: T.taupe, margin: "5px 0 0" }}>{sub}</p>
        )}
      </div>
      {right}
    </div>
  );
}

// Section banner card — dark maroon gradient header (icon + title + subtitle
// + actions) atop a white padded body, matching the pattern used across the
// rest of the app.
export function SectionCard({
  icon: Icon,
  title,
  subtitle,
  actions,
  children,
  id,
}: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <div
      id={id}
      style={{
        background: "#FFFFFF",
        borderRadius: 20,
        border: `1px solid ${T.borderDef}`,
        boxShadow: "0 6px 32px rgba(74,6,27,0.08)",
        overflow: "hidden",
      }}
    >
      <div
        className="p-4 sm:p-7"
        style={{ background: `linear-gradient(100deg, ${T.deepWine} 0%, ${T.royalBurgundy} 100%)` }}
      >
        <div className="flex items-start gap-3.5 sm:gap-4 w-full">
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: "rgba(255,255,255,0.12)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              marginTop: 2,
            }}
          >
            <Icon size={24} color="#FFFDF9" />
          </div>
          <div className="flex flex-col items-start gap-3 flex-1 min-w-0">
            <div>
              <div
                style={{
                  fontFamily: F.display,
                  fontWeight: 700,
                  fontSize: 20,
                  color: "#FFFDF9",
                  letterSpacing: "-0.2px",
                  lineHeight: 1.2,
                }}
              >
                {title}
              </div>
              {subtitle && (
                <div
                  style={{
                    fontFamily: F.ui,
                    fontSize: 14,
                    color: "rgba(255,253,249,0.70)",
                    marginTop: 4,
                    lineHeight: 1.5,
                  }}
                >
                  {subtitle}
                </div>
              )}
            </div>
            {actions && (
              <div className="flex items-center gap-1.5 sm:gap-2.5 w-full sm:w-auto flex-nowrap min-w-0 pt-0.5">
                {actions}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="p-2.5 sm:p-5 md:p-6 pb-2.5 sm:pb-4">{children}</div>
    </div>
  );
}

const td: React.CSSProperties = {
  fontFamily: F.ui,
  fontSize: 13,
  color: T.luxuryBrown,
  padding: "11px 12px",
  borderBottom: `1px solid rgba(110,15,45,0.06)`,
  verticalAlign: "middle",
};
export const tdMono: React.CSSProperties = {
  ...td,
  fontFamily: F.ui,
  fontSize: 12,
  fontWeight: 600,
  color: T.royalBurgundy,
};

export function Empty({ msg }: { msg: string }) {
  return (
    <div
      style={{
        padding: "48px 24px",
        textAlign: "center",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Package size={44} color={T.taupe} style={{ opacity: 0.45, marginBottom: 12 }} />
      <div
        className="max-w-[360px]"
        style={{ fontFamily: F.display, fontSize: 16, color: T.taupe, margin: "0 auto" }}
      >
        {msg}
      </div>
    </div>
  );
}

// ── CSV export ───────────────────────────────────────────────────────────────
export function exportCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
    .join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Shared skin for an action button sitting on the dark SectionCard band. */
const BAND_BTN =
  "bg-[rgba(255,255,255,0.14)] hover:bg-[rgba(255,255,255,0.25)] text-[#FFFDF9] " +
  "border border-[rgba(255,255,255,0.25)] rounded-xl font-bold shadow-sm transition-all";

/** The same button, filled — for the one action that is the obvious default. */
const BAND_BTN_SOLID =
  "bg-[#FFFDF9] hover:bg-[#FFFFFF] text-[#6E0F2D] border border-[#FFFDF9] " +
  "rounded-xl font-bold shadow-md transition-all";

export function ExportBtn({ onClick }: { onClick: () => void }) {
  // Single choke point for every CSV export on this page.
  if (!useDownloadsAllowed()) return null;
  return (
    <Button variant="ghost" size="sm" iconLeft={Download} onClick={onClick} className={BAND_BTN}>
      Export CSV
    </Button>
  );
}

/**
 * Download / Print toolbar for a report section.
 *
 * Excel is the filled button because it is what the client actually asks for;
 * CSV stays available for anything that needs to be re-imported, and Print is
 * separate because it is not a download and is NOT gated — a role that may
 * not take files out of the system may still print a stock-check sheet, which
 * is how useDocument() already treats the distinction.
 */
export function ReportActions({
  onDownloadExcel,
  onExportCsv,
  onPrint,
  busy = false,
}: {
  onDownloadExcel: () => void;
  onExportCsv: () => void;
  onPrint: () => void;
  busy?: boolean;
}) {
  const downloadsAllowed = useDownloadsAllowed();
  return (
    <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap">
      {downloadsAllowed && (
        <>
          <Button
            variant="ghost"
            size="sm"
            iconLeft={FileSpreadsheet}
            onClick={onDownloadExcel}
            disabled={busy}
            className={BAND_BTN_SOLID}
          >
            {busy ? "Preparing…" : "Download Excel"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconLeft={Download}
            onClick={onExportCsv}
            className={BAND_BTN}
          >
            CSV
          </Button>
        </>
      )}
      <Button variant="ghost" size="sm" iconLeft={Printer} onClick={onPrint} className={BAND_BTN}>
        Print
      </Button>
    </div>
  );
}
