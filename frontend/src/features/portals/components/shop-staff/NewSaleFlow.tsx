import { useState, useMemo, useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customersApi } from "../../../../shared/api/customers";
import { Check } from "lucide-react";
import { useRatesPricing } from "@/features/pricing";
import { useResponsive } from "../../../../hooks/useResponsive";
import { C, F, Card, Chip, ShopDesktopHero, SILK_BG } from "./theme";
import {
  Stepper,
  StepHeader,
  StepBody,
  FlowActions,
  SummaryPanel,
  ConsequenceNote,
  ACCENT_SALE,
  type FlowStep,
  type SummaryRow,
} from "./flow-kit";
import { NewSaleBillModal } from "./NewSaleBillModal";
import { NewSaleSuccessView } from "./NewSaleSuccessView";
import { SalePaymentPicker } from "./SalePaymentPicker";
import { checkSplit, deductRecorded, type SplitDraftRow } from "./splitPaymentDraft";
import { CustomerSelectStep, Customer, isPhoneEntryComplete } from "./CustomerSelectStep";
import { ScanSareeStep } from "./ScanSareeStep";
import {
  cartTotal,
  cartOriginalTotal,
  applyDiscount,
  discountLabel,
  billDiscountAmount,
  billDiscountLabel,
  allocateBillDiscount,
  allocateByWeight,
  gstBreakdown,
  gstIssue,
  normalizeGstin,
  toBillGst,
  snapshotBill,
  mergeIntoCart,
  duplicateSareeIds,
  dedupeCart,
  sameSareeKey,
  NO_BILL_DISCOUNT,
  NO_GST,
  type SaleLine,
  type DiscountMode,
  type BillDiscount,
  type BillGst,
  type GstBreakdown,
  type RecordedLine,
  type BillSnapshot,
} from "./sale-cart";
import { ApiError, isRetryable } from "../../../../shared/api/client";
import { scanApi } from "../../../../shared/api/scan";
import {
  salesApi,
  type CreateSalePayload,
  type BackendSaleRecord,
} from "../../../../shared/api/sales";
import { Button } from "../../../../shared/ui/primitives";
import { rupees, formatMoney, formatMoneyExact } from "@/lib/domain/money";
import {
  allocateLegs,
  legsShortfall,
  legsSummary,
  paymentMethodLabel,
  SPLIT_PAYMENT,
  type CounterPaymentMethod,
  type PaymentLeg,
} from "@/lib/domain/salePayment";

/**
 * Writes one saree's sale, sending it again when the connection failed rather
 * than the server. Safe to repeat because the write is idempotent per bill:
 * a request the server committed before its answer was lost comes back as
 * that same sale (see SalesService.createSale). This is what carries a bill
 * over the shop's Wi-Fi dropping to mobile data mid-checkout, instead of
 * leaving the sarees that were in flight off the bill.
 */
