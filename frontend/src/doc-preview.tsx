/**
 * DEV-ONLY document preview harness — NOT part of the app bundle.
 * ═══════════════════════════════════════════════════════════════════════════
 * Reached at /doc-preview.html on the dev server. It mounts the real
 * InvoiceDocument with representative data and no auth/router/providers, so
 * the Phase 7 document layer can be inspected — on screen and in the
 * browser's print preview — without going through OTP login.
 *
 * This exists because every "does the print output match the preview?"
 * question is unanswerable from tsc/build/lint alone.
 */
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import "./styles/index.css";
import { AuthContext } from "./contexts/AuthContext";
import {
  DocumentViewer,
  InvoiceDocument,
  PurchaseOrderDocument,
  QuotationDocument,
  DeliveryChallanDocument,
  ReceiptDocument,
  StatementOfAccountDocument,
  RetailBillDocument,
  type RetailBillLineItem,
  DEFAULT_LETTERHEAD_FIRM,
  type InvoiceLineItem,
  type PODocumentItem,
  type QuotationLineItem,
  type ChallanLineItem,
  type LedgerEntry,
} from "./shared/ui/document";
import { toPaise } from "./lib/gst";
import { SareeTagPreview, SareeTagSheet } from "./features/weavers";
import { ExternalOutstandingDocument } from "./features/payments/components/outstanding/ExternalOutstandingDocument";
import {
  ALL_LABEL,
  buildExternalOutstandingReport,
} from "./features/payments/components/outstanding/externalOutstandingReport";
import type { PurchaseOutstanding, UnifiedSaree } from "./features/customers";
import { GrnLabelSheet } from "./features/portals";

const items: InvoiceLineItem[] = [
  {
    id: "SAR-DVM-10241",
    description: "Kanchipuram Pure Silk · Peacock Zari Border",
    batchLabel: "BATCH-2026-04",
    ratePaise: toPaise(18500),
  },
  {
    id: "SAR-DVM-10242",
    description: "Kanchipuram Pure Silk · Peacock Zari Border",
    batchLabel: "BATCH-2026-04",
    ratePaise: toPaise(18500),
  },
  {
    id: "SAR-DVM-10243",
    description: "Dharmavaram Silk · Contrast Pallu, Gold Buta",
    batchLabel: "BATCH-2026-04",
    ratePaise: toPaise(22750),
  },
  {
    id: "SAR-DVM-10244",
    description: "Dharmavaram Silk · Contrast Pallu, Gold Buta",
    batchLabel: "BATCH-2026-05",
    ratePaise: toPaise(22750),
  },
  {
    id: "ZAR-9911",
    description: "Pure Zari Thread · 12% slab",
    hsn: "5605",
    qty: 4,
    ratePaise: toPaise(3250),
  },
];

// Hoisted so the screen path and the ?print path render byte-identical trees —
// the whole point of the harness is that those two must never diverge.
const invoice = (
  <InvoiceDocument
    invoiceNumber="INV-WS-2026-0184"
    invoiceDate="09 Aug 2026"
    dueDate="08 Sep 2026"
    firm={{
      ...DEFAULT_LETTERHEAD_FIRM,
      address: "12-4-88, Silk Market Road, Dharmavaram, Anantapur Dist., Andhra Pradesh 515671",
      gstin: "37AABCB1429P1ZQ",
      phone: "+91 98490 22145",
      placeOfSupplyCode: "37",
    }}
    bank={{
      bankName: "State Bank of India — Dharmavaram Branch",
      accountNo: "3021 4455 8890",
      ifsc: "SBIN0021455",
    }}
    customer={{
      name: "Sree Lakshmi Silk House",
      address: "Shop 14, Commercial Complex, Pantheon Road, Egmore, Chennai 600008",
      phone: "+91 90031 77420",
      gstin: "33AAGCS9021H1Z4",
      placeOfSupplyCode: "33",
      placeOfSupplyName: "Tamil Nadu (33)",
    }}
    items={items}
    applyGst
    bulkOrderRef="BO-2026-0092"
    dispatch={{
      lrNumber: "LR-88213",
      transportCompany: "Sri Balaji Roadways",
      vehicleNumber: "AP 02 TQ 4417",
      dispatchDate: "09 Aug 2026",
    }}
    statusLabel="PARTIALLY PAID"
    copyLabel="Original for Recipient"
  />
);

