import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { UserRole, WhatsAppMessage, WhatsAppMessageKind } from "../generated/prisma/client";
import { StorageService } from "../common/storage/storage.service";
import { PrismaService } from "../prisma/prisma.service";
import { WhatsAppService } from "./whatsapp.service";

/** Fills {{1}} of bk_admin_sale_alert_ when SHOP_OUTLET_NAME is unset. */
const DEFAULT_OUTLET_NAME = "Main Showroom";

/**
 * "Send to Customer on WhatsApp" on the sale success screen.
 *
 * One counter sale is one bill, but the backend records one SaleRecord per
 * saree (see SalesService.createSale) — so a two-saree basket arrives here as
 * two saleRefs and must still produce exactly ONE message to the customer and
 * ONE per admin. Everything the templates interpolate is re-read from those
 * SaleRecords rather than trusted from the client: the browser supplies only
 * the rasterised PDF and the refs naming which sale it depicts.
 *
 * Two templates, one upload:
 *   bk_retail_bill_       → the customer, their own receipt
 *   bk_admin_sale_alert_  → admins and super admins, the owners' live feed
 */
/**
 * How the bill was paid, as the receipt and admin alert print it: "CASH", or
 * "CASH ₹600 + UPI ₹1,000" for a bill split across methods — the legs summed
 * over every saree on the bill, in paise so no float drift reaches a message.
 */
