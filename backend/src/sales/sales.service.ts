import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { AuditLogService } from "../audit-log/audit-log.service";
import { PaginatedResult } from "../common/pagination";
import {
  Prisma,
  SalesChannel,
  SareeOrigin,
  SareeStatus,
  UserRole,
} from "../generated/prisma/client";
import {
  IdGeneratorService,
  businessSegment,
  nameSegment,
} from "../id-generator/id-generator.service";
import { NotificationsService } from "../notifications/notifications.service";
import { loadSareeDetails, type SareeSource } from "./saree-details";
import { PrismaService } from "../prisma/prisma.service";
import { SareeCodesService } from "../saree-codes/saree-codes.service";
import { returnedPieceSet } from "../purchases/returned-pieces";
import { CreateReturnDto } from "./dto/create-return.dto";
import { CreateBillDto, CreateSaleDto, SPLIT_PAYMENT_METHOD } from "./dto/create-sale.dto";
import { ListReturnQueryDto } from "./dto/list-return-query.dto";
import { ListSaleQueryDto } from "./dto/list-sale-query.dto";
import { RegisterDispatchedReturnsDto } from "./dto/register-dispatched-returns.dto";
import { RegisterReturnedSareeDto } from "./dto/register-returned-saree.dto";
import {
  RegisterReturnedSareeItemDto,
  RegisterReturnedSareesDto,
} from "./dto/register-returned-sarees.dto";

/** Rupees a saree's GST share may sit off its exact rate — see gstFields. */
const GST_SHARE_TOLERANCE = 2;

/** One saree on a counter bill, as the admin feed shows it. */
interface BillLine {
  saleRef: string;
  sareeId: string;
  sareeType: string | null;
  source: SareeSource | null;
  rate: number;
  discount: number;
  discountNote: string | null;
  /** What was paid for the piece — GST included when the bill charged it. */
  amount: number;
  /** This piece's share of the bill's GST (0 when none was charged). */
  gstAmount: number;
  /** This piece's share of each method on a split bill; null otherwise. */
  payments?: PaymentLeg[] | null;
}

/**
 * A whole counter bill, rebuilt from its sales — see findBill. Every copy of
 * a bill is rendered from this shape, so they cannot disagree with each other
 * or with what was recorded.
 */
export interface RetailBill {
  billId: string | null;
  /** The bill's number: its first sale's ref, as printed. */
  billRef: string;
  date: Date;
  channel: SalesChannel;
  customer: { id: string; name: string; phone: string | null; address: string | null };
  soldBy: string | null;
  lines: BillLine[];
  sareeCount: number;
  /** Before discount. */
  retailTotal: number;
  /** What came off the retail total, per-saree and bill discounts together. */
  discount: number;
  /** What the customer paid — GST included when the bill charged it. */
  total: number;
  gst: {
    rate: number;
    amount: number;
    customerGstin: string | null;
    sellerGstin: string | null;
  } | null;
  paymentMethod: string | null;
  paymentRef: string | null;
  /** One line per method on a split bill; null on a single-method bill. */
  payments: PaymentLeg[] | null;
}

/** One method's share of a split payment, as the admin feed carries it. */
interface PaymentLeg {
  method: string;
  amount: number;
  reference: string | null;
}

/**
 * A split bill's legs, summed across its sarees by method — what the
 * customer actually handed over in each. Summed in paise so the feed never
 * shows ₹600.0000000001.
 */
function mergePaymentLegs(lines: BillLine[]): PaymentLeg[] | null {
  const byMethod = new Map<string, { paise: number; refs: string[] }>();
  for (const line of lines) {
    for (const leg of line.payments ?? []) {
      const entry = byMethod.get(leg.method) ?? { paise: 0, refs: [] };
      entry.paise += Math.round(Number(leg.amount) * 100);
      if (leg.reference && !entry.refs.includes(leg.reference)) entry.refs.push(leg.reference);
      byMethod.set(leg.method, entry);
    }
  }
  if (byMethod.size === 0) return null;
  return [...byMethod].map(([method, e]) => ({
    method,
    amount: e.paise / 100,
    reference: e.refs.join(", ") || null,
  }));
}

const saleInclude = {
  saree: { include: { sareeType: true } },
  customer: true,
  soldBy: { select: { id: true, firstName: true, lastName: true, role: true } },
  // The legs of a split payment, largest first; empty for a single-method sale.
  payments: {
    select: { method: true, amount: true, reference: true },
    orderBy: [{ amount: "desc" }, { method: "asc" }],
  },
} satisfies Prisma.SaleRecordInclude;

/** The firm retail sales are booked to, looked up once per sale; null when none is active. */
type RetailFirm = { id: string; gstNumber: string | null } | null;

/** A sale that passed every check, with its writes prepared but not run. */
interface SaleDraft {
  /** The sale as it will be recorded, its saree id already resolved. */
  dto: CreateSaleDto;
  customer: Prisma.CustomerGetPayload<object>;
  /** Names the kind of piece in the audit entry: "", "external " or "returned ". */
  kind: "" | "external " | "returned ";
  /** What the sale ref is numbered under: "RETAIL" + the customer's segment. */
  refScope: { prefix: string; segment: string };
  /** The writes for this sale, to run inside a transaction. */
  writes: (saleRef: string, date?: Date) => Prisma.PrismaPromise<unknown>[];
}

const returnInclude = {
  saree: true,
} satisfies Prisma.ReturnRecordInclude;

/** One returned saree as the shop's Inventory screen shows it. */
export interface ReturnStockItem {
  returnRef: string;
  sareeId: string;
  /** Which bucket it belongs in — decided by whether we have the original sale. */
  category: "retail" | "wholesale";
  returnDate: string;
  reason: string | null;
  refundAmount: number | null;
  photoUrl: string | null;
  /** True once it has been sent into sellable stock. */
  inInventory: boolean;
  /** The customer who brought it back, or the vendor who sent it. */
  source: string | null;
  saleRef: string | null;
  saleDate: string | null;
  designCode: string | null;
  sareeTypeCode: string | null;
  sareeTypeLabel: string | null;
  color: string | null;
  weightG: number | null;
  costPrice: number | null;
  retailPrice: number | null;
}

@Injectable()
export class SalesService {
  private readonly logger = new Logger(SalesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGenerator: IdGeneratorService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationsService,
    private readonly sareeCodes: SareeCodesService,
  ) {}

  /**
   * The firm fields a new sale carries, from the active retail-firm rule.
   *
   * Retail sales are booked to whichever firm is currently marked as the retail
   * firm, at the moment they are rung up — shop staff never choose a firm, and
   * an accountant no longer has to tick sales after the fact. Wholesale is
   * untouched: it reaches a firm through its dispatch invoice instead. When no
   * firm is active the sale is simply left unconnected, exactly as before.
   */
  private retailFirmLink(firm: RetailFirm) {
    if (!firm) return {};
    return {
      firmId: firm.id,
      firmLinkedAt: new Date(),
      firmLinkedAuto: true,
      firmLinkNote: "Booked automatically — active retail firm at time of sale",
    };
  }

  private retailFirm(channel: SalesChannel) {
    if (channel !== SalesChannel.RETAIL) return Promise.resolve(null);
    return this.prisma.firm.findFirst({
      where: { isRetailSalesFirm: true },
      select: { id: true, gstNumber: true },
    });
  }