const poMaterials: PODocumentItem[] = [
  {
    materialType: "Warp",
    subtype: "Cotton, 40s count",
    quantity: 120,
    unit: "kg",
    pricePerUnit: 420,
  },
  {
    materialType: "Resham",
    subtype: "Mulberry silk, natural white",
    quantity: 60,
    unit: "kg",
    pricePerUnit: 3850,
  },
  {
    materialType: "Jari",
    subtype: "Real zari, gold tone",
    quantity: 25,
    unit: "reels",
    pricePerUnit: 1650,
  },
];

const purchaseOrder = (
  <PurchaseOrderDocument
    poNumber="PO-2026-0417"
    submittedDate="09 Aug 2026"
    deliveryDate="20 Aug 2026"
    firm={DEFAULT_LETTERHEAD_FIRM}
    supplier={{
      name: "Sri Venkateswara Silk Traders",
      city: "Kanchipuram, Tamil Nadu",
      contact: "+91 94430 12876",
    }}
    materials={poMaterials}
    totalValue={120 * 420 + 60 * 3850 + 25 * 1650}
    urgency="Urgent"
    notesVendor="Please pack Resham separately from Jari to avoid tarnishing."
    notesAdmin="Vendor confirmed 20 Aug delivery over phone — chase if not dispatched by 18th."
    raisedBy="Admin — K. Suresh"
    approvedBy="Superadmin"
    approvedDate="09 Aug 2026"
  />
);

const quotationItems: QuotationLineItem[] = [
  {
    id: "SAR-DVM-20011",
    description: "Kanchipuram Pure Silk · Peacock Border",
    batchLabel: "BATCH-2026-06",
    ratePaise: toPaise(19500),
  },
  { id: "SAR-DVM-20012", description: "Dharmavaram Silk · Gold Buta", ratePaise: toPaise(23500) },
];
const quotation = (
  <QuotationDocument
    quotationNumber="QT-2026-0071"
    quotationDate="09 Aug 2026"
    validUntil="23 Aug 2026"
    firm={DEFAULT_LETTERHEAD_FIRM}
    customer={{ name: "Anjali Textiles", city: "Bengaluru, Karnataka" }}
    items={quotationItems}
    estGstPct={5}
    leadTime="10-14 days from order confirmation"
    notes="Sample swatches available on request before order confirmation."
  />
);

const challanItems: ChallanLineItem[] = [
  {
    id: "SAR-DVM-30021",
    description: "Kanchipuram Pure Silk, sample for approval",
    hsn: "5007",
    transportValuePaise: toPaise(18500),
  },
  {
    id: "SAR-DVM-30022",
    description: "Dharmavaram Silk, sample for approval",
    hsn: "5007",
    transportValuePaise: toPaise(21000),
  },
];
const challan = (
  <DeliveryChallanDocument
    challanNumber="DC-2026-0142"
    challanDate="09 Aug 2026"
    firm={DEFAULT_LETTERHEAD_FIRM}
    party={{
      label: "Deliver To",
      name: "Sri Lakshmi Silk Emporium",
      address: "T. Nagar, Chennai 600017",
    }}
    items={challanItems}
    reason="Sample Approval"
    vehicleNumber="TN 09 CD 5521"
    lrNumber="LR-91120"
  />
);

const receipt = (
  <ReceiptDocument
    receiptNumber="PAY-2026-0567"
    receiptDate="09 Aug 2026"
    firmName="Beere Kesava & Brothers Silks"
    receivedFrom="Sree Lakshmi Silk House"
    amountPaise={toPaise(50000)}
    mode="Bank Transfer (NEFT)"
    reference="UTR2608091234"
    againstInvoices={["INV-WS-2026-0184"]}
    balanceOutstandingPaise={toPaise(51185)}
    receivedBy="Admin — K. Suresh"
  />
);