function billPaymentText(
  sales: { paymentMethod: string | null; payments: { method: string; amount: unknown }[] }[],
): string {
  const byMethod = new Map<string, number>();
  for (const sale of sales) {
    for (const leg of sale.payments) {
      byMethod.set(
        leg.method,
        (byMethod.get(leg.method) ?? 0) + Math.round(Number(leg.amount) * 100),
      );
    }
  }
  if (byMethod.size === 0) return (sales[0]?.paymentMethod || "other").toUpperCase();
  const rupees = (paise: number) =>
    `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
  return [...byMethod]
    .sort((a, b) => b[1] - a[1])
    .map(([method, paise]) => `${method.toUpperCase()} ${rupees(paise)}`)
    .join(" + ");
}

@Injectable()
export class WhatsAppSalesService {
  private readonly logger = new Logger(WhatsAppSalesService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly whatsapp: WhatsAppService,
  ) {}

  /**
   * Numbers on the owners' sale feed: ADMIN_WHATSAPP_NUMBERS plus the mobile of
   * every active admin and super admin. They are read from the database so the
   * feed cannot go silent because a deploy lost the env var — which is how
   * three bills in a row reached the customer and no owner. Compared on the
   * last ten digits, so "98480 12345" and "919848012345" are one recipient.
   */
  private async adminNumbers(): Promise<string[]> {
    const raw = this.config.get<string>("ADMIN_WHATSAPP_NUMBERS") ?? "";
    const feedRoles = [UserRole.SUPERADMIN, UserRole.ADMIN];
    const admins = await this.prisma.user.findMany({
      where: {
        status: "ACTIVE",
        OR: [{ role: { in: feedRoles } }, { additionalRoles: { hasSome: feedRoles } }],
      },
      select: { mobile: true },
    });
    const byNumber = new Map<string, string>();
    for (const number of [...raw.split(","), ...admins.map((u) => u.mobile)]) {
      const trimmed = number.trim();
      const digits = trimmed.replace(/\D/g, "");
      if (!digits) continue;
      const key = digits.slice(-10);
      if (!byNumber.has(key)) byNumber.set(key, trimmed);
    }
    return [...byNumber.values()];
  }

  async sendSaleBill(
    saleRefs: string[],
    file: Express.Multer.File,
    sentById?: string,
    adminFile?: Express.Multer.File,
    declaredTotal?: number,
  ) {
    if (saleRefs.length === 0) {
      throw new BadRequestException("At least one saleRef is required");
    }
    // One bill is one saree once. A ref sent twice would be counted twice in
    // everything below, and the PDF that came with it has already printed the
    // piece twice — which is how RETAIL-H-144-001 charged ₹74,046 for
    // ₹66,338 of sales.
    const duplicateRefs = saleRefs.filter((ref, i) => saleRefs.indexOf(ref) !== i);
    if (duplicateRefs.length > 0) {
      throw new BadRequestException(
        `Sale ${[...new Set(duplicateRefs)].join(", ")} is on this bill more than once — ` +
          `the bill was not sent. Raise it again from the sale.`,
      );
    }

    const sales = await this.prisma.saleRecord.findMany({
      where: { saleRef: { in: saleRefs } },
      include: {
        customer: true,
        soldBy: { select: { firstName: true, lastName: true } },
        payments: { select: { method: true, amount: true } },
      },
      orderBy: { date: "asc" },
    });

    if (sales.length === 0) {
      throw new NotFoundException(`No sales found for ${saleRefs.join(", ")}`);
    }

    // Every line on one bill belongs to one customer by construction — the
    // flow picks the customer before scanning any saree. A mismatch means the
    // client batched unrelated sales, and sending one receipt for them would
    // show a customer someone else's purchases.
    const customerIds = new Set(sales.map((s) => s.customerId));
    if (customerIds.size > 1) {
      throw new BadRequestException("All sales on one bill must belong to the same customer");
    }

    const first = sales[0];
    const customer = first.customer;
    // The basket's own reference. A multi-saree bill has several, and the
    // first is the one the bill PDF is named after.
    const billRef = first.saleRef;
    const total = sales.reduce((sum, s) => sum + Number(s.amount), 0);
    // The PDF is drawn by the till and the server cannot read inside it, so
    // the till declares the total it printed and it is checked here. A PDF
    // showing anything other than what was recorded is not sent at all:
    // the customer's copy and the shop's books have to be the same bill.
    if (declaredTotal !== undefined && Math.abs(declaredTotal - total) >= 0.01) {
      throw new BadRequestException(
        `The bill shows ₹${declaredTotal.toFixed(2)} but the sales on it come to ` +
          `₹${total.toFixed(2)} — it was not sent. Open the bill on All Sales and send that copy.`,
      );
    }
    const pieces = `${sales.length} saree${sales.length === 1 ? "" : "s"}`;
    const payment = billPaymentText(sales);
    const staffName = first.soldBy
      ? `${first.soldBy.firstName} ${first.soldBy.lastName}`.trim()
      : "Shop Staff";

    // Uploaded once and shared by both templates — the customer's receipt and
    // the admin alert are the same bill, and rasterising costs a round trip.
    // The admin copy names each saree's source (weaver / loom / supplier),
    // which the customer's copy doesn't carry. Falls back to the customer's
    // copy for an older client that sends only one file. The two uploads are
    // independent, so they run side by side rather than one after the other —
    // and so does reading who is on the admin feed, which needs neither.
    const [mediaUrl, adminUrl, adminNumbers] = await Promise.all([
      this.uploadDocument(file),
      adminFile ? this.uploadDocument(adminFile) : Promise.resolve(null),
      this.adminNumbers(),
    ]);
    const media = { url: mediaUrl, filename: `${billRef}.pdf` };
    const adminMedia = adminUrl ? { url: adminUrl, filename: `${billRef}-admin.pdf` } : media;

    const customerMessage = await this.sendCustomerCopy({
      customer,
      billRef,
      date: first.date,
      total,
      pieces,
      payment,
      media,
      sentById,
    });

    // The admin alerts go out after the response, not before it. Each one is a
    // separate AiSensy call (up to 15s apiece, sent one at a time — see
    // sendAdminAlerts), so with a few admins on the feed the counter used to
    // wait well past the browser's timeout and show "The server took too long
    // to respond" for a bill that had in fact reached the customer — and the
    // retry then sent it twice. Every alert still records its own
    // WhatsAppMessage row, so a failure is as visible as before.
    void this.sendAdminAlerts(adminNumbers, {
      customerName: customer?.name ?? null,
      billRef,
      date: first.date,
      total,
      payment,
      staffName,
      media: adminMedia,
      sentById,
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Bill ${billRef}: admin sale alerts failed: ${message}`);
    });

    return {
      billRef,
      mediaUrl,
      customer: customerMessage,
      adminAlerts: adminNumbers.length,
    };
  }

  private async uploadDocument(file: Express.Multer.File): Promise<string> {
    const key = await this.storage.upload(file, "documents");
    return this.storage.resolveUrl(key.replace(/^\/uploads\//, ""));
  }

  private async sendCustomerCopy(args: {
    customer: { name: string; phone: string | null } | null;
    billRef: string;
    date: Date;
    total: number;
    pieces: string;
    payment: string;
    media: { url: string; filename: string };
    sentById?: string;
  }) {
    const phone = args.customer?.phone?.trim();
    // "—" is what the retail flow stores for a walk-in who gave no number
    // (NewSaleFlow's `phone: c.phone ?? "—"`), so it reaches here looking like
    // a value. Skipping is the correct outcome, not an error: the sale is
    // valid, there is simply nobody to send the receipt to.
    if (!phone || !/\d/.test(phone)) {
      this.logger.log(`Bill ${args.billRef}: no customer phone on file, customer copy skipped`);
      return null;
    }

    return this.whatsapp.sendTemplate({
      campaignName: "bk_retail_bill_",
      destination: phone,
      recipientName: args.customer?.name ?? "Customer",
      templateParams: [
        this.param(args.customer?.name, "Customer"),
        args.billRef,
        formatDate(args.date),
        formatAmount(args.total),
        args.pieces,
        args.payment,
      ],
      media: args.media,
      kind: WhatsAppMessageKind.RETAIL_BILL,
      relatedType: "SaleRecord",
      relatedId: args.billRef,
      sentById: args.sentById,
    });
  }

  private async sendAdminAlerts(
    numbers: string[],
    args: {
      customerName: string | null;
      billRef: string;
      date: Date;
      total: number;
      payment: string;
      staffName: string;
      media: { url: string; filename: string };
      sentById?: string;
    },
  ) {
    if (numbers.length === 0) {
      this.logger.warn(
        `No ADMIN_WHATSAPP_NUMBERS and no active admin or super admin — no sale alert sent for ${args.billRef}`,
      );
      return [];
    }

    const templateParams = [
      this.param(this.config.get<string>("SHOP_OUTLET_NAME"), DEFAULT_OUTLET_NAME),
      args.billRef,
      formatDateTime(args.date),
      // Retail sales don't require a customer name, and Meta rejects an empty
      // template variable outright.
      this.param(args.customerName, "Walk-in"),
      formatAmount(args.total),
      args.payment,
      this.param(args.staffName, "Shop Staff"),
    ];

    // Sequential, not Promise.all: AiSensy rate-limits, and one admin's bad
    // number must not decide whether the rest are told about the sale. Each
    // send records its own row, so a partial failure is visible afterwards.
    const sent: WhatsAppMessage[] = [];
    for (const destination of numbers) {
      sent.push(
        await this.whatsapp.sendTemplate({
          campaignName: "bk_admin_sale_alert_",
          destination,
          recipientName: "Admin",
          templateParams,
          media: args.media,
          kind: WhatsAppMessageKind.RETAIL_BILL,
          relatedType: "SaleRecord",
          relatedId: args.billRef,
          sentById: args.sentById,
        }),
      );
    }
    return sent;
  }

  /** A template variable that is never blank — Meta rejects empty params. */
  private param(value: string | null | undefined, fallback: string): string {
    return this.whatsapp.sanitiseParam(value?.trim() || fallback);
  }
}

/**
 * The shop's clock. The server runs in UTC, so without this a sale rung up at
 * 5:52 pm reached the owners stamped 12:22 pm — and one made before 5:30 am
 * carried the previous day's date.
 */
const SHOP_TIME_ZONE = "Asia/Kolkata";

/** "27 Aug 2026" */
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: SHOP_TIME_ZONE,
  });
}

/** "27 Aug 2026, 04:35 PM" */
function formatDateTime(date: Date): string {
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: SHOP_TIME_ZONE,
  });
}

/**
 * "18,500" — a bare grouped number. The templates carry the word "Rs" as
 * static text, so a symbol here would render "Rs ₹18,500".
 */
function formatAmount(amount: number): string {
  return amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}