  /**
   * The GST columns a new sale carries. GST is optional and bill-wide: the
   * counter sends the bill's rate plus this saree's share of the bill's GST,
   * already included in `amount`. The share is checked against the rate so a
   * client bug can never book a bill whose tax doesn't add up. The ₹2
   * allowance covers the counter rounding CGST and SGST each to the nearest
   * rupee, plus the whole-rupee split of the bill's GST across its sarees.
   */
  private gstFields(dto: CreateSaleDto, firm: RetailFirm) {
    const hasRate = dto.gstRate != null;
    const hasAmount = dto.gstAmount != null;
    if (!hasRate && !hasAmount) {
      if (dto.customerGstin) {
        throw new BadRequestException(
          "A customer GSTIN can only be recorded on a sale that charges GST",
        );
      }
      return {};
    }
    if (!hasRate || !hasAmount) {
      throw new BadRequestException("gstRate and gstAmount must be sent together");
    }
    const amount = Number(dto.amount);
    const gst = Number(dto.gstAmount);
    if (gst > amount) {
      throw new BadRequestException(`GST ₹${gst} is more than the sale amount ₹${amount}`);
    }
    const expected = ((amount - gst) * Number(dto.gstRate)) / 100;
    if (Math.abs(expected - gst) > GST_SHARE_TOLERANCE) {
      throw new BadRequestException(
        `GST ₹${gst} does not match ${dto.gstRate}% of the taxable value ₹${(amount - gst).toFixed(2)}`,
      );
    }
    return {
      gstRate: dto.gstRate,
      gstAmount: gst,
      customerGstin: dto.customerGstin ?? null,
      sellerGstin: firm?.gstNumber?.trim() || null,
    };
  }

  /**
   * What the bill printed for this piece, kept so the bill can be reproduced
   * exactly. The rate is the price before any discount: the saree's own
   * retailPrice moves with repricing, so reading it back later would print a
   * rate the customer never saw. Both are null when the counter sent neither,
   * and a reprint then falls back to the saree's price as it always did.
   */
  private billingFields(dto: CreateSaleDto) {
    return {
      originalPrice: dto.originalPrice ?? null,
      discountNote: dto.discountNote?.trim() || null,
    };
  }

  /**
   * The payment columns a new sale carries. A single-method sale is its
   * method and reference, exactly as before. A bill paid with several methods
   * sends this saree's share of each as `payments`: the legs must add up to
   * the saree's amount to the paisa, one leg per method, and the sale is
   * recorded as "split" with one SalePayment row per leg.
   *
   * Every saree on a split bill is recorded as split, even one whose share
   * happened to come from a single method — the counter says so by sending
   * paymentMethod "split" — so the bill reads the same on all its rows. A
   * single leg without that is simply a single-method sale.
   */
  private paymentFields(dto: CreateSaleDto) {
    const legs = dto.payments ?? [];
    if (legs.length === 0) {
      if (dto.paymentMethod === SPLIT_PAYMENT_METHOD) {
        throw new BadRequestException("A split payment must list how much was paid by each method");
      }
      return { paymentMethod: dto.paymentMethod, paymentRef: dto.paymentRef };
    }
    const methods = legs.map((l) => l.method);
    const repeated = methods.find((m, i) => methods.indexOf(m) !== i);
    if (repeated) {
      throw new BadRequestException(
        `Payment method "${repeated}" is listed twice — enter it once with the full amount`,
      );
    }
    // Compared in paise: the amounts carry paise once GST is on the bill.
    const paise = (v: number) => Math.round(Number(v) * 100);
    const legsPaise = legs.reduce((sum, l) => sum + paise(l.amount), 0);
    if (legsPaise !== paise(dto.amount)) {
      throw new BadRequestException(
        `Payments add up to ₹${(legsPaise / 100).toFixed(2)} but the sale amount is ₹${Number(dto.amount).toFixed(2)}`,
      );
    }
    const explicitSplit = dto.paymentMethod === SPLIT_PAYMENT_METHOD;
    if (legs.length === 1 && !explicitSplit) {
      const [only] = legs;
      if (dto.paymentMethod && dto.paymentMethod !== only.method) {
        throw new BadRequestException(
          `paymentMethod "${dto.paymentMethod}" conflicts with a payment made by "${only.method}"`,
        );
      }
      return { paymentMethod: only.method, paymentRef: only.reference ?? dto.paymentRef ?? null };
    }
    if (dto.paymentMethod && !explicitSplit) {
      throw new BadRequestException(
        `paymentMethod "${dto.paymentMethod}" conflicts with a payment split across ${legs.length} methods`,
      );
    }
    return {
      paymentMethod: SPLIT_PAYMENT_METHOD,
      paymentRef: null,
      payments: {
        create: legs.map((l) => ({
          method: l.method,
          amount: l.amount,
          reference: l.reference ?? null,
        })),
      },
    } satisfies Pick<Prisma.SaleRecordCreateInput, "paymentMethod" | "paymentRef" | "payments">;
  }

  async createSale(input: CreateSaleDto) {
    // A tag printed before its supplier short name / invoice number changed
    // still carries the old code — sell the saree it now belongs to.
    const dto = { ...input, sareeId: await this.sareeCodes.resolve(input.sareeId) };
    // A sale the server committed can still lose its answer on the way back —
    // the shop switching Wi-Fi to mobile data does exactly that — and the till
    // then sends the piece again. Keyed on (billId, sareeId) that resend
    // returns the sale already written instead of rejecting the piece as
    // "already sold". The resend check and the saree's own checks are
    // independent reads, so they go to the database together; a failed check
    // only counts when this is not a resend.
    const [already, drafted] = await Promise.all([
      dto.billId
        ? this.prisma.saleRecord.findFirst({
            where: { billId: dto.billId, sareeId: dto.sareeId },
            select: { saleRef: true },
          })
        : null,
      this.draftSale(dto).then(
        (draft) => ({ draft }),
        (error: unknown) => ({ error }),
      ),
    ]);
    if (already) return this.findOneSale(already.saleRef);
    if ("error" in drafted) throw drafted.error;
    const { draft } = drafted;

    const saleRef = await this.idGenerator.nextScoped(draft.refScope.prefix, draft.refScope.segment);
    await this.prisma.$transaction(draft.writes(saleRef));

    const [, , sale] = await Promise.all([
      this.auditLog.recordAction(this.saleAudit(draft, saleRef)),
      this.notifySaleRecorded([{ saleRef, dto: draft.dto }], draft.customer),
      this.findOneSale(saleRef),
    ]);
    return sale;
  }

  /**
   * A whole counter bill in one request: every saree is checked first, then
   * all of them are written in ONE transaction, so a bill is recorded
   * complete or not at all. The till used to send one request per saree, so
   * a connection dropping mid-bill left part of it recorded, and each saree
   * paid its own round trip from the shop.
   *
   * Sending the same bill again — its answer was lost on the way back — hands
   * back the sales already saved, and writes any saree the earlier attempt
   * didn't have. A saree already on the bill but missing from this request
   * is refused: the bill printed and charged for it.
   */
  async createBill(input: CreateBillDto) {
    // A retry fired while the first attempt is still running must wait for
    // it, or both would find the bill empty and write it twice. One server
    // instance (see render.yaml), so an in-process queue per bill suffices.
    return this.withBillLock(input.billId, () => this.recordBill(input));
  }

