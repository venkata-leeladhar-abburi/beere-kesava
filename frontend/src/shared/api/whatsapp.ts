import { apiClient, SLOW_REQUEST_TIMEOUT_MS } from "./client";

export interface WhatsAppMessage {
  id: string;
  kind: string;
  campaignName: string;
  destination: string;
  status: "QUEUED" | "SENT" | "DELIVERED" | "READ" | "FAILED";
  errorMessage: string | null;
  createdAt: string;
}

export const whatsappApi = {
  // PODocumentModal's "Share with Vendor" — posts the just-rasterised PO PDF
  // (see exportDocumentPdfBlob) alongside the PO id; the backend resolves the
  // vendor's phone from the PO's own vendor relation, never from the client.
  sendPoDocument: (poId: string, pdf: Blob) => {
    const form = new FormData();
    form.append("poId", poId);
    form.append("file", pdf, `${poId}.pdf`);
    return apiClient.postForm<WhatsAppMessage>("/whatsapp/send-po-document", form);
  },

  // "Send to Customer on WhatsApp" on the sale success screen. One counter
  // bill is several SaleRecords — one per saree — so every ref goes up
  // together and the backend produces a single message from them, not one
  // per piece. Amounts, customer and staff are all re-read server-side from
  // those records; only the PDF comes from here.
  /** `adminPdf` is the admin copy (with each saree's source); the admin
   *  team gets it instead of the customer's copy when it is supplied. */
  /** `billTotal` is the total printed on `pdf`. The server cannot read inside
   *  the file, so it checks this against the sales on the bill and refuses to
   *  send a copy that disagrees with what was recorded. */
  /** `resendUnconfirmed` sends the customer's copy again even though the last
   *  try may have reached them (AiSensy timed out) — only on staff's say-so. */
  sendSaleBill: (
    saleRefs: string[],
    pdf: Blob,
    billRef: string,
    adminPdf?: Blob,
    billTotal?: number,
    resendUnconfirmed?: boolean
  ) => {
    const form = new FormData();
    form.append("saleRefs", JSON.stringify(saleRefs));
    form.append("file", pdf, `${billRef}.pdf`);
    if (adminPdf) form.append("adminFile", adminPdf, `${billRef}-admin.pdf`);
    if (billTotal !== undefined) form.append("billTotal", String(billTotal));
    if (resendUnconfirmed) form.append("resendUnconfirmed", "true");
    return apiClient.postForm<SendSaleBillResult>("/whatsapp/send-sale-bill", form, {
      timeoutMs: SLOW_REQUEST_TIMEOUT_MS,
    });
  },
};

export interface SendSaleBillResult {
  billRef: string;
  /** null when nothing new was uploaded (the bill had already gone). */
  mediaUrl: string | null;
  /** null when the customer has no phone number on file. */
  customer: WhatsAppMessage | null;
  /** How many admin alerts were queued. They go out after this response
   *  (see WhatsAppSalesService), each recording its own WhatsAppMessage row. */
  adminAlerts: number;
  /** Nothing new was sent — this bill had already gone out. The server
   *  never sends one bill twice, however many times the button is tapped. */
  alreadySent?: boolean;
  /** The customer's copy timed out at WhatsApp: it may or may not have
   *  arrived, so it is not resent unless staff ask with resendUnconfirmed. */
  unconfirmed?: boolean;
}
