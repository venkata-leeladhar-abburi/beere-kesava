import React from "react";
import { motion } from "motion/react";
import { Check, Printer, MessageSquare, Plus } from "lucide-react";
import { toast } from "sonner";
import { C, F, Card, Btn, HeroHeader } from "./theme";
import type { SaleLine } from "./sale-cart";
import { legsSummary, type PaymentLeg } from "../../../../lib/domain/salePayment";
import { isApiError } from "../../../../shared/api/client";
import { whatsappApi } from "../../../../shared/api/whatsapp";
import { salesApi } from "../../../../shared/api/sales";
import { toRetailBillDocumentData } from "../../../../lib/domain/retailBill";
import {
  DEFAULT_LETTERHEAD_FIRM,
  RetailBillDocument,
  exportDocumentPdfBlob,
  type RetailBillGst,
} from "../../../../shared/ui/document";

interface NewSaleSuccessViewProps {
  lines: SaleLine[];
  custName: string;
  /** As captured on step 1 — "—" or empty when the walk-in gave no number. */
  phone: string;
  /** How the bill is paid — one leg, or one per method on a split. */
  payments: PaymentLeg[];
  total: number;
  /** Discount on the whole bill (after per-saree discounts), when one was given. */
  billDiscount?: { amount: number; note?: string };
  /** GST on the whole bill, when charged — `total` already includes it. */
  gst?: RetailBillGst;
  /** One SaleRecord ref per saree, in the order the backend recorded them. */
  saleRefs: string[];
  /** The bill's own id, shared by every sale on it — looked up directly. */
  billId?: string;
  fmtPrice: (n: number) => string;
  onShowBill: () => void;
  onResetSale: () => void;
  /** Called once the first send has finished, whether or not it went out. */
  onSendSettled?: () => void;
}

/**
 * A phone is optional on a retail sale — a cash walk-in who won't leave a
 * number is a legitimate customer — and the customer list stores a literal
 * "—" for anyone without one. The bill still goes to the admin team; only
 * the customer's copy has nobody to go to.
 */
function hasSendablePhone(phone: string): boolean {
  return /\d/.test(phone.trim());
}

/** How the WhatsApp copies are drawn — see exportDocumentPdfBlob's options. */
const WHATSAPP_PDF = { scale: 2, jpegQuality: 0.85 };