  private async recordBill(input: CreateBillDto) {
    const resolved = await this.sareeCodes.resolveMany(input.lines.map((l) => l.sareeId));
    const repeated = resolved.filter((id, i) => resolved.indexOf(id) !== i);
    if (repeated.length > 0) {
      throw new BadRequestException(
        `Saree ${[...new Set(repeated)].join(", ")} is on this bill more than once — take the extra copy off and confirm again`,
      );
    }

    const existing = await this.prisma.saleRecord.findMany({
      where: { billId: input.billId },
      select: { sareeId: true },
    });
    const onBill = new Set(existing.map((s) => s.sareeId));
    const requested = new Set(resolved);
    const dropped = [...onBill].filter((id) => !requested.has(id));
    if (dropped.length > 0) {
      throw new BadRequestException(
        `This bill was already saved with ${dropped.join(", ")}, which is no longer on it. ` +
          `Open the bill from All Sales instead of confirming it again.`,
      );
    }

    const toWrite: CreateSaleDto[] = input.lines
      .map((line, i) => ({
        ...line,
        sareeId: resolved[i],
        channel: input.channel,
        customerId: input.customerId,
        billId: input.billId,
        actorId: input.actorId,
      }))
      .filter((dto) => !onBill.has(dto.sareeId));
    if (toWrite.length === 0) return this.billSalesInOrder(input.billId);

    // Checked side by side — the first saree that can't be sold stops the
    // whole bill before anything is written, and its message names it.
    const drafts = await Promise.all(toWrite.map((dto) => this.draftSale(dto)));

    // Refs in basket order, one at a time, so the bill — numbered after its
    // first sale — always carries the first saree's ref.
    const saleRefs: string[] = [];
    for (const draft of drafts) {
      saleRefs.push(await this.idGenerator.nextScoped(draft.refScope.prefix, draft.refScope.segment));
    }
    // Rows written in one transaction would all get its start time, and the
    // bill reads its sales back in date order; a millisecond apiece keeps
    // them in basket order.
    const start = Date.now();
    await this.prisma.$transaction(
      drafts.flatMap((draft, i) => draft.writes(saleRefs[i], new Date(start + i))),
    );

    await Promise.all([
      ...drafts.map((draft, i) => this.auditLog.recordAction(this.saleAudit(draft, saleRefs[i]))),
      this.notifySaleRecorded(
        drafts.map((draft, i) => ({ saleRef: saleRefs[i], dto: draft.dto })),
        drafts[0].customer,
      ),
    ]);
    return this.billSalesInOrder(input.billId);
  }

  /** Every sale on a bill, in the order it was rung up. */
  private billSalesInOrder(billId: string) {
    return this.prisma.saleRecord.findMany({
      where: { billId },
      include: saleInclude,
      orderBy: { date: "asc" },
    });
  }

  private readonly billLocks = new Map<string, Promise<unknown>>();