const ledgerEntries: LedgerEntry[] = [
  {
    date: "02 Aug 2026",
    particulars: "Invoice INV-WS-2026-0171",
    ref: "INV-0171",
    debitPaise: toPaise(42000),
  },
  {
    date: "05 Aug 2026",
    particulars: "Payment received — NEFT",
    ref: "UTR2608051122",
    creditPaise: toPaise(30000),
  },
  {
    date: "09 Aug 2026",
    particulars: "Invoice INV-WS-2026-0184",
    ref: "INV-0184",
    debitPaise: toPaise(101185),
  },
];
const statement = (
  <StatementOfAccountDocument
    statementNumber="SOA-2026-0033"
    generatedDate="09 Aug 2026"
    periodFrom="01 Apr 2026"
    periodTo="09 Aug 2026"
    firm={DEFAULT_LETTERHEAD_FIRM}
    party={{
      name: "Sree Lakshmi Silk House",
      address: "Egmore, Chennai 600008",
      gstin: "33AAGCS9021H1Z4",
    }}
    openingBalancePaise={toPaise(12000)}
    entries={ledgerEntries}
    ageing={[
      { label: "Current", amountPaise: toPaise(101185) },
      { label: "0-30 days", amountPaise: toPaise(12000) },
      { label: "31-60 days", amountPaise: 0 },
      { label: "61-90 days", amountPaise: 0 },
      { label: "90+ days", amountPaise: 0 },
    ]}
  />
);

// `?doc=tag` — the physical saree sticker at 3x, external-purchase variant.
// Same component the printer gets, so the paperwork block and the price size
// can be judged against a real 50x25mm tile instead of guessed at.
const sareeTag = (
  <div style={{ display: "flex", justifyContent: "center", padding: 32 }}>
    <SareeTagPreview
      tag={{
        sareeId: "JJSI-0912-001-01",
        isExternal: true,
        invoiceNumber: "0912",
        serial: "01",
        supplierShortName: "JJSI",
        costPrice: 12450,
        sellingPrice: 18500,
      }}
    />
  </div>
);

// `?doc=tag-weaver` — the own-factory / weaver variant of the same sticker,
// kept beside the external one so a change to either can be checked against
// the other rather than in isolation.
const weaverTag = (
  <div style={{ display: "flex", justifyContent: "center", padding: 32 }}>
    <SareeTagPreview
      tag={{
        sareeId: "RAVI-L2-001",
        batchId: "B-2026-04",
        designCode: "DSN-4412",
        sareeTypeCode: "KJV",
        sareeTypeName: "Kanjivaram",
        weaverName: "Ravi Kumar",
        loomNumber: 2,
        weight: 842,
        date: "2026-09-02",
        retailPrice: 21500,
      }}
    />
  </div>
);

// `?doc=tags` — both sticker variants side by side, for comparing the shared
// layout across them in one glance.
const bothTags = (
  <div
    style={{
      display: "flex",
      justifyContent: "center",
      alignItems: "flex-start",
      gap: 48,
      flexWrap: "wrap",
      padding: 32,
    }}
  >
    {weaverTag}
    {sareeTag}
  </div>
);

// `?doc=grn` — the GRN material-batch sticker, the other thing that comes off
// the roll printer. Two of them: a short item code that still prints as bars,
// and the ordinary case, where the vendor's whole business name is inside the
// code and it has to fall back to a QR to be scannable at all.
const grnLabels = (
  <div
    style={{
      display: "flex",
      justifyContent: "center",
      alignItems: "flex-start",
      gap: 48,
      flexWrap: "wrap",
      padding: 32,
    }}
  >
    {[
      {
        code: "GRN-Ravi-2-1",
        grnBatchId: "GRN-Ravi-002",
        materialType: "Silk Yarn",
        quantity: "12 kg",
        vendor: "Ravi Silks",
      },
      {
        code: "GRN-SreeLakshmiSilkHouse-001-003-12",
        grnBatchId: "GRN-SLSH-001",
        materialType: "Zari",
        quantity: "4 reels",
        vendor: "Sree Lakshmi",
      },
    ].map((label) => (
      <div
        key={label.code}
        style={{ ["--label-zoom" as string]: 3, zoom: 3, width: "fit-content" }}
      >
        <GrnLabelSheet labels={[label]} />
      </div>
    ))}
  </div>
);

