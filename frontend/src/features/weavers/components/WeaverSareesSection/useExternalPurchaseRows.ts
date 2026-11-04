import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  purchasesApi,
  type BackendPurchase,
  type BackendPurchaseSareeLine,
} from "@/shared/api/purchases";
import { resolveAssetUrl } from "@/shared/api/uploads";
import { pieceCodeFromLineCode, computeFinalAmount, returnedPieceSet } from "@/features/suppliers";
import { useAuthGate } from "@/contexts/AuthContext";
import { useFinishing } from "@/features/finishing";
import { isSold, useSales, type UnifiedSaree } from "@/features/customers";
import type { WeaverSareeRow } from "./types";

/**
 * Externally purchased sarees, as inventory rows.
 *
 * They deliberately do NOT come from the /inventory stock ledger: an external
 * purchase lives in Purchase + PurchaseSareeLine and is never turned into a
 * production Saree row, so the ledger reports zero of them. Reading the
 * purchases straight through means every column — supplier, invoice, weight,
 * real buying/selling price, photo, payment status — is the value the buyer
 * actually entered rather than a placeholder.
 *
 * One row per PHYSICAL piece (a line bought in bulk covers several), matching
 * how the External Purchases saree list and the printed barcodes treat them.
 */
export function useExternalPurchaseRows(enabled: boolean): {
  rows: WeaverSareeRow[];
  isLoading: boolean;
  isError: boolean;
} {
  // GET /purchases is ACCOUNTANT-only (ADMIN/SUPERADMIN bypass every role
  // check), so other portals would just 403 on this.
  // check), but we now allow SHOP so inventory can load external purchases.
  const allowed = useAuthGate("accountant", "admin", "superadmin", "shop");
  // Neither of these was ever consulted before — every external-purchase row
  // hardcoded dispatched:false and sold:false regardless of what actually
  // happened to it, so a saree dispatched from Inventory stayed shown (and
  // pickable again) as if it never left. useWeaverSareeRows.ts already
  // computes both correctly for production sarees the same way.
  const { dispatches } = useFinishing();
  const { sarees, soldSareeIds } = useSales();
  // SalesContext already resolves every external piece against its latest
  // sale, customer return and wholesale dispatch — reuse that verdict rather
  // than calling every piece "unsold", which kept sold pieces showing as
  // "With Us" stock.
  const resolvedById = useMemo(
    () => new Map(sarees.filter((s) => s.origin === "external").map((s) => [s.sareeId, s])),
    [sarees]
  );
  const dispatchedSareeIds = useMemo(
    () => new Set(dispatches.flatMap((d) => d.sareeIds)),
    [dispatches]
  );
  const wholesaleSareeIds = useMemo(
    () => new Set(dispatches.filter((d) => d.type === "wholesale").flatMap((d) => d.sareeIds)),
    [dispatches]
  );

  const { data, isLoading, isError } = useQuery({
    queryKey: ["purchases", "external-inventory"],
    // "full" so sareeLines (and their photos) come back — the default
    // "summary" view strips exactly the fields this table exists to show.
    queryFn: () => purchasesApi.listAll("full"),
    enabled: enabled && allowed,
    staleTime: 60_000,
  });

  return useMemo(
    () => ({
      isLoading,
      isError,
      rows: (data ?? []).flatMap((p) =>
        purchaseRows(p, dispatchedSareeIds, wholesaleSareeIds, soldSareeIds, resolvedById)
      ),
    }),
    [data, isLoading, isError, dispatchedSareeIds, wholesaleSareeIds, soldSareeIds, resolvedById]
  );
}

function purchaseRows(
  p: BackendPurchase,
  dispatchedSareeIds: Set<string>,
  wholesaleSareeIds: Set<string>,
  soldSareeIds: Set<string>,
  resolvedById: Map<string, UnifiedSaree>
): WeaverSareeRow[] {
  const supplier = p.supplier?.name ?? p.supplierName ?? "—";
  const location =
    p.location ??
    (p.supplier
      ? `${p.supplier.city ?? ""}, ${p.supplier.state ?? ""}`.replace(/^, |, $/, "")
      : "");
  const paymentStatus =
    p.status === "PAID" ? "Paid" : p.status === "PARTIAL" ? "Partial" : "Pending";

  return p.sareeLines.flatMap((line) => {
    const qty = Number(line.quantity) || 1;
    const price = Number(line.price) || 0;
    const sellPercent = Number(line.sellPercent) || 0;
    const returnedSet = returnedPieceSet(
      qty,
      Number(line.returnedQuantity) || 0,
      line.returnedPieceNos
    );

    return Array.from({ length: qty }, (_, i) => {
      const pieceNo = i + 1;
      // Same rule as expandSareePieces on the purchase screens.
      const returned = returnedSet.has(pieceNo);
      return pieceRow({
        p,
        line,
        pieceNo,
        qty,
        price,
        sellPercent,
        returned,
        supplier,
        location,
        paymentStatus,
        dispatchedSareeIds,
        wholesaleSareeIds,
        soldSareeIds,
        resolvedById,
      });
    });
  });
}