  /** Runs `work` once any earlier work for the same bill has finished. */
  private async withBillLock<T>(billId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.billLocks.get(billId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(work);
    this.billLocks.set(billId, run);
    try {
      return await run;
    } finally {
      if (this.billLocks.get(billId) === run) this.billLocks.delete(billId);
    }
  }

  /**
   * Checks that one saree can be sold on these terms and prepares its writes,
   * without writing anything. createSale and createBill both build on it, so
   * a saree is held to the same rules whether it is sold alone or on a bill.
   *
   * The real production pipeline (BatchSareeRow → QcRecord) never writes a
   * `Saree` row — that table only exists to satisfy SaleRecord/ReturnRecord's
   * FK. So availability is decided the same way InventoryService.findAll()
   * decides it: a clean QC pass, not already dispatched, not already sold,
   * not flagged for damage review — NOT gated on finishing/InventoryRecord
   * status, since a saree counts as "in stock" the moment QC passes.
   */
  private async draftSale(dto: CreateSaleDto): Promise<SaleDraft> {
    const row = await this.prisma.batchSareeRow.findUnique({ where: { sareeId: dto.sareeId } });
    if (!row) {
      // A wholesale return was never woven here, so it has no BatchSareeRow at
      // all — it exists only as a hand-registered Saree. Once it has been sent
      // into inventory it is ordinary shop stock and must be sellable, so it
      // takes its own path rather than failing the woven-saree checks below.
      const registered = await this.prisma.saree.findUnique({ where: { id: dto.sareeId } });
      // An external-purchase piece has no BatchSareeRow either: it exists only
      // as a position on a supplier's PurchaseSareeLine until it is first
      // sold, which is when its Saree row is written. Scanning always
      // accepted these pieces; selling them used to fail as "not found".
      if (!registered || registered.origin === SareeOrigin.EXTERNAL) {
        const external = await this.findExternalPiece(dto.sareeId);
        if (external) return this.draftExternalPiece(dto, external);
      }
      if (!registered) {
        throw new NotFoundException(`Saree ${dto.sareeId} not found`);
      }
      return this.draftRegisteredSaree(dto, registered);
    }
    if (!row.qcPassed) {
      throw new BadRequestException(`Saree ${dto.sareeId} has not passed QC yet`);
    }
    // Every read the checks below need, in one round: the database is a
    // region away from the server, so each read waited for in turn added
    // its own trip to every saree on a bill.
    const [dispatches, alreadySold, inventory, customer, firm] = await Promise.all([
      this.prisma.dispatchSaree.findMany({
        where: { sareeId: dto.sareeId },
        include: { dispatch: { select: { type: true, dispatchDate: true } } },
        orderBy: { dispatch: { dispatchDate: "desc" } },
      }),
      this.prisma.saleRecord.findFirst({
        where: { sareeId: dto.sareeId },
        orderBy: { date: "desc" },
      }),
      this.prisma.inventoryRecord.findUnique({ where: { sareeId: dto.sareeId } }),
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.retailFirm(dto.channel),
    ]);
    // Only a WHOLESALE dispatch takes the goods out of the business. A SHOP
    // dispatch is neither required nor a bar: the counter sells straight from
    // factory stock as well as from whatever was sent over to the shop.
    const latestDispatch = dispatches[0]?.dispatch ?? null;
    if (latestDispatch?.type === "WHOLESALE") {
      throw new BadRequestException(
        `Saree ${dto.sareeId} has already been dispatched to a wholesale customer`,
      );
    }
    if (alreadySold) await this.requireBackOnShelf(dto.sareeId, alreadySold.date);
    if (inventory?.status === "DAMAGED_REVIEW_NEEDED") {
      throw new BadRequestException(`Saree ${dto.sareeId} is flagged for damage review`);
    }
    const sareeStatus = dto.channel === SalesChannel.WHOLESALE ? "WHOLESALE" : "RETAIL";
    return this.finishDraft(dto, customer, firm, "", (saleRow) => [
      // Upsert rather than update: this is the first time this sareeId ever
      // touches the `Saree` table, so the row doesn't exist yet.
      this.prisma.saree.upsert({
        where: { id: dto.sareeId },
        create: {
          id: dto.sareeId,
          origin:
            row.recipientType === "FACTORY_LOOM" || row.factoryLoomId ? "FACTORY_LOOM" : "WEAVER",
          weaverId: row.weaverId,
          factoryLoomId: row.factoryLoomId,
          batchId: row.batchId,
          designCode: row.designCode,
          sareeTypeCode: row.sareeTypeCode,
          status: sareeStatus,
        },
        update: { status: sareeStatus },
      }),
      saleRow,
      // Pulls the saree out of the shop-stock browse list
      // (InventoryService.findAll excludes it via the SaleRecord check above
      // regardless, but this keeps InventoryRecord.status accurate for
      // anything else that reads it). Upsert: a saree that was never sent
      // through finishing has no InventoryRecord row yet.
      this.prisma.inventoryRecord.upsert({
        where: { sareeId: dto.sareeId },
        create: {
          sareeId: dto.sareeId,
          status: "SOLD",
          rawType: "READY_SAREE",
          batchId: row.batchId,
        },
        update: { status: "SOLD" },
      }),
    ]);
  }

  /**
   * A piece we sold, took back and put on the shelf again is sellable a
   * second time — the bar is only a sale that nothing has undone since.
   */
  private async requireBackOnShelf(sareeId: string, soldAt: Date) {
    const latestReturn = await this.prisma.returnRecord.findFirst({
      where: { sareeId },
      orderBy: { createdAt: "desc" },
    });
    const backOnShelf = latestReturn?.restocked === true && latestReturn.createdAt > soldAt;
    if (!backOnShelf) {
      throw new BadRequestException(`Saree ${sareeId} has already been sold`);
    }
  }

  /**
   * The checks every sale shares once the saree itself has passed: the
   * customer, the GST and the payment. Validated before a sale ref is spent
   * on a sale that would be rejected.
   */
  private finishDraft(
    dto: CreateSaleDto,
    customer: Prisma.CustomerGetPayload<object> | null,
    firm: RetailFirm,
    kind: SaleDraft["kind"],
    sareeWrites: (saleRow: Prisma.PrismaPromise<unknown>) => Prisma.PrismaPromise<unknown>[],
  ): SaleDraft {
    if (!customer) {
      throw new NotFoundException(`Customer ${dto.customerId} not found`);
    }
    const expectedType = dto.channel === SalesChannel.WHOLESALE ? "WHOLESALE" : "RETAIL";
    if (customer.type !== expectedType) {
      throw new BadRequestException(
        `${dto.channel === SalesChannel.WHOLESALE ? "Wholesale" : "Retail"} sales require a ${expectedType.toLowerCase()} customer (${customer.name} is ${customer.type.toLowerCase()})`,
      );
    }
    const gst = this.gstFields(dto, firm);
    const payment = this.paymentFields(dto);
    const firmLink = this.retailFirmLink(firm);
    const billing = this.billingFields(dto);
    return {
      dto,
      customer,
      kind,
      // "RETAIL-<Customer>-NNN", scoped per customer; wholesale sales mirror
      // the same shape ("WHOLESALE-<Customer>-NNN") since no separate format
      // was ever specified for that channel.
      refScope: {
        prefix: dto.channel === SalesChannel.WHOLESALE ? "WHOLESALE" : "RETAIL",
        segment:
          dto.channel === SalesChannel.WHOLESALE
            ? (customer.code ?? businessSegment(customer.name, "Customer"))
            : (customer.code ?? nameSegment(customer.name, "Customer")),
      },
      writes: (saleRef, date) =>
        sareeWrites(
          this.prisma.saleRecord.create({
            data: {
              saleRef,
              ...(date ? { date } : {}),
              sareeId: dto.sareeId,
              channel: dto.channel,
              customerId: dto.customerId,
              amount: dto.amount,
              ...payment,
              soldById: dto.actorId,
              billId: dto.billId,
              ...gst,
              ...billing,
              ...firmLink,
            },
          }),
        ),
    };
  }

  private saleAudit(draft: SaleDraft, saleRef: string) {
    const { dto } = draft;
    return {
      actorId: dto.actorId,
      module: "SALES",
      action: `Recorded sale ${saleRef} of ${draft.kind}saree ${dto.sareeId} (${dto.channel})`,
      entityType: "SaleRecord",
      entityId: saleRef,
      recordLabel: saleRef,
      newValue: String(dto.amount),
    };
  }

  /**
   * The supplier purchase line an external piece id points at
   * ("{lineCode}-{pieceNo}", as ScanService.lookupExternalPiece reads it), or
   * null when the id is not a valid piece of any line.
   */
  private async findExternalPiece(sareeId: string) {
    const match = sareeId.match(/^(.+)-(\d{2,})$/);
    if (!match) return null;
    const pieceNo = Number(match[2]);
    const line = await this.prisma.purchaseSareeLine.findFirst({
      where: { code: match[1] },
      select: {
        purchaseId: true,
        quantity: true,
        returnedQuantity: true,
        returnedPieceNos: true,
        weight: true,
        color: true,
      },
    });
    if (!line || pieceNo < 1 || pieceNo > line.quantity) return null;
    return { ...line, pieceNo };
  }

  /**
   * An external-purchase piece. Gates mirror the scan: the piece must not
   * have gone back to the supplier, and must not be sold already (unless it
   * was returned and restocked since). The Saree row is written on the first
   * sale so SaleRecord's foreign key and every "sold" check that reads
   * Saree/InventoryRecord see it — no manual inventory step needed.
   */
  private async draftExternalPiece(
    dto: CreateSaleDto,
    piece: NonNullable<Awaited<ReturnType<SalesService["findExternalPiece"]>>>,
  ): Promise<SaleDraft> {
    if (
      returnedPieceSet(piece.quantity, piece.returnedQuantity, piece.returnedPieceNos).has(
        piece.pieceNo,
      )
    ) {
      throw new BadRequestException(`Saree ${dto.sareeId} was returned to the supplier`);
    }
    const [alreadySold, customer, firm] = await Promise.all([
      this.prisma.saleRecord.findFirst({
        where: { sareeId: dto.sareeId },
        orderBy: { date: "desc" },
      }),
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.retailFirm(dto.channel),
    ]);
    if (alreadySold) await this.requireBackOnShelf(dto.sareeId, alreadySold.date);

    const sareeStatus = dto.channel === SalesChannel.WHOLESALE ? "WHOLESALE" : "RETAIL";
    const weightG = piece.weight ? Number(piece.weight.replace(/g$/i, "")) || null : null;
    return this.finishDraft(dto, customer, firm, "external ", (saleRow) => [
      this.prisma.saree.upsert({
        where: { id: dto.sareeId },
        create: {
          id: dto.sareeId,
          origin: SareeOrigin.EXTERNAL,
          purchaseId: piece.purchaseId,
          weightG,
          color: piece.color,
          status: sareeStatus,
        },
        update: { status: sareeStatus },
      }),
      saleRow,
      this.prisma.inventoryRecord.upsert({
        where: { sareeId: dto.sareeId },
        create: { sareeId: dto.sareeId, status: "SOLD", rawType: "READY_SAREE" },
        update: { status: "SOLD" },
      }),
    ]);
  }

  /**
   * A piece that entered stock as a wholesale return: it has a `Saree` row
   * and nothing else — no batch, no QC record, no dispatch — so the woven
   * pipeline's checks cannot apply to it. The one gate that does apply is the
   * same one the shop sees: it must have been sent to inventory, which is
   * exactly what UNSOLD means for a registered return.
   */
  private async draftRegisteredSaree(
    dto: CreateSaleDto,
    saree: Prisma.SareeGetPayload<object>,
  ): Promise<SaleDraft> {
    if (saree.status !== SareeStatus.UNSOLD) {
      throw new BadRequestException(
        saree.status === SareeStatus.RETURNED
          ? `Saree ${dto.sareeId} is a return still waiting to be sent to inventory`
          : `Saree ${dto.sareeId} has already been sold`,
      );
    }
    const [customer, firm] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.retailFirm(dto.channel),
    ]);
    const sareeStatus = dto.channel === SalesChannel.WHOLESALE ? "WHOLESALE" : "RETAIL";
    return this.finishDraft(dto, customer, firm, "returned ", (saleRow) => [
      this.prisma.saree.update({ where: { id: dto.sareeId }, data: { status: sareeStatus } }),
      saleRow,
      this.prisma.inventoryRecord.upsert({
        where: { sareeId: dto.sareeId },
        create: { sareeId: dto.sareeId, status: "SOLD", rawType: "RETURN" },
        update: { status: "SOLD" },
      }),
    ]);
  }

  /**
   * Admin/superadmin feed entry for sold sarees, filed under Retail Sales or
   * Wholesale Sales by channel. Carries what the admin copy of the bill
   * prints — saree type, source (weaver / factory loom / supplier), rate,
   * discount, final amount, payment and who rang it up — so the feed can be
   * read without opening the bill. A whole bill arrives here at once and
   * becomes, or joins, that bill's one notification.
   */
  private async notifySaleRecorded(
    sales: { saleRef: string; dto: CreateSaleDto }[],
    customer: { name: string; phone: string | null },
  ) {
    // Best-effort: the sale is already committed, so a failure building the
    // feed entry must not report a recorded sale as failed to the counter.
    try {
      await this.sendSaleNotification(sales, customer);
    } catch (err) {
      const refs = sales.map((s) => s.saleRef).join(", ");
      this.logger.warn(`Sale ${refs} saved but its notification failed: ${String(err)}`);
    }
  }

  private async sendSaleNotification(
    sales: { saleRef: string; dto: CreateSaleDto }[],
    customer: { name: string; phone: string | null },
  ) {
    const last = sales[sales.length - 1].dto;
    const [details, soldBy] = await Promise.all([
      loadSareeDetails(
        this.prisma,
        sales.map((s) => s.dto.sareeId),
      ),
      last.actorId
        ? this.prisma.user.findUnique({
            where: { id: last.actorId },
            select: { firstName: true, lastName: true },
          })
        : null,
    ]);
    const newLines: BillLine[] = sales.map(({ saleRef, dto }) => {
      const detail = details.get(dto.sareeId);
      const amount = Number(dto.amount);
      const gstAmount = Number(dto.gstAmount ?? 0);
      const payment = this.paymentFields(dto);
      const legs: PaymentLeg[] | null = payment.payments
        ? payment.payments.create.map((l) => ({
            method: l.method,
            amount: Number(l.amount),
            reference: l.reference,
          }))
        : null;
      // The discount is what came off the retail rate, so it is measured
      // against the price before GST was added on top.
      const taxable = amount - gstAmount;
      const rate = dto.originalPrice ?? detail?.retailPrice ?? taxable;
      return {
        saleRef,
        sareeId: dto.sareeId,
        sareeType: detail?.sareeType ?? null,
        source: detail?.source ?? null,
        rate,
        discount: Math.max(0, rate - taxable),
        discountNote: dto.discountNote ?? null,
        amount,
        gstAmount,
        payments: legs,
      };
    });
    const lastPayment = this.paymentFields(last);
    const header = {
      channel: last.channel,
      customerName: customer.name,
      customerPhone: customer.phone,
      paymentMethod: lastPayment.paymentMethod ?? null,
      paymentRef: lastPayment.paymentRef ?? null,
      soldByName: soldBy ? `${soldBy.firstName} ${soldBy.lastName}`.trim() : null,
      gstRate: last.gstRate ?? null,
      customerGstin: last.customerGstin ?? null,
    };

    // A counter bill is one event however many sarees are on it: its lines
    // join the bill's one notification, created by whichever arrives first.
    if (last.billId && last.channel === SalesChannel.RETAIL) {
      const newRefs = new Set(newLines.map((l) => l.saleRef));
      await this.notifications.notifyRoleGrouped(
        UserRole.ADMIN,
        "RETAIL_BILL_RECORDED",
        last.billId,
        (prev) => {
          const earlier = Array.isArray(prev?.lines) ? (prev.lines as BillLine[]) : [];
          const lines = [...earlier.filter((l) => !newRefs.has(l.saleRef)), ...newLines];
          const retailTotal = lines.reduce((sum, l) => sum + l.rate, 0);
          // Summed in paise: with GST the amounts carry paise, and float
          // addition would leave the feed showing ₹1,350.0000000001.
          const paise = (v: unknown) => Math.round(Number(v ?? 0) * 100);
          const totalPaise = lines.reduce((sum, l) => sum + paise(l.amount), 0);
          const gstPaise = lines.reduce((sum, l) => sum + paise(l.gstAmount), 0);
          const total = totalPaise / 100;
          const gst = gstPaise / 100;
          const taxable = (totalPaise - gstPaise) / 100;
          return {
            ...header,
            // The whole bill's split, not just this saree's share of it.
            payments: mergePaymentLegs(lines),
            // The bill is numbered after its first sale, as the printed bill is.
            billRef: lines[0].saleRef,
            sareeCount: lines.length,
            retailTotal,
            discount: Math.max(0, retailTotal - taxable),
            taxable,
            gst,
            total,
            lines,
          };
        },
      );
      return;
    }

    for (const line of newLines) {
      await this.notifications.notifyRole(
        UserRole.ADMIN,
        last.channel === SalesChannel.WHOLESALE ? "WHOLESALE_SALE_RECORDED" : "RETAIL_SALE_RECORDED",
        { ...header, ...line },
      );
    }
  }

  async findAllSales(
    query: ListSaleQueryDto,
  ): Promise<
    PaginatedResult<
      Prisma.SaleRecordGetPayload<{ include: typeof saleInclude }> & {
        externalSareeType: string | null;
      }
    >
  > {
    const where: Prisma.SaleRecordWhereInput = {
      channel: query.channel,
      ...(query.customerId ? { customerId: query.customerId } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.saleRecord.findMany({
        where,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        orderBy: { date: "desc" },
        include: saleInclude,
      }),
      this.prisma.saleRecord.count({ where }),
    ]);

    return {
      items: await this.withExternalSareeType(items),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /**
   * An external-purchase piece has no `sareeTypeCode` on its Saree row — its
   * type is free text on the PurchaseSareeLine it came from (piece id
   * convention `{lineCode}-{pieceNo}`, see ScanService.lookupExternalPiece).
   * Attaches that text as `externalSareeType` so lists can still show a type.
   */
  private async withExternalSareeType<
    T extends { sareeId: string; saree: { sareeTypeCode: string | null } | null },
  >(items: T[]): Promise<(T & { externalSareeType: string | null })[]> {
    const lineCodeOf = (sareeId: string) => sareeId.match(/^(.+)-(\d{2,})$/)?.[1] ?? null;
    const lineCodes = [
      ...new Set(
        items
          .filter((i) => !i.saree?.sareeTypeCode)
          .map((i) => lineCodeOf(i.sareeId))
          .filter((c): c is string => c !== null),
      ),
    ];
    const lines = lineCodes.length
      ? await this.prisma.purchaseSareeLine.findMany({
          where: { code: { in: lineCodes } },
          select: { code: true, sareeType: true },
        })
      : [];
    const typeByLine = new Map(lines.map((l) => [l.code, l.sareeType?.trim() || null]));
    return items.map((i) => {
      const lineCode = i.saree?.sareeTypeCode ? null : lineCodeOf(i.sareeId);
      return { ...i, externalSareeType: lineCode ? (typeByLine.get(lineCode) ?? null) : null };
    });
  }

  async findOneSale(saleRef: string) {
    const record = await this.prisma.saleRecord.findUnique({
      where: { saleRef },
      include: saleInclude,
    });
    if (!record) {
      throw new NotFoundException(`Sale ${saleRef} not found`);
    }
    return record;
  }

  /**
   * One counter bill as it was billed, rebuilt from the sales themselves —
   * the only authority on what the shop charged.
   *
   * Every copy of a bill is rendered from this: the PDF sent on WhatsApp, the
   * reprint on All Sales, and the admin feed. The customer's copy used to be
   * drawn from the till's own basket instead, which is how bill
   * RETAIL-H-144-001 printed a saree twice and charged ₹74,046 for sales
   * totalling ₹66,338 — the basket held a piece the database never did.
   * Reading one bill from one place means a copy can no longer disagree with
   * what was recorded.
   *
   * `id` is the bill's id, or any saleRef on it — the till knows its refs
   * before it knows anything else, and a single-piece sale predating billId
   * has no bill id at all.
   */
  async findBill(id: string): Promise<RetailBill> {
    const sales = await this.billSales(id);
    if (sales.length === 0) {
      throw new NotFoundException(`Bill ${id} not found`);
    }
    const first = sales[0];
    const paise = (n: number) => Math.round(n * 100);
    // Type and source for every piece in one pass — the admin copy of the
    // bill names where each saree came from, and the customer's never does.
    const details = await loadSareeDetails(
      this.prisma,
      sales.map((s) => s.sareeId),
    );
    const lines: BillLine[] = sales.map((s) => {
      const detail = details.get(s.sareeId);
      const amount = Number(s.amount);
      const gstAmount = Number(s.gstAmount ?? 0);
      const taxable = amount - gstAmount;
      // What the bill printed. Older rows carry no rate of their own, so they
      // fall back to the saree's list price and then to the amount itself —
      // which simply shows no discount, as those reprints always have.
      const rate =
        s.originalPrice !== null ? Number(s.originalPrice) : (detail?.retailPrice ?? taxable);
      return {
        saleRef: s.saleRef,
        sareeId: s.sareeId,
        sareeType: detail?.sareeType ?? null,
        source: detail?.source ?? null,
        rate,
        discount: Math.max(0, rate - taxable),
        discountNote: s.discountNote,
        amount,
        gstAmount,
        payments: s.payments.length
          ? s.payments.map((p) => ({
              method: p.method,
              amount: Number(p.amount),
              reference: p.reference,
            }))
          : null,
      };
    });
    // Summed in paise: a GST bill's shares carry paise, and adding them as
    // floats leaves a bill reading ₹66,338.00000000001.
    const total = lines.reduce((sum, l) => sum + paise(l.amount), 0) / 100;
    const gstAmount = lines.reduce((sum, l) => sum + paise(l.gstAmount), 0) / 100;
    const discount = lines.reduce((sum, l) => sum + paise(l.discount), 0) / 100;
    return {
      billId: first.billId,
      // A bill is numbered after its first sale, as the printed bill is.
      billRef: first.saleRef,
      date: first.date,
      channel: first.channel,
      customer: {
        id: first.customer.id,
        name: first.customer.name,
        phone: first.customer.phone,
        address: first.customer.address,
      },
      soldBy: first.soldBy ? `${first.soldBy.firstName} ${first.soldBy.lastName}`.trim() : null,
      lines,
      sareeCount: lines.length,
      // Before any discount — the "Retail Total" the bill heads its summary
      // with — then what came off it, then what was actually paid.
      retailTotal: Math.round((total + discount) * 100) / 100,
      discount,
      total,
      gst:
        first.gstRate !== null
          ? {
              rate: Number(first.gstRate),
              amount: gstAmount,
              customerGstin: first.customerGstin,
              sellerGstin: first.sellerGstin,
            }
          : null,
      paymentMethod: first.paymentMethod,
      paymentRef: first.paymentRef,
      payments: mergePaymentLegs(lines),
    };
  }

  /** The sales on a bill, found by bill id or by any saleRef on it. */
  private async billSales(id: string) {
    const onBill = await this.prisma.saleRecord.findMany({
      where: { billId: id },
      include: saleInclude,
      orderBy: { date: "asc" },
    });
    if (onBill.length > 0) return onBill;

    const sale = await this.prisma.saleRecord.findUnique({
      where: { saleRef: id },
      select: { billId: true },
    });
    if (!sale) return [];
    if (!sale.billId) {
      // A single-piece sale from before counter bills carried an id is a bill
      // of one.
      return this.prisma.saleRecord.findMany({ where: { saleRef: id }, include: saleInclude });
    }
    return this.prisma.saleRecord.findMany({
      where: { billId: sale.billId },
      include: saleInclude,
      orderBy: { date: "asc" },
    });
  }

  /**
   * Registers a wholesale return consignment whose pieces were never in the
   * system: each arrives with no barcode, so it is created from the operator's
   * description under the tag id they physically attached, and a return is
   * booked against it. The whole consignment is one transaction, so a
   * half-registered batch can never exist.
   *
   * The pieces land HELD, not in stock: Saree.status RETURNED, ReturnRecord
   * .restocked false and no InventoryRecord at all. Only
   * `sendReturnToInventory` below makes a returned piece sellable — that is the
   * explicit decision the shop makes after inspecting it.
   *
   * createReturn() handles the other case, where we sold the saree ourselves.
   */
  async registerReturnedSarees(dto: RegisterReturnedSareesDto) {
    const ids = dto.items.map((i) => i.sareeId?.trim()).filter((id): id is string => !!id);
    const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
    if (duplicate) {
      throw new BadRequestException(`Tag id ${duplicate} is used twice in this consignment.`);
    }
    if (ids.length) {
      const clash = await this.prisma.saree.findFirst({ where: { id: { in: ids } } });
      if (clash) {
        throw new ConflictException(
          `Saree ${clash.id} already exists — use a tag id that is not already in use.`,
        );
      }
    }

    const sourceName = dto.sourceName.trim();
    const prepared: {
      sareeId: string;
      returnRef: string;
      reason: string;
      sareeTypeCode?: string;
      item: RegisterReturnedSareeItemDto;
    }[] = [];

    for (const item of dto.items) {
      const tagId = item.sareeId?.trim();

      // Resolved up front and rejected when unknown rather than silently
      // dropped: the operator's description is the only record of this piece.
      // When there is no physical tag, the saree type is also what the
      // generated id is built from, so it stops being optional.
      let sareeTypeCode: string | undefined;
      const typed = item.sareeType?.trim();
      if (typed) {
        const sareeType = await this.prisma.sareeTypeRate.findFirst({
          where: {
            OR: [
              { code: { equals: typed, mode: "insensitive" } },
              { type: { equals: typed, mode: "insensitive" } },
            ],
          },
        });
        if (!sareeType) {
          throw new BadRequestException(
            `Saree type "${item.sareeType}" is not a configured saree type.`,
          );
        }
        sareeTypeCode = sareeType.code;
      } else if (!tagId) {
        throw new BadRequestException(
          "A saree with no tag id needs a saree type — it is used to generate an id.",
        );
      }

      // "<Vendor>-NNN" — this untracked path has no registered Customer to read
      // a type from, so it always reads as a business name, matching the
      // wholesale flow this registration form is built for.
      const returnRef = await this.idGenerator.nextNamed(
        "RET",
        businessSegment(sourceName, "Return"),
      );

      // No physical tag to read: mint a clean id of our own — "NR" (not in
      // records) plus the saree type and vendor, so it stays legible in
      // inventory even though nothing is stuck on the piece.
      const sareeId =
        tagId ??
        (await this.idGenerator.nextNamed(
          "SAREE_NR",
          `NR-${sareeTypeCode}-${businessSegment(sourceName, "Return")}`,
        ));

      const note = item.reasonNote?.trim();
      prepared.push({
        sareeId,
        returnRef,
        reason: note ? `${item.reason} — ${note}` : item.reason,
        sareeTypeCode,
        item,
      });
    }

    await this.prisma.$transaction(
      prepared.flatMap((p) => [
        this.prisma.saree.create({
          data: {
            id: p.sareeId,
            origin: SareeOrigin.EXTERNAL,
            sareeTypeCode: p.sareeTypeCode,
            weightG: p.item.weightG,
            costPrice: p.item.costPrice,
            color: p.item.color?.trim() || undefined,
            sourceName,
            // Held for inspection — not sellable until sent to inventory.
            status: SareeStatus.RETURNED,
          },
        }),
        this.prisma.returnRecord.create({
          data: {
            returnRef: p.returnRef,
            sareeId: p.sareeId,
            reason: p.reason,
            refundAmount: p.item.costPrice,
            restocked: false,
            photoUrl: p.item.photoUrl,
          },
        }),
      ]),
    );

    await this.auditLog.recordAction({
      actorId: dto.actorId,
      module: "SALES",
      action: `Registered wholesale return of ${prepared.length} saree(s) from ${sourceName} (${prepared.map((p) => p.returnRef).join(", ")})`,
      entityType: "ReturnRecord",
      entityId: prepared[0].returnRef,
      recordLabel: prepared[0].returnRef,
    });

    return Promise.all(prepared.map((p) => this.findOneReturn(p.returnRef)));
  }

  /** Single-piece wholesale return — the bulk path with one item. */
  async registerReturnedSaree(dto: RegisterReturnedSareeDto) {
    const [record] = await this.registerReturnedSarees({
      actorId: dto.actorId,
      sourceName: dto.sourceName,
      items: [
        {
          sareeId: dto.sareeId,
          reason: dto.reason,
          weightG: dto.weightG,
          costPrice: dto.costPrice,
          sareeType: dto.sareeType,
          color: dto.color,
          photoUrl: dto.photoUrl,
        },
      ],
    });
    return record;
  }

  /**
   * A wholesale buyer sending back part of a consignment we dispatched to them.
   *
   * This is the third return path, and it exists because the other two cannot
   * cover it. `createReturn` needs a SaleRecord, and a WHOLESALE dispatch does
   * not write one — dispatching is a goods movement, the invoice is raised
   * separately — so a dispatched saree is not "sold" as far as that method is
   * concerned. `registerReturnedSarees` is for pieces with no prior record at
   * all, and creates the Saree row itself, so it would collide on a saree we
   * already have. Here the saree exists and the dispatch is the proof of where
   * it went, so the DispatchRecord takes the place of the sale.
   *
   * Pieces land HELD, exactly like every other return: Saree.status RETURNED
   * and ReturnRecord.restocked false. `sendReturnToInventory` is still the only
   * thing that puts one back on the shelf.
   */
  async registerDispatchedReturns(dto: RegisterDispatchedReturnsDto) {
    const ids = dto.items.map((i) => i.sareeId.trim());
    const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
    if (duplicate) {
      throw new BadRequestException(`Saree ${duplicate} is listed twice on this return.`);
    }

    const dispatch = await this.prisma.dispatchRecord.findUnique({
      where: { id: dto.dispatchId },
      include: { sarees: true, customer: true },
    });
    if (!dispatch) {
      throw new NotFoundException(`Dispatch ${dto.dispatchId} not found`);
    }
    if (dispatch.type !== "WHOLESALE") {
      throw new BadRequestException(
        "Only a wholesale dispatch can be returned this way — a shop dispatch is our own stock moving between our own premises.",
      );
    }
    if (!dispatch.customer) {
      throw new BadRequestException(
        `Dispatch ${dto.dispatchId} has no wholesale customer on it, so there is nobody to credit the return to.`,
      );
    }

    const onDispatch = new Set(dispatch.sarees.map((s) => s.sareeId));
    const notOnDispatch = ids.filter((id) => !onDispatch.has(id));
    if (notOnDispatch.length > 0) {
      throw new BadRequestException(
        `Saree(s) were not on this dispatch: ${notOnDispatch.join(", ")}`,
      );
    }

    // A piece already sitting in the returns pile must not be returned twice.
    // An older return that has since been restocked is fine — the piece went
    // back out and has come back again.
    const openReturns = await this.prisma.returnRecord.findMany({
      where: { sareeId: { in: ids }, restocked: false },
      select: { sareeId: true, returnRef: true },
    });
    if (openReturns.length > 0) {
      throw new BadRequestException(
        `Already returned and awaiting a decision: ` +
          openReturns.map((r) => `${r.sareeId} (${r.returnRef})`).join(", "),
      );
    }

    // What the buyer is credited per piece, unless the operator overrode it.
    const pricePerSaree = dispatch.pricePerSaree != null ? Number(dispatch.pricePerSaree) : 0;

    const prepared: {
      sareeId: string;
      returnRef: string;
      reason: string;
      refundAmount: number;
      photoUrl?: string;
    }[] = [];
    for (const item of dto.items) {
      // "<Business>-NNN" — a wholesale buyer, so the ref reads as the business
      // name, matching how invoices and quotations are numbered for them.
      const returnRef = await this.idGenerator.nextNamed(
        "RET",
        businessSegment(dispatch.customer.name, "Return"),
      );
      const note = item.reasonNote?.trim();
      prepared.push({
        sareeId: item.sareeId.trim(),
        returnRef,
        reason: note ? `${item.reason} — ${note}` : item.reason,
        refundAmount: item.refundAmount ?? pricePerSaree,
        photoUrl: item.photoUrl,
      });
    }

    await this.prisma.$transaction(
      prepared.flatMap((p) => [
        this.prisma.returnRecord.create({
          data: {
            returnRef: p.returnRef,
            sareeId: p.sareeId,
            reason: p.reason,
            refundAmount: p.refundAmount,
            restocked: false,
            photoUrl: p.photoUrl,
          },
        }),
        this.prisma.saree.update({
          where: { id: p.sareeId },
          data: { status: SareeStatus.RETURNED },
        }),
      ]),
    );

    await this.auditLog.recordAction({
      actorId: dto.actorId,
      module: "SALES",
      action:
        `Recorded ${prepared.length} wholesale return(s) from ${dispatch.customer.name} ` +
        `off dispatch ${dispatch.invoiceNumber ?? dispatch.lrNumber ?? dispatch.id}`,
      entityType: "DispatchRecord",
      entityId: dispatch.id,
      recordLabel: dispatch.invoiceNumber ?? dispatch.lrNumber ?? dispatch.id,
    });

    return Promise.all(prepared.map((p) => this.findOneReturn(p.returnRef)));
  }

  /**
   * The one action that turns a held return into sellable stock: flips the
   * ReturnRecord to restocked, the Saree back to UNSOLD, and writes the
   * InventoryRecord that `InventoryService` reads as available shop stock.
   * Idempotent — sending an already-restocked return through again is a no-op
   * rather than an error, since two staff can press the button at once.
   */
  async sendReturnToInventory(returnRef: string, actorId?: string) {
    const record = await this.prisma.returnRecord.findUnique({
      where: { returnRef },
      include: { saree: true },
    });
    if (!record) {
      throw new NotFoundException(`Return ${returnRef} not found`);
    }
    if (record.restocked) {
      return this.findOneReturn(returnRef);
    }

    await this.prisma.$transaction([
      this.prisma.returnRecord.update({ where: { returnRef }, data: { restocked: true } }),
      this.prisma.saree.update({
        where: { id: record.sareeId },
        data: { status: SareeStatus.UNSOLD },
      }),
      // FINISHING_COMPLETE is what InventoryService treats as available stock;
      // rawType RETURN records how the piece entered.
      this.prisma.inventoryRecord.upsert({
        where: { sareeId: record.sareeId },
        create: { sareeId: record.sareeId, status: "FINISHING_COMPLETE", rawType: "RETURN" },
        update: { status: "FINISHING_COMPLETE", rawType: "RETURN" },
      }),
    ]);

    await this.auditLog.recordAction({
      actorId,
      module: "SALES",
      action: `Sent returned saree ${record.sareeId} (${returnRef}) into shop inventory`,
      entityType: "ReturnRecord",
      entityId: returnRef,
      recordLabel: returnRef,
    });

    await this.notifications.notifyRole(UserRole.ADMIN, "SHOP_RETURN_TO_INVENTORY", {
      returnRef,
      sareeId: record.sareeId,
    });

    return this.findOneReturn(returnRef);
  }

  async createReturn(dto: CreateReturnDto) {
    const saree = await this.prisma.saree.findUnique({ where: { id: dto.sareeId } });
    if (!saree) {
      throw new NotFoundException(`Saree ${dto.sareeId} not found`);
    }
    if (saree.status !== "RETAIL" && saree.status !== "WHOLESALE") {
      throw new BadRequestException(`Saree ${dto.sareeId} was not sold (status: ${saree.status})`);
    }

    // "RR-<Customer>-NNN" — the customer is whoever this saree's most recent
    // sale was to; SaleRecord.customerId is required, so a sold saree always
    // has one. Wholesale reads as the business name, retail as a first name,
    // mirroring how Quotation/Invoice/SaleRecord segments are chosen.
    const sale = await this.prisma.saleRecord.findFirst({
      where: { sareeId: dto.sareeId },
      orderBy: { date: "desc" },
      include: { customer: true },
    });
    if (!sale) {
      throw new NotFoundException(
        `No sale record found for saree ${dto.sareeId} — cannot determine the returning customer`,
      );
    }
    const segment =
      sale.customer.type === "WHOLESALE"
        ? businessSegment(sale.customer.name, "Return")
        : nameSegment(sale.customer.name, "Return");
    const returnRef = await this.idGenerator.nextNamed("RET", segment);
    const restocked = dto.restocked ?? false;

    await this.prisma.$transaction([
      this.prisma.returnRecord.create({
        data: {
          returnRef,
          sareeId: dto.sareeId,
          reason: dto.reason,
          refundAmount: dto.refundAmount,
          restocked,
          photoUrl: dto.photoUrl,
        },
      }),
      this.prisma.saree.update({
        where: { id: dto.sareeId },
        data: { status: restocked ? "UNSOLD" : "RETURNED" },
      }),
      // Only a restock puts it back in the shop-stock browse list — an
      // unrestocked return (e.g. damaged) stays out of InventoryService.findAll().
      // Upsert, not update: a saree sold before InventoryRecord tracking
      // existed (or one whose record was never created) has no row yet.
      ...(restocked
        ? [
            this.prisma.inventoryRecord.upsert({
              where: { sareeId: dto.sareeId },
              create: { sareeId: dto.sareeId, status: "FINISHING_COMPLETE", rawType: "RETURN" },
              update: { status: "FINISHING_COMPLETE" },
            }),
          ]
        : []),
    ]);

    await this.auditLog.recordAction({
      actorId: dto.actorId,
      module: "SALES",
      action: `Recorded return ${returnRef} of saree ${dto.sareeId}`,
      entityType: "ReturnRecord",
      entityId: returnRef,
      recordLabel: returnRef,
    });

    await this.notifications.notifyRole(UserRole.ADMIN, "SHOP_SALE_RETURNED", {
      returnRef,
      sareeId: dto.sareeId,
      customerName: sale.customer.name,
      reason: dto.reason ?? null,
      refundAmount: dto.refundAmount ? Number(dto.refundAmount) : null,
      restocked,
    });

    return this.findOneReturn(returnRef);
  }

  /**
   * Every returned saree with enough detail for the shop to act on it: which
   * bucket it belongs in (a piece we sold and took back vs. a wholesale
   * consignment sent back to us), who it came from, what it looks like, and
   * whether it has been sent into sellable stock yet.
   *
   * The shop's Inventory screen reads this to show returns as their own
   * categorised stock, separate from dispatched stock, with the
   * "send to inventory" action attached to the ones still held.
   */
  /**
   * @param limit Newest N returns. Omitted, every return ever recorded is
   *   returned — which is what the shop screens used to ask for unconditionally.
   */
  async listReturnStock(limit?: number): Promise<ReturnStockItem[]> {
    const returns = await this.prisma.returnRecord.findMany({
      orderBy: { createdAt: "desc" },
      ...(limit ? { take: limit } : {}),
      include: { saree: { include: { sareeType: true } } },
    });
    if (returns.length === 0) {
      return [];
    }

    // A retail return is one where we have the original sale; a wholesale
    // return is a piece registered by hand with no sale behind it.
    const sales = await this.prisma.saleRecord.findMany({
      where: { sareeId: { in: returns.map((r) => r.sareeId) } },
      orderBy: { date: "desc" },
      include: { customer: { select: { name: true } } },
    });
    const saleBySaree = new Map<string, (typeof sales)[number]>();
    for (const sale of sales) {
      if (!saleBySaree.has(sale.sareeId)) saleBySaree.set(sale.sareeId, sale);
    }

    // A piece returned off a WHOLESALE dispatch has no sale behind it — the
    // dispatch is what says who had it. Without this the buyer's name came out
    // as "—" for every such return, since Saree.sourceName is only set on the
    // hand-registered (untracked) path.
    const wholesaleDispatches = await this.prisma.dispatchSaree.findMany({
      where: {
        sareeId: { in: returns.map((r) => r.sareeId) },
        dispatch: { type: "WHOLESALE" },
      },
      orderBy: { dispatch: { dispatchDate: "desc" } },
      include: { dispatch: { include: { customer: { select: { name: true } } } } },
    });
    const buyerBySaree = new Map<string, string>();
    for (const d of wholesaleDispatches) {
      const name = d.dispatch.customer?.name;
      if (name && !buyerBySaree.has(d.sareeId)) buyerBySaree.set(d.sareeId, name);
    }

    return returns.map((r): ReturnStockItem => {
      const sale = saleBySaree.get(r.sareeId) ?? null;
      const saree = r.saree;
      return {
        returnRef: r.returnRef,
        sareeId: r.sareeId,
        category: sale ? "retail" : "wholesale",
        returnDate: r.createdAt.toISOString(),
        reason: r.reason,
        refundAmount: r.refundAmount != null ? Number(r.refundAmount) : null,
        photoUrl: r.photoUrl,
        inInventory: r.restocked,
        source: sale?.customer?.name ?? saree.sourceName ?? buyerBySaree.get(r.sareeId) ?? null,
        saleRef: sale?.saleRef ?? null,
        saleDate: sale?.date.toISOString() ?? null,
        designCode: saree.designCode,
        sareeTypeCode: saree.sareeTypeCode,
        sareeTypeLabel: saree.sareeType ? saree.sareeType.type : null,
        color: saree.color,
        weightG: saree.weightG != null ? Number(saree.weightG) : null,
        costPrice: saree.costPrice != null ? Number(saree.costPrice) : null,
        retailPrice: saree.sareeType ? Number(saree.sareeType.retailPrice) : null,
      };
    });
  }

  async findAllReturns(
    query: ListReturnQueryDto,
  ): Promise<PaginatedResult<Prisma.ReturnRecordGetPayload<{ include: typeof returnInclude }>>> {
    const [items, total] = await Promise.all([
      this.prisma.returnRecord.findMany({
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        orderBy: { createdAt: "desc" },
        include: returnInclude,
      }),
      this.prisma.returnRecord.count(),
    ]);

    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  async findOneReturn(returnRef: string) {
    const record = await this.prisma.returnRecord.findUnique({
      where: { returnRef },
      include: returnInclude,
    });
    if (!record) {
      throw new NotFoundException(`Return ${returnRef} not found`);
    }
    return record;
  }
}