// `?doc=bill` / `?doc=bill-admin` — a counter bill with a long basket, so
// the page break and the admin copy's Source column can both be checked.
const billLines: RetailBillLineItem[] = Array.from({ length: 14 }, (_, i) => {
  const rate = [1500, 16000, 8250, 22750][i % 4];
  const kind = (["weaver", "factory", "external"] as const)[i % 3];
  const pct = i % 3 === 0 ? 10 : 0;
  const flat = i % 3 === 1 ? 500 : 0;
  return {
    sareeId: kind === "external" ? `EXT-SLSH-00${i}-01` : `RAMOJI RAO-L1-B001-0${10 + i}`,
    type: ["KJ-001 · KANJIVARAM", "DH-004 · DHARMAVARAM PATTU", "UP-002 · UPPADA"][i % 3],
    originalPrice: rate,
    soldPrice: Math.round(rate - (rate * pct) / 100 - flat),
    discountNote: pct ? `${pct}%` : undefined,
    source:
      kind === "weaver"
        ? { kind, name: "Ramoji Rao", detail: "Loom 1" }
        : kind === "factory"
          ? { kind, name: "Factory Loom FL-03" }
          : { kind, name: "Sree Lakshmi Silk House", detail: "Invoice INV-2291" },
  };
});
// A 5% discount on the whole bill, on top of the per-saree discounts above.
const billSubtotal = billLines.reduce((s, l) => s + l.soldPrice, 0);
const billOff = Math.round(billSubtotal * 0.05);
const billFor = (copy: "customer" | "admin") => (
  <RetailBillDocument
    copy={copy}
    billRef="RETAIL-Chetan-001-001"
    billDate="01 Sept 2026"
    customerName="Chetan"
    customerAddress="Dharmavaram"
    customerPhone="7793960939"
    lines={billLines}
    total={billSubtotal - billOff}
    billDiscount={{ amount: billOff, note: "5%" }}
    paymentMethod="cash"
    saleRefs={billLines.map((_, i) => `RETAIL-Chetan-001-${String(i + 1).padStart(3, "0")}`)}
  />
);

// `?doc=tags-bulk` — every tag of the 213-saree external purchase
// EXT-SRISAKTHILAKSHMICOLLECTION-005-001, whose "Print All Barcodes" sheet
// used to come out with a code on only some tags. `&verify` then decodes each
// one at thermal-printer resolution and puts the result on
// window.__tagVerify, so the whole sheet can be checked, not eyeballed.
const bulkLines: [string, number][] = [
  ["SRIS-626-001", 14],
  ["SRIS-626-002", 38],
  ["SRIS-626-003", 17],
  ["SRIS-626-004", 20],
  ["SRIS-626-005", 23],
  ["SRIS-626-006", 6],
  ["SRIS-626-007", 56],
  ["SRIS-626-008", 18],
  ["SRIS-626-009", 6],
  ["SRIS-626-010", 11],
  ["SRIS-626-011", 4],
];
const bulkIds = bulkLines.flatMap(([line, qty]) =>
  Array.from({ length: qty }, (_, i) => `${line}-${String(i + 1).padStart(2, "0")}`)
);
const bulkTags = (
  <div style={{ display: "flex", flexWrap: "wrap", gap: 12, padding: 24 }}>
    {bulkIds.map((id) => (
      <div key={id} data-tag-id={id}>
        <SareeTagPreview
          zoom={1.5}
          tag={{
            sareeId: id,
            isExternal: true,
            invoiceNumber: "626",
            serial: id.split("-")[2],
            supplierShortName: "SRIS",
            costPrice: 560,
            sellingPrice: 900,
          }}
        />
      </div>
    ))}
  </div>
);

// `?doc=tags-sheet&print` — the same 213 tags through the real print sheet
// (one sticker per page), so a --print-to-pdf page count can be compared
// against the number of sarees.
const bulkSheet = (
  <SareeTagSheet
    rows={bulkIds.map((id) => ({
      sareeId: id,
      isExternal: true,
      invoiceNumber: "626",
      serial: id.split("-")[2],
      supplierShortName: "SRIS",
      costPrice: 560,
      sellingPrice: 900,
    }))}
  />
);

/**
 * Decodes every tag's QR the way a thermal print would present it: the SVG
 * rasterised at 203dpi across the 20mm it spans on a 50mm sticker,
 * hard-thresholded to black/white dots, then read with the same ZXing the
 * app's scanner uses.
 */