export function NewSaleSuccessView({
  lines,
  custName,
  phone,
  payments,
  total,
  billDiscount,
  gst,
  saleRefs,
  billId,
  fmtPrice,
  onShowBill,
  onResetSale,
  onSendSettled,
}: NewSaleSuccessViewProps) {
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const settledOnce = React.useRef(false);

  const hasPhone = hasSendablePhone(phone);
  const canSend = saleRefs.length > 0;
  const billRef = saleRefs[0] ?? "";
  const soldAt = React.useMemo(() => new Date(), []);

  const handleSend = async () => {
    if (sending || !canSend) return;
    setSending(true);
    const toastId = toast.loading(`Preparing bill ${billRef}…`);
    try {
      // The bill is drawn from what the server recorded, not from the basket
      // on this screen. A basket that held a piece the database didn't once
      // put that piece on a customer's bill and charged for it (bill
      // RETAIL-H-144-001, ₹74,046 printed against ₹66,338 of sales). Reading
      // the sales back means the copy that goes out is the copy the shop has.
      // By the bill's id when the till has it: a saleRef costs the server two
      // extra lookups to find the bill it belongs to. Priority, because the
      // stock lists reloading after a sale would otherwise hold every request
      // slot while the counter waits on this.
      const bill = await salesApi.findBill(billId ?? billRef, { priority: true });
      const recorded = toRetailBillDocumentData(bill);

      // The same document the Print button shows, rasterised to a PDF for
      // the customer — plus an admin copy that also names each saree's
      // source (weaver, factory loom or supplier), which the customer's
      // copy must never carry.
      const billFor = (copy: "customer" | "admin") => (
        <RetailBillDocument copy={copy} firm={DEFAULT_LETTERHEAD_FIRM} {...recorded} />
      );
      // Both copies are read on a phone, so they are drawn at WHATSAPP_PDF
      // rather than download quality: under half the pixels to rasterise and
      // a fraction of the bytes to upload over the shop's connection.
      const pdf = await exportDocumentPdfBlob(billFor("customer"), {
        fileName: billRef,
        title: `Retail Bill ${billRef}`,
        ...WHATSAPP_PDF,
      });
      const adminPdf = await exportDocumentPdfBlob(billFor("admin"), {
        fileName: `${billRef}-admin`,
        title: `Retail Bill ${billRef} (Admin)`,
        ...WHATSAPP_PDF,
      });

      // The total is declared with the upload: the server cannot read inside
      // the PDF, so it checks what this bill says against the sales on it and
      // refuses to send a copy that disagrees.
      const result = await whatsappApi.sendSaleBill(
        // The refs the bill actually has, not the till's list of what it
        // thought it wrote — one of those once carried the same ref twice.
        bill.lines.map((l) => l.saleRef),
        pdf,
        billRef,
        adminPdf,
        recorded.total
      );

      // The backend answers 200 with a FAILED row when AiSensy refused or
      // timed out on the customer's copy. Reporting that as "sent" left the
      // customer without a bill and nobody aware of it; leave the button up
      // as the retry instead.
      if (result.customer?.status === "FAILED") {
        toast.error(
          `Couldn't send the bill to ${custName || "the customer"} on WhatsApp — tap the button to try again.`,
          { id: toastId }
        );
        return;
      }
      setSent(true);

      // The customer copy is skipped server-side when no number is on the
      // customer record — the admin feed still went out, and saying "sent"
      // flatly would be wrong.
      if (result.customer) {
        toast.success(`Bill sent to ${custName || "the customer"} on WhatsApp`, { id: toastId });
      } else {
        toast.success("Bill sent to the admin team — the customer has no number on file", {
          id: toastId,
        });
      }
    } catch (err: unknown) {
      const message = isApiError(err) ? err.message : "Couldn't send the bill on WhatsApp.";
      toast.error(message, { id: toastId });
    } finally {
      setSending(false);
      if (!settledOnce.current) {
        settledOnce.current = true;
        onSendSettled?.();
      }
    }
  };

  // The bill goes out as soon as the sale is confirmed, without waiting for
  // the button: left to a click, a busy counter skipped it and neither the
  // customer nor the owners heard about the sale. The button stays as the
  // retry when this send fails. The ref keeps a remount (StrictMode) from
  // sending the same bill twice.
  const autoSent = React.useRef(false);
  React.useEffect(() => {
    if (autoSent.current || !canSend) return;
    autoSent.current = true;
    void handleSend();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per bill
  }, [canSend]);

  return (
    <div style={{ paddingBottom: 32 }}>
      <HeroHeader eyebrow="SINCE 1999 · NEW SALE" title="New Retail" sub="Sale" />
      <div style={{ padding: "36px 20px 0", textAlign: "center" as const }}>
        <motion.div
          initial={{ scale: 0.5, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 200 }}
        >
          <div
            style={{
              width: 80,
              height: 80,
              borderRadius: "50%",
              background: "rgba(30,102,64,0.10)",
              border: `2px solid ${C.green}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              margin: "0 auto 18px",
            }}
          >
            <Check size={38} color={C.green} />
          </div>
        </motion.div>
        <div
          style={{ fontFamily: F.d, fontWeight: 700, fontSize: 30, color: C.text, marginBottom: 6 }}
        >
          Sale Confirmed!
        </div>
        <div style={{ fontFamily: F.u, fontSize: 14, color: C.muted, marginBottom: 24 }}>
          Bill has been generated successfully.
        </div>
      </div>
      <Card style={{ margin: "0 20px 16px", overflow: "hidden" }}>
        <div style={{ height: 4, background: C.burg }} />
        <div style={{ padding: 20 }}>
          <div
            style={{
              fontFamily: F.d,
              fontWeight: 600,
              fontSize: 14,
              color: C.burg,
              textAlign: "center" as const,
              marginBottom: 14,
            }}
          >
            Beere Kesava & Brothers Silks · Est. 1999
          </div>
          <div style={{ borderTop: `1px solid ${C.bdr}`, paddingTop: 12 }}>
            {/* Line items first — a multi-saree bill has to show what was
                actually sold, not just one id. */}
            {lines.map((l) => (
              <div
                key={l.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  marginBottom: 10,
                }}
              >
                <span style={{ fontFamily: F.m, fontSize: 12, color: C.burg, minWidth: 0 }}>
                  {l.id}
                  <span style={{ fontFamily: F.u, color: C.muted }}> · {l.name}</span>
                </span>
                <span style={{ fontFamily: F.u, fontSize: 13, color: C.text, flexShrink: 0 }}>
                  {fmtPrice(l.soldPrice)}
                </span>
              </div>
            ))}
            {[
              ["Bill No", billRef || "—", true],
              ["Customer", custName || "—", false],
              [
                "Date & Time",
                soldAt.toLocaleString("en-IN", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
                true,
              ],
              ["Payment", legsSummary(payments), true],
            ].map(([k, v, mono]) => (
              <div
                key={k as string}
                style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}
              >
                <span style={{ fontFamily: F.u, fontSize: 12, color: C.muted }}>{k as string}</span>
                <span style={{ fontFamily: mono ? F.m : F.u, fontSize: 13, color: C.text }}>
                  {v as string}
                </span>
              </div>
            ))}
            {billDiscount && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
                <span style={{ fontFamily: F.u, fontSize: 12, color: C.muted }}>
                  Bill discount{billDiscount.note ? ` (${billDiscount.note})` : ""}
                </span>
                <span style={{ fontFamily: F.u, fontSize: 13, color: C.gold }}>
                  − {fmtPrice(billDiscount.amount)}
                </span>
              </div>
            )}
            {gst && (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
                  <span style={{ fontFamily: F.u, fontSize: 12, color: C.muted }}>
                    Taxable value
                  </span>
                  <span style={{ fontFamily: F.u, fontSize: 13, color: C.text }}>
                    {fmtPrice(total - gst.amount)}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
                  <span style={{ fontFamily: F.u, fontSize: 12, color: C.muted }}>
                    GST @ {gst.rate}% (CGST + SGST)
                  </span>
                  <span style={{ fontFamily: F.u, fontSize: 13, color: C.text }}>
                    + {fmtPrice(gst.amount)}
                  </span>
                </div>
                {gst.customerGstin && (
                  <div
                    style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}
                  >
                    <span style={{ fontFamily: F.u, fontSize: 12, color: C.muted }}>
                      Customer GSTIN
                    </span>
                    <span style={{ fontFamily: F.m, fontSize: 13, color: C.text }}>
                      {gst.customerGstin}
                    </span>
                  </div>
                )}
              </>
            )}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                borderTop: `1px solid ${C.bdr}`,
                paddingTop: 10,
                marginTop: 4,
              }}
            >
              <span style={{ fontFamily: F.u, fontWeight: 600, fontSize: 14, color: C.text }}>
                Total ({lines.length} saree{lines.length !== 1 ? "s" : ""})
              </span>
              <span style={{ fontFamily: F.d, fontWeight: 700, fontSize: 24, color: C.gold }}>
                {fmtPrice(total)}
              </span>
            </div>
          </div>
        </div>
      </Card>
      <div
        style={{
          padding: "0 20px",
          display: "flex",
          flexDirection: "column" as const,
          gap: 10,
          marginBottom: 16,
        }}
      >
        <Btn
          label="Print Bill"
          icon={<Printer size={16} />}
          onClick={onShowBill}
          style={{ width: "100%", background: C.burg }}
        />
        <Btn
          label={
            sending
              ? "Sending…"
              : sent
                ? "Sent on WhatsApp"
                : hasPhone
                  ? "Send to Customer on WhatsApp"
                  : "Send to Admin on WhatsApp"
          }
          icon={<MessageSquare size={16} />}
          onClick={handleSend}
          disabled={!canSend || sending || sent}
          style={{ width: "100%", background: C.green }}
        />
        {!hasPhone && (
          <div
            style={{ fontFamily: F.u, fontSize: 12, color: C.muted, textAlign: "center" as const }}
          >
            No phone number on file for this customer — the bill goes to the admin team only.
          </div>
        )}
      </div>

      <div style={{ padding: "0 20px" }}>
        <Btn
          label="Record Another Sale"
          icon={<Plus size={16} />}
          variant="ghost"
          onClick={onResetSale}
          style={{ width: "100%", borderColor: C.burg }}
        />
      </div>
    </div>
  );
}