async function createSaleResilient(
  payload: CreateSalePayload,
  attempts = 3
): Promise<BackendSaleRecord> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await salesApi.create(payload);
    } catch (err) {
      if (attempt >= attempts || !isRetryable(err)) throw err;
      // Long enough for a network hand-over to finish settling.
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

export function NewSaleFlow() {
  const { isMobile, isTablet } = useResponsive();
  const { getSareeTypeByCode } = useRatesPricing();
  const [step, setStep] = useState<1 | 2 | 3 | 4 | "success">(1);
  const [manualId, setManualId] = useState("");
  const [payment, setPayment] = useState<CounterPaymentMethod | null>(null);
  const [payRef, setPayRef] = useState("");
  // A bill paid with more than one method — part cash, part UPI. `splitRows`
  // is the operator's entry: which methods, and how much of the bill each.
  const [splitPay, setSplitPay] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitDraftRow[]>([]);
  const [phone, setPhone] = useState("");
  const [custName, setCustName] = useState("");
  const [custAddress, setCustAddress] = useState("");
  const [showBill, setShowBill] = useState(false);
  const [custSearch, setCustSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isEditingCustomer, setIsEditingCustomer] = useState(false);
  const [showCustomerList, setShowCustomerList] = useState(false);
  const [isNewCustomer, setIsNewCustomer] = useState(false);

  // A counter sale is a basket, not a single piece — the customer can walk up
  // with several sarees and they all go on one bill.
  const [cart, setCart] = useState<SaleLine[]>([]);
  // A discount on the whole bill, on top of any per-saree discounts.
  const [billDiscount, setBillDiscount] = useState<BillDiscount>(NO_BILL_DISCOUNT);
  // Optional GST on the whole bill, added on top after every discount.
  const [gst, setGst] = useState<BillGst>(NO_GST);
  // The shop's GSTIN as the server recorded it on the sale (copied from the
  // retail firm) — printed on the bill's letterhead when GST was charged.
  const [sellerGstin, setSellerGstin] = useState<string | undefined>(undefined);
  const [scanError, setScanError] = useState<string | null>(null);
  const [showSareeList, setShowSareeList] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // The backend writes one SaleRecord per saree, so a basket comes back as
  // several refs. The success screen needs all of them: they name the bill
  // the WhatsApp send re-reads its figures from.
  const [saleRefs, setSaleRefs] = useState<string[]>([]);
  // The bill as recorded, printed in place of the basket. A connection that
  // drops mid-checkout records the sarees that did go through and takes them
  // out of the basket, so the basket on its own is no longer the bill —
  // printing it would hand the customer a bill missing exactly those pieces.
  const [billSnapshot, setBillSnapshot] = useState<BillSnapshot | null>(null);

  // retail total → less per-saree discounts = subtotal → less bill discount
  // = taxable → plus GST (when charged) = total
  const originalTotal = cartOriginalTotal(cart);
  const subtotal = cartTotal(cart);
  const billOff = billDiscountAmount(subtotal, billDiscount);
  const taxable = subtotal - billOff;
  const tax = gstBreakdown(taxable, gst);
  const total = tax ? tax.total : taxable;
  const lineDiscount = originalTotal - subtotal;
  // GST is a tax on top, not a mark-up — the saving is measured before it.
  const priceDiscount = originalTotal - taxable;
  const billGst = tax ? toBillGst(tax, gst.gstin, sellerGstin) : undefined;
  const fmtPrice = (n: number) => formatMoney(rupees(n));

  // How the bill is being paid, as legs — one for a single method, one per
  // method on a split. `paymentProblem` says why the payment step can't be
  // left yet (nothing chosen, or a split that doesn't add up to the total).
  const split = splitPay ? checkSplit(splitRows, total) : null;
  const payLegs: PaymentLeg[] = split
    ? split.legs
    : payment
      ? [{ method: payment, amount: total, reference: payRef.trim() || null }]
      : [];
  const paymentProblem = split
    ? split.problem
    : payment
      ? null
      : "Choose a payment method to continue";
  const payMethodsText = payLegs.map((l) => paymentMethodLabel(l.method)).join(" + ");

  /** Turning split on starts from the method already picked; off keeps the first. */
  const handleSplitChange = (on: boolean) => {
    if (on) {
      setSplitRows(payment ? [{ method: payment, amount: "", reference: payRef }] : []);
    } else {
      const first = splitRows[0];
      if (first) {
        setPayment(first.method);
        setPayRef(first.reference);
      }
      setSplitRows([]);
    }
    setSplitPay(on);
  };

  const queryClient = useQueryClient();

  const { data: customersRes, isLoading: customersLoading } = useQuery({
    queryKey: ["customers-list-newsale", "RETAIL"],
    // Counter sales are always to a retail customer — wholesale accounts are
    // handled through Bulk Orders, not this flow.
    queryFn: () => customersApi.list(100, "RETAIL"),
  });

  const prevCustomers: Customer[] = useMemo(() => {
    return (customersRes?.items ?? []).map((c) => {
      const parts = c.name.split(" ").filter(Boolean);
      const initials =
        parts.length >= 2
          ? `${parts[0]![0]}${parts[1]![0]}`.toUpperCase()
          : c.name.slice(0, 2).toUpperCase();
      return {
        id: c.id,
        name: c.name,
        phone: c.phone ?? "",
        purchases: c.totalPurchases,
        total: formatMoney(rupees(c.totalSpend)),
        lastPurchase: new Date(c.lastPurchaseDate ?? c.createdAt).toLocaleDateString("en-IN", {
          month: "short",
          day: "numeric",
        }),
        initials,
      };
    });
  }, [customersRes]);

  const filteredCustomers =
    custSearch.length >= 2
      ? prevCustomers.filter(
          (c) =>
            c.phone.replace(/\s/g, "").includes(custSearch.replace(/\s/g, "")) ||
            c.name.toLowerCase().includes(custSearch.toLowerCase())
        )
      : prevCustomers;

  // The stock picker is the admin All Sarees table (see ScanSareeStep), fed
  // by the SalesContext / FinishingContext queries plus the money-free
  // production catalog. After a sale every one of those that can report a
  // saree as sold is refetched, so the picker and the Inventory tab agree
  // with the bill that was just raised.
  const refreshStock = () => {
    for (const queryKey of [
      ["shop-stock"],
      ["inventory", "production-catalog"],
      ["backend-inventory-list"],
      ["backend-sales-list"],
    ])
      void queryClient.invalidateQueries({ queryKey });
  };

  /**
   * Resolves one saree id to a basket line. Returns an error string instead of
   * throwing so a bulk add can report every rejected piece at once rather than
   * dying on the first one.
   */
  const resolveLine = async (rawId: string, existing: SaleLine[]): Promise<SaleLine | string> => {
    const id = rawId.trim();
    if (!id) return "Enter a saree ID to look it up, or scan its barcode with the camera.";
    if (existing.some((l) => l.id.toLowerCase() === id.toLowerCase())) {
      return `${id} is already on this sale.`;
    }
    try {
      const result = await scanApi.lookup(id);
      // A scanned/typed ID can belong to any saree ever produced — reject
      // anything not actually sellable (QC not passed, already dispatched,
      // already sold, or flagged for damage review) instead of letting
      // staff proceed to sell it again. Not gated on finishing — a saree
      // counts as in-stock the moment QC passes.
      if (result.saleEligibility !== "PASSED") {
        const reason =
          result.saleEligibility === "WHOLESALE_DISPATCHED"
            ? "already dispatched to a wholesale customer"
            : result.saleEligibility === "SOLD"
              ? "already sold"
              : // A purchased piece sent back on a debit note also comes
                // through as DAMAGED_REVIEW_NEEDED — say what really happened.
                result.inventoryStatus === "RETURNED_TO_SUPPLIER"
                ? "already returned to the supplier"
                : result.saleEligibility === "DAMAGED_REVIEW_NEEDED"
                  ? "flagged for damage review"
                  : "has not passed QC yet";
        return `Saree ${id} is ${reason} — it can't be sold from the counter.`;
      }
      const typeCode = result.sareeType?.code ?? "";
      // The price Worker Staff entered for THIS specific saree at receipt
      // takes priority over the saree type's shared rate — falls back to
      // the type rate for a saree received before that field existed.
      const price = result.sellingPrice ?? Number(getSareeTypeByCode(typeCode)?.retail ?? 0);
      return {
        id: result.sareeId,
        batchId: result.batchId ?? "",
        design: result.design?.code ?? "—",
        name: result.design?.name ?? result.sareeType?.type ?? "—",
        // Same "CODE · Name" order the Inventory table uses, so a saree reads
        // identically whether it is being checked in stock or sold.
        // External pieces carry a type name but no ST- code — never print "null".
        type: [result.sareeType?.code, result.sareeType?.type].filter(Boolean).join(" · ") || "—",
        typeCode,
        weight: result.weight != null ? `${result.weight}g` : "—",
        weaver: result.weaver
          ? `${result.weaver.name}${result.weaver.loomNumber != null ? ` · Loom ${result.weaver.loomNumber}` : ""}`
          : result.factoryLoom
            ? `Factory Loom ${result.factoryLoom.code ?? result.factoryLoom.loomNumber}`
            : "—",
        originalPrice: price,
        discountMode: "amount",
        discountValue: 0,
        soldPrice: price,
        source:
          result.origin === "external"
            ? result.supplier
              ? {
                  kind: "external",
                  name: result.supplier.name,
                  detail: result.invoiceNumber ? `Invoice ${result.invoiceNumber}` : undefined,
                }
              : undefined
            : result.weaver
              ? {
                  kind: "weaver",
                  name: result.weaver.name,
                  detail:
                    result.weaver.loomNumber != null
                      ? `Loom ${result.weaver.loomNumber}`
                      : undefined,
                }
              : result.factoryLoom
                ? {
                    kind: "factory",
                    name: `Factory Loom ${result.factoryLoom.code ?? result.factoryLoom.loomNumber}`,
                  }
                : undefined,
      };
    } catch (err) {
      return err instanceof ApiError ? err.message : `Could not find saree ${id}.`;
    }
  };

  // The basket as of the latest render — read after an await, where `cart`
  // from the closure is the basket as it was when the scan started.
  const cartRef = useRef(cart);
  cartRef.current = cart;
  // Ids being looked up right now. A camera reading one barcode twice, a
  // double tap or Enter + the Add button all start a second lookup of the
  // same piece before the first has landed on the basket.
  const lookingUp = useRef(new Set<string>());

  /** Puts resolved sarees on the basket, never the same piece twice. */
  const addToCart = (lines: SaleLine[]): string[] => {
    const { lines: next, duplicates } = mergeIntoCart(cartRef.current, lines);
    cartRef.current = next;
    // Merged again inside the updater, so even an update queued alongside
    // this one can never leave a saree on the basket twice.
    setCart((prev) => mergeIntoCart(prev, lines).lines);
    return duplicates;
  };

  /** Scan/type path — one saree at a time, and the field clears for the next. */
  const handleScan = async (overrideId?: string) => {
    setScanError(null);
    const raw = overrideId ?? manualId;
    const key = sameSareeKey(raw);
    if (key && lookingUp.current.has(key)) return; // the first scan is already adding it
    if (key) lookingUp.current.add(key);
    try {
      const line = await resolveLine(raw, cartRef.current);
      if (typeof line === "string") {
        setScanError(line);
        return;
      }
      const [dup] = addToCart([line]);
      if (dup) setScanError(`${dup} is already on this sale.`);
      setManualId("");
    } finally {
      if (key) lookingUp.current.delete(key);
    }
  };

  /** Stock-table path — every ticked saree is added in one pass. */
  const handleAddSarees = async (ids: string[]) => {
    setScanError(null);
    const added: SaleLine[] = [];
    const errors: string[] = [];
    const claimed: string[] = [];
    try {
      for (const id of ids) {
        const key = sameSareeKey(id);
        if (key && lookingUp.current.has(key)) continue;
        if (key) {
          lookingUp.current.add(key);
          claimed.push(key);
        }
        const line = await resolveLine(id, [...cartRef.current, ...added]);
        if (typeof line === "string") errors.push(line);
        else added.push(line);
      }
    } finally {
      for (const key of claimed) lookingUp.current.delete(key);
    }
    if (added.length > 0) {
      for (const dup of addToCart(added)) errors.push(`${dup} is already on this sale.`);
    }
    if (errors.length > 0) setScanError(errors.join(" "));
  };

  const removeLine = (id: string) => setCart((prev) => prev.filter((l) => l.id !== id));

  const setLineDiscount = (id: string, mode: DiscountMode, value: number) =>
    setCart((prev) => prev.map((l) => (l.id === id ? applyDiscount(l, mode, value) : l)));

  const handleSelectCustomer = (cust: Customer) => {
    setSelectedCustomer(cust);
    setCustName(cust.name);
    setPhone(cust.phone);
    setCustSearch(cust.name);
    setShowCustomerList(false);
    setIsEditingCustomer(false);
    setIsNewCustomer(false);
  };

  // Opened from a customer's record page with "Record New Sale" — start on the
  // saree step with that customer already attached, instead of making the
  // operator find them again in the search list.
  const location = useLocation();
  const preselectId = (location.state as { customerId?: string } | null)?.customerId ?? null;
  const preselectApplied = useRef(false);

  const { data: preselectCustomer } = useQuery({
    queryKey: ["customers-find-newsale", preselectId],
    queryFn: () => customersApi.findOne(preselectId!),
    enabled: !!preselectId,
  });

  useEffect(() => {
    if (!preselectCustomer || preselectApplied.current) return;
    preselectApplied.current = true;
    handleSelectCustomer({
      id: preselectCustomer.id,
      name: preselectCustomer.name,
      phone: preselectCustomer.phone ?? "",
      purchases: preselectCustomer.totalPurchases ?? 0,
      total: formatMoney(rupees(Number(preselectCustomer.totalSpend ?? 0))),
      lastPurchase: new Date(
        preselectCustomer.lastPurchaseDate ?? preselectCustomer.createdAt
      ).toLocaleDateString("en-IN", { month: "short", day: "numeric" }),
      initials: preselectCustomer.name,
    });
    setCustAddress(preselectCustomer.address ?? "");
    setStep(2);
  }, [preselectCustomer]);

  const handleAddNew = () => {
    setSelectedCustomer(null);
    setIsEditingCustomer(false);
    setIsNewCustomer(true);
    setShowCustomerList(false);
    setCustName("");
    setPhone("");
    setCustAddress("");
    setCustSearch("");
  };

  // One id per bill, sent with every saree on it so the admin feed gets a
  // single notification for the bill. Kept across a retry after a partial
  // failure, so the sarees that go through second time join the same one.
  const billId = useRef<string | null>(null);

  // The Customer record created for a new walk-in on this sale. Kept across a
  // retry, so confirming again after a failed saree reuses it instead of
  // adding the same person a second time. `key` is the name and phone it was
  // created with — editing either one means a different customer.
  const createdCustomer = useRef<{ key: string; id: string } | null>(null);

  // Every saree recorded against this bill so far, kept across a retry after
  // a partial failure so the bill prints complete rather than showing only
  // whatever went through on the last attempt.
  const recordedLines = useRef<RecordedLine[]>([]);
  // The bill discount as it was labelled on the first attempt — a later
  // attempt only carries whatever the recorded sarees left of it.
  const recordedNote = useRef<string | undefined>(undefined);
  // The shop's own GSTIN, as the first recorded saree reported it.
  const recordedSeller = useRef<string | undefined>(undefined);

  const resetSale = () => {
    // The stock reload held back while the last bill was sent (see the
    // confirm step) — the next sale's picker must not offer what just sold.
    refreshStock();
    billId.current = null;
    createdCustomer.current = null;
    recordedLines.current = [];
    recordedNote.current = undefined;
    recordedSeller.current = undefined;
    setBillSnapshot(null);
    setStep(1);
    setCart([]);
    setBillDiscount(NO_BILL_DISCOUNT);
    setGst(NO_GST);
    setSellerGstin(undefined);
    setManualId("");
    setPayment(null);
    setPayRef("");
    setSplitPay(false);
    setSplitRows([]);
    setPhone("");
    setCustName("");
    setCustAddress("");
    setCustSearch("");
    setSelectedCustomer(null);
    setIsEditingCustomer(false);
    setIsNewCustomer(false);
    setShowCustomerList(false);
    setShowSareeList(false);
    setScanError(null);
    setSubmitError(null);
    setSaleRefs([]);
  };

  const canProceedStep1 =
    isPhoneEntryComplete(phone) &&
    (selectedCustomer !== null || (isNewCustomer && custName.trim() !== ""));

  if (showBill) {
    return (
      <NewSaleBillModal
        lines={billSnapshot?.lines ?? cart}
        custName={custName}
        phone={phone}
        custAddress={custAddress}
        payments={billSnapshot?.payments ?? payLegs}
        total={billSnapshot?.total ?? total}
        billDiscount={
          billSnapshot
            ? billSnapshot.billDiscount
            : billOff
              ? { amount: billOff, note: billDiscountLabel(billDiscount) }
              : undefined
        }
        gst={billSnapshot?.gst ?? billGst}
        billRef={saleRefs[0]}
        saleRefs={saleRefs}
        isMobile={isMobile}
        isTablet={isTablet}
        onClose={() => setShowBill(false)}
      />
    );
  }

  if (step === "success") {
    return (
      <NewSaleSuccessView
        lines={billSnapshot?.lines ?? cart}
        custName={custName}
        phone={phone}
        payments={billSnapshot?.payments ?? payLegs}
        total={billSnapshot?.total ?? total}
        billDiscount={
          billSnapshot
            ? billSnapshot.billDiscount
            : billOff
              ? { amount: billOff, note: billDiscountLabel(billDiscount) }
              : undefined
        }
        gst={billSnapshot?.gst ?? billGst}
        saleRefs={saleRefs}
        billId={billId.current ?? undefined}
        fmtPrice={fmtPrice}
        onShowBill={() => setShowBill(true)}
        onResetSale={resetSale}
        onSendSettled={refreshStock}
      />
    );
  }

  // Each completed step reads back what was chosen, so the operator never has
  // to step backwards just to remember who the customer was.
  const steps: FlowStep[] = [
    { label: "Customer", summary: selectedCustomer?.name ?? (custName.trim() || undefined) },
    {
      label: "Sarees & price",
      summary:
        cart.length === 1 ? cart[0]!.id : cart.length > 1 ? `${cart.length} sarees` : undefined,
    },
    {
      label: "Payment",
      summary: !paymentProblem ? `${payMethodsText} · ${fmtPrice(total)}` : undefined,
    },
    { label: "Confirm" },
  ];

  return (
    <div>
      {/* On mobile this flow is the whole screen and needs its own hero. On
          desktop it sits inside a card that already sits under the page hero,
          so a second one was pure duplication — that was the stray dark block
          inside the white card. */}
      {isMobile && (
        <ShopDesktopHero
          bp="tablet"
          breadcrumb="SINCE 1999 · SHOP STAFF PORTAL · NEW SALE"
          titleMain="New Retail Sale"
          titleSub="& Record at Counter"
          description="Scan the saree barcode, record the payment method, enter customer details, and generate a bill — all in one flow."
          pills={[
            { text: "4-Step Process" },
            { text: "Auto Bill Generation" },
            { text: "Customer Auto-Fill" },
          ]}
          bgUrl={SILK_BG}
        />
      )}

      <Stepper
        steps={steps}
        current={step as number}
        accent={ACCENT_SALE}
        onJump={(n) => setStep(n as 1 | 2 | 3 | 4)}
      />

      {/* ── Step 1 — Customer Details ── */}
      {step === 1 && (
        <CustomerSelectStep
          custSearch={custSearch}
          setCustSearch={setCustSearch}
          showCustomerList={showCustomerList}
          setShowCustomerList={setShowCustomerList}
          selectedCustomer={selectedCustomer}
          setSelectedCustomer={setSelectedCustomer}
          filteredCustomers={filteredCustomers}
          customersLoading={customersLoading}
          isEditingCustomer={isEditingCustomer}
          setIsEditingCustomer={setIsEditingCustomer}
          isNewCustomer={isNewCustomer}
          setIsNewCustomer={setIsNewCustomer}
          custName={custName}
          setCustName={setCustName}
          phone={phone}
          setPhone={setPhone}
          custAddress={custAddress}
          setCustAddress={setCustAddress}
          isMobile={isMobile}
          handleSelectCustomer={handleSelectCustomer}
          handleAddNew={handleAddNew}
          canProceedStep1={canProceedStep1}
          onNext={() => setStep(2)}
        />
      )}

      {/* ── Step 2 — Scan Saree ── */}
      {step === 2 && (
        <ScanSareeStep
          cart={cart}
          manualId={manualId}
          setManualId={setManualId}
          isMobile={isMobile}
          handleScan={handleScan}
          handleAddSarees={handleAddSarees}
          removeLine={removeLine}
          setLineDiscount={setLineDiscount}
          billDiscount={billDiscount}
          setBillDiscount={setBillDiscount}
          gst={gst}
          setGst={setGst}
          scanError={scanError}
          showSareeList={showSareeList}
          setShowSareeList={setShowSareeList}
          onBack={() => setStep(1)}
          onNext={() => setStep(3)}
        />
      )}

      {/* ── Step 3 — Payment ── */}
      {step === 3 && (
        <>
          <StepBody>
            <StepHeader
              title="Payment"
              subtitle="Confirm what the customer owes, then record how they are paying it."
            />

            {/* Amount due — read-only. Prices were set on the previous step,
                where the sarees were picked; repeating the editors here gave
                two places to change one number. "Edit prices" jumps back. */}
            <Card style={{ marginBottom: 22, overflow: "hidden" }}>
              <div style={{ height: 4, background: C.burg }} />
              <div
                style={{
                  padding: "10px 16px",
                  borderBottom: `1px solid ${C.bdr}`,
                  background: "rgba(110,15,45,0.03)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  flexWrap: "wrap" as const,
                }}
              >
                <span
                  style={{
                    fontFamily: F.m,
                    fontSize: 12,
                    letterSpacing: 1.5,
                    color: C.muted,
                    textTransform: "uppercase" as const,
                  }}
                >
                  {cart.length} saree{cart.length !== 1 ? "s" : ""} · amount due
                </span>
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => setStep(2)}
                  className="p-0 text-xs underline text-[#69635E]"
                >
                  Edit prices
                </Button>
              </div>

              {cart.map((l, i) => (
                <div
                  key={l.id}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "12px 16px",
                    borderBottom: i < cart.length - 1 ? `1px solid ${C.bdr}` : "none",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontFamily: F.m, fontWeight: 700, fontSize: 13, color: C.burg }}>
                      {l.id}
                    </div>
                    <div style={{ fontFamily: F.u, fontSize: 12, color: C.muted, marginTop: 2 }}>
                      {l.type !== "—" ? l.type : l.name}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" as const, flexShrink: 0 }}>
                    <div
                      style={{
                        fontFamily: F.u,
                        fontWeight: 600,
                        fontSize: 15,
                        color: C.text,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {fmtPrice(l.soldPrice)}
                    </div>
                    {l.soldPrice !== l.originalPrice && (
                      <div
                        style={{
                          fontFamily: F.u,
                          fontSize: 12,
                          color: C.muted,
                          textDecoration: "line-through",
                          marginTop: 2,
                        }}
                      >
                        {fmtPrice(l.originalPrice)}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              <div
                style={{
                  padding: "14px 16px",
                  borderTop: `1px solid ${C.bdr}`,
                  background: "rgba(110,15,45,0.03)",
                }}
              >
                <BillBreakdown
                  originalTotal={originalTotal}
                  lineDiscount={lineDiscount}
                  subtotal={subtotal}
                  billOff={billOff}
                  billNote={billDiscountLabel(billDiscount)}
                  tax={tax}
                  fmtPrice={fmtPrice}
                />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                  }}
                >
                  <span style={{ fontFamily: F.u, fontWeight: 600, fontSize: 15, color: C.text }}>
                    Total payable
                  </span>
                  <span
                    style={{
                      fontFamily: F.u,
                      fontWeight: 600,
                      fontSize: 28,
                      color: C.burg,
                      letterSpacing: "-0.02em",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {fmtPrice(total)}
                  </span>
                </div>
              </div>
            </Card>

            <SalePaymentPicker
              total={total}
              isMobile={isMobile}
              split={splitPay}
              onSplitChange={handleSplitChange}
              payment={payment}
              onPaymentChange={setPayment}
              payRef={payRef}
              onPayRefChange={setPayRef}
              rows={splitRows}
              onRowsChange={setSplitRows}
            />
          </StepBody>

          <FlowActions
            accent={ACCENT_SALE}
            onBack={() => setStep(2)}
            primaryLabel={`Next — Confirm ${fmtPrice(total)}`}
            onPrimary={() => setStep(4)}
            primaryDisabled={!!paymentProblem}
            hint={paymentProblem ?? undefined}
          />
        </>
      )}

      {/* ── Step 4 — Confirm Sale ── */}
      {step === 4 && (
        <>
          <StepBody>
            <StepHeader
              title="Review & confirm"
              subtitle="Check every line before generating the bill — a recorded sale can only be undone with a return."
            />
            <SummaryPanel
              title="Sale summary"
              accent={ACCENT_SALE}
              rows={
                [
                  { label: "Customer", value: custName || selectedCustomer?.name || "—" },
                  { label: "Phone", value: phone ? `+91 ${phone}` : "—", mono: true },
                  ...(custAddress.trim() ? [{ label: "Address", value: custAddress.trim() }] : []),
                  { label: "Sarees", value: `${cart.length} piece${cart.length !== 1 ? "s" : ""}` },
                  ...(split
                    ? [
                        { label: "Payment method", value: "Split payment" },
                        // One row per method: what it covers, and its reference.
                        ...payLegs.map((l) => ({
                          label: `Paid by ${paymentMethodLabel(l.method)}`,
                          value: `${formatMoneyExact(rupees(l.amount))}${l.reference ? ` · ${l.reference}` : ""}`,
                          mono: true,
                        })),
                      ]
                    : [
                        {
                          label: "Payment method",
                          value: payment ? payment.toUpperCase() : "—",
                          mono: true,
                        },
                        ...(payment && payRef.trim()
                          ? [
                              {
                                label: payment === "upi" ? "UPI reference" : "Card ending",
                                value: payRef.trim(),
                                mono: true,
                              },
                            ]
                          : []),
                      ]),
                  {
                    label: "GST",
                    value: tax ? `${tax.rate}% · ${fmtPrice(tax.gst)}` : "Not applied",
                    mono: !!tax,
                  },
                  ...(tax && gst.gstin.trim()
                    ? [{ label: "Customer GSTIN", value: normalizeGstin(gst.gstin), mono: true }]
                    : []),
                  { label: "Amount payable", value: fmtPrice(total), mono: true },
                ] as SummaryRow[]
              }
              footer={
                <div>
                  {/* Every piece on the bill, itemised with its saree type and
                      its retail price alongside what it is actually selling
                      for — on a multi-saree sale a single total is not enough
                      to check the bill against. */}
                  {cart.map((l) => (
                    <div
                      key={l.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                        gap: 12,
                        marginBottom: 10,
                      }}
                    >
                      <span style={{ fontFamily: F.u, fontSize: 13, color: C.text, minWidth: 0 }}>
                        <span style={{ fontFamily: F.m, color: C.burg }}>{l.id}</span>
                        <span style={{ color: C.muted }}>
                          {" "}
                          · {l.type !== "—" ? l.type : l.name}
                        </span>
                      </span>
                      <span style={{ textAlign: "right" as const, flexShrink: 0 }}>
                        <span
                          style={{
                            fontFamily: F.u,
                            fontSize: 13,
                            color: C.text,
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {fmtPrice(l.soldPrice)}
                        </span>
                        {l.soldPrice !== l.originalPrice && (
                          <span
                            style={{
                              fontFamily: F.u,
                              fontSize: 12,
                              color: C.muted,
                              textDecoration: "line-through",
                              marginLeft: 8,
                            }}
                          >
                            {fmtPrice(l.originalPrice)}
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                  <div style={{ borderTop: `1px solid ${C.bdr}`, paddingTop: 12, marginTop: 6 }}>
                    <BillBreakdown
                      originalTotal={originalTotal}
                      lineDiscount={lineDiscount}
                      subtotal={subtotal}
                      billOff={billOff}
                      billNote={billDiscountLabel(billDiscount)}
                      tax={tax}
                      fmtPrice={fmtPrice}
                    />
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                      }}
                    >
                      <span
                        style={{ fontFamily: F.u, fontWeight: 600, fontSize: 15, color: C.text }}
                      >
                        Total payable
                      </span>
                      <span
                        style={{
                          fontFamily: F.u,
                          fontWeight: 600,
                          fontSize: 30,
                          color: C.burg,
                          letterSpacing: "-0.02em",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {fmtPrice(total)}
                      </span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        marginTop: 10,
                        flexWrap: "wrap" as const,
                      }}
                    >
                      <span style={{ fontFamily: F.u, fontSize: 13, color: C.muted }}>
                        Paying by {legsSummary(payLegs)}
                      </span>
                      {priceDiscount > 0 && (
                        <Chip
                          label={`Total discount · ${fmtPrice(priceDiscount)}`}
                          color="#845E04"
                          bg="rgba(200,155,71,0.15)"
                        />
                      )}
                    </div>
                  </div>
                </div>
              }
            />

            <ConsequenceNote tone="info">
              Confirming records the sale, removes{" "}
              {cart.length === 1 ? "this saree" : `these ${cart.length} sarees`} from shop
              inventory, and generates a bill you can print or send on WhatsApp.
            </ConsequenceNote>

            {submitError && (
              <div
                role="alert"
                style={{ marginTop: 16, fontFamily: F.u, fontSize: 14, color: "#AB3832" }}
              >
                {submitError}
              </div>
            )}
          </StepBody>

          <FlowActions
            accent={ACCENT_SALE}
            tone="confirm"
            backLabel="Edit details"
            onBack={() => setStep(3)}
            primaryIcon={Check}
            primaryLabel={
              cart.length > 1
                ? `Confirm sale — ${cart.length} sarees`
                : "Confirm sale — generate bill"
            }
            primaryBusy={isSubmitting}
            onPrimary={async () => {
              if (isSubmitting) return;
              // The stepper can jump here past the saree step, so the GST
              // entry is checked again rather than trusted.
              const gstProblem = gstIssue(gst);
              if (gstProblem) {
                setSubmitError(gstProblem);
                return;
              }
              // Prices may have been edited after the split was entered.
              if (paymentProblem) {
                setSubmitError(`Payment: ${paymentProblem}`);
                return;
              }
              // The same saree twice on one bill would be charged twice but
              // recorded once — the server treats the repeat as a resend of
              // the first. Take the extra copy off and have the total and
              // payment checked again, since both were worked out with it.
              const repeated = duplicateSareeIds(cart);
              if (repeated.length > 0) {
                setCart(dedupeCart(cart));
                if (splitPay) setSplitRows([]);
                setSubmitError(
                  `${repeated.join(", ")} ${repeated.length > 1 ? "were" : "was"} on this sale twice — ` +
                    `the extra copy has been removed. Check the total and payment, then confirm again.`
                );
                return;
              }
              // A bill is written one saree at a time, so starting one with
              // no connection at all only gets part of it recorded. Say so
              // before anything is written rather than after.
              if (typeof navigator !== "undefined" && navigator.onLine === false) {
                setSubmitError(
                  "You appear to be offline — reconnect before confirming, or only part of this bill will be recorded."
                );
                return;
              }
              setIsSubmitting(true);
              setSubmitError(null);
              try {
                // Every sale needs a real customerId so it actually shows up
                // in that customer's purchase history/lifetime spend — a new
                // walk-in customer gets a Customer record created first,
                // an existing one is reused as-is.
                let customerId: string;
                if (selectedCustomer) {
                  customerId = selectedCustomer.id;
                } else {
                  const key = `${custName.trim().toLowerCase()}|${phone.trim()}`;
                  if (createdCustomer.current?.key !== key) {
                    const created = await customersApi.create({
                      name: custName.trim(),
                      phone: phone.trim() || undefined,
                      address: custAddress.trim() || undefined,
                      type: "RETAIL",
                    });
                    createdCustomer.current = { key, id: created.id };
                    void queryClient.invalidateQueries({ queryKey: ["customers-list-newsale"] });
                  }
                  customerId = createdCustomer.current.id;
                }
                // The backend records one SaleRecord per saree, so a basket
                // is submitted line by line. Sequential, not parallel: each
                // call mutates that saree's inventory status, and a partial
                // failure has to name exactly which pieces did go through.
                // Ids recorded on THIS attempt — what the basket and the
                // discounts have to be trimmed by if the attempt fails part
                // way. The bill itself is built from `recordedLines`, which
                // also holds whatever earlier attempts got through.
                const recorded: string[] = [];
                billId.current ??= crypto.randomUUID();
                // The bill discount is shared out across the sarees so each
                // saree's recorded amount is what was really paid for it, and
                // the recorded amounts add up to the bill total.
                const billShares = allocateBillDiscount(cart, billOff);
                const billNote = billOff
                  ? `bill discount ${billDiscountLabel(billDiscount) ?? fmtPrice(billOff)}`
                  : undefined;
                recordedNote.current ??= billNote;
                // GST is worked out once on the whole bill, then shared
                // across the sarees by their taxable value, so the recorded
                // GST adds up to exactly what the bill prints.
                const lineTaxable = cart.map((l, i) => l.soldPrice - billShares[i]!);
                const gstShares = tax ? allocateByWeight(lineTaxable, tax.gst) : [];
                // What each saree is recorded at — GST included.
                const lineAmounts = cart.map(
                  (_l, i) => lineTaxable[i]! + (tax ? gstShares[i]! : 0)
                );
                // A split bill is shared out so every saree carries the bill's
                // mix of methods and its shares add up to its own amount. The
                // legs were checked against the total on screen; any paisa of
                // rounding between that and the recorded amounts goes on the
                // largest leg, so what is stored always adds up.
                let legShares: PaymentLeg[][] = [];
                if (split) {
                  const drift = -legsShortfall(
                    lineAmounts.reduce((a, b) => a + b, 0),
                    payLegs
                  );
                  if (Math.abs(drift) > 1) {
                    throw new Error(
                      "The bill total changed — go back to Payment and check the split adds up."
                    );
                  }
                  const largest = payLegs.reduce(
                    (best, l, i) => (l.amount > payLegs[best]!.amount ? i : best),
                    0
                  );
                  const legs = payLegs.map((l, i) =>
                    i === largest ? { ...l, amount: Math.round((l.amount - drift) * 100) / 100 } : l
                  );
                  legShares = allocateLegs(lineAmounts, legs);
                }
                const customerGstin =
                  tax && gst.gstin.trim() ? normalizeGstin(gst.gstin) : undefined;
                try {
                  for (const [i, line] of cart.entries()) {
                    const lineGst = tax ? gstShares[i]! : 0;
                    const shares = legShares[i] ?? [];
                    const sale = await createSaleResilient({
                      sareeId: line.id,
                      channel: "RETAIL",
                      // What was paid for this saree — GST included.
                      amount: lineAmounts[i]!,
                      customerId,
                      ...(split
                        ? shares.length > 0
                          ? {
                              paymentMethod: SPLIT_PAYMENT,
                              payments: shares.map((l) => ({
                                method: l.method,
                                amount: l.amount,
                                reference: l.reference ?? undefined,
                              })),
                            }
                          : // A free piece on a split bill has nothing to share
                            // out; it is booked to the bill's main method.
                            { paymentMethod: payLegs[0]?.method }
                        : {
                            paymentMethod: payment ?? undefined,
                            paymentRef: payRef.trim() || undefined,
                          }),
                      originalPrice: line.originalPrice,
                      discountNote:
                        [discountLabel(line), billShares[i] ? billNote : undefined]
                          .filter(Boolean)
                          .join(" + ") || undefined,
                      billId: billId.current,
                      ...(tax ? { gstRate: tax.rate, gstAmount: lineGst, customerGstin } : {}),
                    });
                    recorded.push(line.id);
                    // A sale already on this bill — the server hands back the
                    // first write for a repeat of (bill, saree) — is never
                    // printed or charged a second time.
                    if (recordedLines.current.some((r) => r.saleRef === sale.saleRef)) continue;
                    recordedLines.current.push({
                      line,
                      saleRef: sale.saleRef,
                      amount: lineAmounts[i]!,
                      billShare: billShares[i]!,
                      gstShare: lineGst,
                      legs: shares,
                    });
                    recordedSeller.current ??= sale.sellerGstin ?? undefined;
                  }
                } catch (err) {
                  if (recorded.length > 0) {
                    refreshStock();
                    // A flat ₹ bill discount was partly used up by the sarees
                    // that went through; only the rest applies to the retry.
                    // A % discount re-applies to what is left unchanged.
                    if (billDiscount.mode === "amount" && billOff) {
                      const used = billShares.slice(0, recorded.length).reduce((a, b) => a + b, 0);
                      setBillDiscount({ mode: "amount", value: Math.max(0, billOff - used) });
                    }
                    setCart((prev) => prev.filter((l) => !recorded.includes(l.id)));
                    // Likewise only what the recorded sarees did not already
                    // cover is left to collect on each method.
                    if (split) {
                      setSplitRows((prev) =>
                        deductRecorded(prev, legShares.slice(0, recorded.length).flat(), total)
                      );
                    }
                    throw new Error(
                      `Recorded ${recorded.length} of ${cart.length} sarees (${recorded.join(", ")}) — ` +
                        `they stay on this bill. The rest are still on this sale: once you are back ` +
                        `online, confirm again and they join the same bill.`
                    );
                  }
                  throw err;
                }
                // Sold sarees drop out of stock, but the refresh waits until the
                // bill has gone out on WhatsApp (onSendSettled below, or the
                // next sale): the stock lists are the heaviest reads the app
                // makes, and fired now they held every request slot and the
                // server's database while the counter waited on the bill.
                setSellerGstin(recordedSeller.current);
                setBillSnapshot(
                  snapshotBill(recordedLines.current, {
                    billNote: recordedNote.current,
                    gstRate: gst.rate,
                    customerGstin,
                    sellerGstin: recordedSeller.current,
                    split: split !== null,
                    method: payment,
                    reference: payRef,
                  })
                );
                setSaleRefs(recordedLines.current.map((r) => r.saleRef));
                setStep("success");
              } catch (err) {
                setSubmitError(
                  err instanceof ApiError
                    ? err.message
                    : err instanceof Error
                      ? err.message
                      : "Failed to record sale — please try again."
                );
              } finally {
                setIsSubmitting(false);
              }
            }}
          />
        </>
      )}
    </div>
  );
}

/** Retail total → per-saree discounts → subtotal → bill discount, as the
 *  payment and confirm steps show it above the amount payable. Rows that are
 *  zero are left out; nothing renders when no discount was given at all. */
function BillBreakdown({
  originalTotal,
  lineDiscount,
  subtotal,
  billOff,
  billNote,
  tax,
  fmtPrice,
}: {
  originalTotal: number;
  lineDiscount: number;
  subtotal: number;
  billOff: number;
  billNote?: string;
  /** GST on the bill, when charged — shown as taxable value, CGST and SGST. */
  tax?: GstBreakdown | null;
  fmtPrice: (n: number) => string;
}) {
  if (!lineDiscount && !billOff && !tax) return null;
  const row = (label: string, value: string, color: string = C.muted) => (
    <div
      key={label}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "baseline",
        marginBottom: 6,
      }}
    >
      <span style={{ fontFamily: F.u, fontSize: 13, color: C.muted }}>{label}</span>
      <span style={{ fontFamily: F.u, fontSize: 14, color, fontVariantNumeric: "tabular-nums" }}>
        {value}
      </span>
    </div>
  );
  return (
    <div style={{ marginBottom: 4 }}>
      {row("Retail total", fmtPrice(originalTotal))}
      {lineDiscount !== 0 &&
        row(
          lineDiscount > 0 ? "Saree discounts" : "Saree mark-ups",
          `${lineDiscount > 0 ? "−" : "+"} ${fmtPrice(Math.abs(lineDiscount))}`,
          C.gold
        )}
      {billOff > 0 && lineDiscount !== 0 && row("Subtotal", fmtPrice(subtotal))}
      {billOff > 0 &&
        row(`Bill discount${billNote ? ` (${billNote})` : ""}`, `− ${fmtPrice(billOff)}`, C.gold)}
      {tax && row("Taxable value", fmtPrice(tax.taxable))}
      {tax && row(`CGST @ ${tax.rate / 2}%`, `+ ${fmtPrice(tax.cgst)}`, C.text)}
      {tax && row(`SGST @ ${tax.rate / 2}%`, `+ ${fmtPrice(tax.sgst)}`, C.text)}
    </div>
  );
}