async function verifyBulkTags() {
  const {
    MultiFormatReader,
    BinaryBitmap,
    HybridBinarizer,
    RGBLuminanceSource,
    DecodeHintType,
    BarcodeFormat,
  } = await import("@zxing/library");
  const hints = new Map<number, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  const DOTS = Math.round((20 / 25.4) * 203);
  const results: { id: string; code: boolean; decoded: string | null }[] = [];

  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-tag-id]"))) {
    const id = el.dataset.tagId!;
    const svg = el.querySelector<SVGSVGElement>('svg[aria-label^="Scannable code for"]');
    if (!svg) {
      results.push({ id, code: false, decoded: null });
      continue;
    }

    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(DOTS));
    clone.setAttribute("height", String(DOTS));
    const src =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(new XMLSerializer().serializeToString(clone));
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = reject;
      img.src = src;
    });
    // A white margin around the code, as the sticker itself gives it.
    const canvas = document.createElement("canvas");
    canvas.width = DOTS + 40;
    canvas.height = DOTS + 40;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 20, 20, DOTS, DOTS);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const lum = new Uint8ClampedArray(canvas.width * canvas.height);
    for (let i = 0; i < lum.length; i++) lum[i] = data[i * 4] < 128 ? 0 : 255;
    let decoded: string | null = null;
    try {
      decoded = new MultiFormatReader()
        .decode(
          new BinaryBitmap(
            new HybridBinarizer(new RGBLuminanceSource(lum, canvas.width, canvas.height))
          ),
          hints
        )
        .getText();
    } catch {
      /* not decoded */
    }
    results.push({ id, code: true, decoded });
  }
  (window as unknown as { __tagVerify: unknown }).__tagVerify = {
    total: results.length,
    withCode: results.filter((r) => r.code).length,
    decodedCorrectly: results.filter((r) => r.decoded === r.id).length,
    failures: results.filter((r) => r.decoded !== r.id),
  };
}

// `?doc=outstanding` — the A4 LANDSCAPE stock-check sheet. The only landscape
// document in the app, so this entry is also how the `bk-landscape` named
// @page is checked: `?doc=outstanding&print` renders the real print path.
// Enough rows to force a page break, which is the thing that actually has to
// be looked at (repeating <thead>, no row sliced in half).
const outstandingSaree = (sareeId: string, o: Partial<UnifiedSaree> = {}): UnifiedSaree => ({
  sareeId,
  origin: "external",
  purchaseId: "EXT-MASFASHIONS-033-001",
  supplier: "MAS FASHIONS",
  invoiceNumber: "4899",
  batchId: null,
  designCode: "DSN-4412",
  sareeTypeCode: "SSS-07",
  sareeTypeName: "Soft Silk · Contrast Pallu",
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
});

const outstandingPurchases: PurchaseOutstanding[] = [
  {
    id: "EXT-MASFASHIONS-033-001",
    supplier: "MAS FASHIONS",
    location: "BANGALORE, KARNATAKA",
    date: "2026-10-18",
    invoiceNumber: "4899",
    gstNumber: "29AAXFM7287Q1ZP",
    billAmount: 142581,
    creditedAmount: 19380,
    paidAmount: 123201,
    status: "Paid",
    sareeCount: 40,
    sarees: [],
    unsoldSarees: [],
    returnedSarees: [],
    soldCount: 4,
    unsoldCount: 0,
    returnedCount: 1,
    supplierReturnedCount: 28,
    unsoldValue: 0,
    unsoldCost: 0,
    refundValue: 0,
    dueAmount: 0,
  },
  {
    id: "EXT-SRISAKTHILAKSHMICOLLECTION-005-004",
    supplier: "SRI SAKTHILAKSHMI COLLECTION",
    location: "ELAIMPALLI, TAMIL NADU",
    date: "2026-10-07",
    invoiceNumber: "696",
    gstNumber: "33AAEFS2201K1Z9",
    billAmount: 91600,
    creditedAmount: 0,
    paidAmount: 33186,
    status: "Partial",
    sareeCount: 24,
    sarees: [],
    unsoldSarees: [],
    returnedSarees: [],
    soldCount: 3,
    unsoldCount: 0,
    returnedCount: 0,
    supplierReturnedCount: 0,
    unsoldValue: 0,
    unsoldCost: 0,
    refundValue: 0,
    dueAmount: 58414,
  },
].map((p, pi) => {
  const unsold = Array.from({ length: pi === 0 ? 26 : 18 }, (_, i) =>
    outstandingSaree(
      `${p.id.split("-")[1]!.slice(0, 3)}-${p.invoiceNumber}-${String(i + 1).padStart(3, "0")}-01`,
      {
        purchaseId: p.id,
        supplier: p.supplier,
        invoiceNumber: p.invoiceNumber,
        ageDays: [12, 44, 77, 132][i % 4]!,
      }
    )
  );
  const sold = Array.from({ length: p.soldCount }, (_, i) =>
    outstandingSaree(
      `${p.id.split("-")[1]!.slice(0, 3)}-${p.invoiceNumber}-S${String(i + 1).padStart(2, "0")}`,
      {
        purchaseId: p.id,
        supplier: p.supplier,
        invoiceNumber: p.invoiceNumber,
        status: "retail",
        sale: {
          saleRef: `SALE-${1200 + i}`,
          channel: "retail",
          date: "12 Jun 2026",
          customer: ["Lakshmi Stores", "Anitha", "Sree Devi Silks", "Ramesh"][i % 4]!,
          amount: 1450,
        },
      }
    )
  );
  return { ...p, sarees: [...unsold, ...sold], unsoldSarees: unsold };
}) as PurchaseOutstanding[];