function pieceRow({
  p,
  line,
  pieceNo,
  qty,
  price,
  sellPercent,
  returned,
  supplier,
  location,
  paymentStatus,
  dispatchedSareeIds,
  wholesaleSareeIds,
  soldSareeIds,
  resolvedById,
}: {
  p: BackendPurchase;
  line: BackendPurchaseSareeLine;
  pieceNo: number;
  qty: number;
  price: number;
  sellPercent: number;
  returned: boolean;
  supplier: string;
  location: string;
  paymentStatus: "Paid" | "Pending" | "Partial";
  dispatchedSareeIds: Set<string>;
  wholesaleSareeIds: Set<string>;
  soldSareeIds: Set<string>;
  resolvedById: Map<string, UnifiedSaree>;
}): WeaverSareeRow {
  const sareeId = pieceCodeFromLineCode(line.code, pieceNo);
  const purchaseDate = p.date?.split("T")[0] ?? null;
  const resolved = resolvedById.get(sareeId);

  const fallback: UnifiedSaree = {
    sareeId,
    origin: "external",
    purchaseId: p.id,
    supplier,
    supplierLocation: location || "—",
    invoiceNumber: p.invoiceNumber ?? "—",
    purchaseDate,
    batchId: null,
    designCode: "",
    sareeTypeCode: "",
    sareeTypeName: line.sareeType ?? "",
    weight: line.weight ?? "",
    qcDate: purchaseDate ?? "",
    costPrice: price,
    sellPercent,
    finalAmount: computeFinalAmount(price, sellPercent, 1),
    // Only used until SalesContext has loaded — outstanding stock until a
    // sale is seen against it.
    status: "unsold",
    sale: null,
    ret: null,
    ageDays: purchaseDate
      ? Math.max(0, Math.floor((Date.now() - new Date(purchaseDate).getTime()) / 86_400_000))
      : 0,
  };
  // Keep this table's own supplier/price columns, but take the sale status
  // (sold, customer-returned, wholesale) from the resolved piece.
  const stock: UnifiedSaree = resolved
    ? {
        ...fallback,
        status: resolved.status,
        returnedToSupplier: resolved.returnedToSupplier,
        sale: resolved.sale,
        ret: resolved.ret,
      }
    : fallback;

  return {
    sareeId,
    batchId: null,
    loomNumber: null,
    sareeTypeCode: null,
    sareeTypeName: line.sareeType ?? null,
    bulkOrderLabel: null,
    designCode: null,
    color: line.color || null,
    weight: line.weight ? Number(String(line.weight).replace(/g$/, "")) || null : null,
    // The piece's own photo, falling back to nothing rather than the line's —
    // consistent with the purchase screens, where a serial's photo is not
    // claimed to be any individual piece's photo.
    receivedPhotoUrl: resolveAssetUrl(line.pieceImageUrls?.[pieceNo - 1] || null),
    isAssigned: false,
    assignedDate: null,
    qcStatus: "pending",
    receivedDate: null,
    qcDate: null,
    defects: [],
    makingCharge: null,
    deduction: null,
    payable: null,
    finishingStatus: "none",
    finishingAssignedDate: null,
    finishingCompletedDate: null,
    // Previously hardcoded false regardless of what actually happened to
    // this piece — a saree dispatched from Inventory kept showing (and
    // stayed pickable) here as if it never left.
    dispatched: dispatchedSareeIds.has(sareeId),
    wholesaleDispatched: wholesaleSareeIds.has(sareeId),
    // The resolved status knows about a customer return that restocked the
    // piece; the bare sale-id set doesn't, so it's only the fallback.
    sold: resolved ? isSold(resolved) : soldSareeIds.has(sareeId),
    stock,
    ownerKind: null,
    ownerId: null,
    ownerLabel: null,
    external: {
      lineCode: line.code,
      pieceNo,
      lineQuantity: qty,
      returned,
      paymentStatus,
      linePhotoUrl: resolveAssetUrl(line.imageUrl),
      gstNumber: p.gstNumber ?? null,
    },
  };
}