const outstanding = (
  <ExternalOutstandingDocument
    report={buildExternalOutstandingReport({
      purchases: outstandingPurchases,
      filters: { ...ALL_LABEL, search: "" },
      showCost: true,
      now: new Date(2026, 10, 5, 16, 12),
    })}
  />
);

const DOC = new URLSearchParams(location.search).get("doc");
const activeDoc =
  DOC === "outstanding"
    ? outstanding
    : DOC === "po"
      ? purchaseOrder
      : DOC === "qt"
        ? quotation
        : DOC === "dc"
          ? challan
          : DOC === "receipt"
            ? receipt
            : DOC === "soa"
              ? statement
              : DOC === "tag"
                ? sareeTag
                : DOC === "tag-weaver"
                  ? weaverTag
                  : DOC === "tags"
                    ? bothTags
                    : DOC === "grn"
                      ? grnLabels
                      : DOC === "tags-bulk"
                        ? bulkTags
                        : DOC === "tags-sheet"
                          ? bulkSheet
                          : DOC === "bill"
                            ? billFor("customer")
                            : DOC === "bill-admin"
                              ? billFor("admin")
                              : invoice;

// useDocument() → useDownloadsAllowed() → useAuth(), which throws outside a
// real <AuthProvider>. The harness has no login flow, so it supplies a
// minimal fake value directly via the exported context rather than pulling
// in AuthProvider's real localStorage/network wiring. Pass `?restricted` to
// preview the DOWNLOAD_RESTRICTED / blocked-download state.
const RESTRICTED = new URLSearchParams(location.search).has("restricted");
const fakeAuth = {
  isAuthenticated: true,
  role: "admin" as const,
  phone: "9999999999",
  token: "dev",
  user: {
    id: "dev",
    name: "Preview User",
    email: "",
    mobile: "",
    role: "admin",
    accessLevel: RESTRICTED ? "DOWNLOAD_RESTRICTED" : undefined,
  },
  login: () => {},
  selectRole: () => {},
  logout: () => {},
  adminViewingAs: null,
  clearAdminView: () => {},
  enterStaffView: () => {},
  availableRoles: [],
  switchPortal: async () => {},
};

function App() {
  return (
    <AuthContext.Provider value={fakeAuth}>
      <div style={{ height: "100dvh", display: "flex", flexDirection: "column" }}>
        <DocumentViewer>{activeDoc}</DocumentViewer>
        <Toaster position="bottom-right" />
      </div>
    </AuthContext.Provider>
  );
}

/**
 * `?print` reproduces exactly what useDocument() does before window.print():
 * portal the document tree into #document-print-root and flag the body. It
 * deliberately does NOT call window.print() — that lets headless Chrome
 * (`--print-to-pdf`) render the real print path, so page geometry, @page
 * margins and multi-page breaks can be checked against an actual PDF rather
 * than assumed. Without this, printing this page would just print the grey
 * screen preview, since the isolation rules key off the body attribute.
 */
const PRINT_MODE = new URLSearchParams(location.search).has("print");

if (PRINT_MODE) {
  const printRoot = document.getElementById("document-print-root")! as HTMLElement & {
    _root?: ReturnType<typeof createRoot>;
  };
  printRoot._root ??= createRoot(printRoot);
  printRoot._root.render(activeDoc);
  document.body.setAttribute("data-printing-document", "");
} else {
  // Reuse the root across HMR updates — calling createRoot twice on the same
  // container is a React error and spams the console during editing.
  const container = document.getElementById("root")! as HTMLElement & {
    _root?: ReturnType<typeof createRoot>;
  };
  container._root ??= createRoot(container);
  container._root.render(<App />);
}

if (DOC === "tags-bulk" && new URLSearchParams(location.search).has("verify")) {
  setTimeout(() => {
    void verifyBulkTags();
  }, 500);
}
