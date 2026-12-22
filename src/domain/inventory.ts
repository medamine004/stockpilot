// Inventory rules, shared by devices (offline) and the server (authoritative).
// Stock is never stored as a number that can drift: it is always the sum of movements,
// per product and per warehouse.

export type EntityType = "product" | "supplier" | "warehouse" | "purchaseOrder";
export const ENTITY_TYPES: readonly EntityType[] = ["product", "supplier", "warehouse", "purchaseOrder"];

interface Meta {
  id: string;
  /** Incremented by the server on every accepted change; used to detect conflicting edits. */
  version: number;
  updatedAt: string;
}

export interface Product extends Meta {
  sku: string;
  name: string;
  unit: string;
  category: string;
  /** GTIN (EAN/UPC) or an internal code; "" when the product has none. */
  barcode: string;
  /** "" when no default supplier is set. */
  supplierId: string;
  /** Prices in minor units (millimes for TND), so totals never suffer from floating-point drift. */
  priceMinor: number;
  costMinor: number;
  /** Alert when total stock across warehouses falls to this level. */
  reorderLevel: number;
  /** Archived products keep their history but can no longer move stock. */
  active: boolean;
}

export interface Supplier extends Meta {
  name: string;
  contact: string;
  email: string;
  phone: string;
  leadTimeDays: number;
  active: boolean;
}

export type WarehouseKind = "warehouse" | "shop";
export interface Warehouse extends Meta {
  code: string;
  name: string;
  kind: WarehouseKind;
  active: boolean;
}

export type PoStatus = "draft" | "ordered" | "received" | "cancelled";
export interface PoLine { productId: string; qty: number; unitCostMinor: number }
export interface PurchaseOrder extends Meta {
  /** Assigned by the server when the order is first synced (PO-0001, PO-0002...). */
  number: string;
  supplierId: string;
  warehouseId: string;
  status: PoStatus;
  lines: PoLine[];
  note: string;
  /** YYYY-MM-DD or "". */
  expectedOn: string;
  createdBy: string;
  orderedAt: string;
  receivedAt: string;
}

export interface RecordMap { product: Product; supplier: Supplier; warehouse: Warehouse; purchaseOrder: PurchaseOrder }
export type RecordOf<E extends EntityType> = RecordMap[E];

/** What a device may set on each record type; the server manages the other fields. */
export interface DraftMap {
  product: Omit<Product, "version" | "updatedAt">;
  supplier: Omit<Supplier, "version" | "updatedAt">;
  warehouse: Omit<Warehouse, "version" | "updatedAt">;
  purchaseOrder: Pick<PurchaseOrder, "id" | "supplierId" | "warehouseId" | "lines" | "note" | "expectedOn">;
}
export type DraftOf<E extends EntityType> = DraftMap[E];
export type InputOf<E extends EntityType> = Omit<DraftMap[E], "id">;

export type MovementType = "receive" | "issue" | "adjust" | "transfer_out" | "transfer_in";

export interface Movement {
  /** Generated on the device, so retrying a sync never records a movement twice. */
  id: string;
  productId: string;
  warehouseId: string;
  type: MovementType;
  /** Positive, except adjustments: a signed correction (e.g. -2 after a stock count). */
  qty: number;
  note: string;
  /** Purchase order number or transfer id, when the movement belongs to one. */
  ref: string;
  /** Set by the server from the signed-in user, never trusted from the device. */
  userId: string;
  deviceId: string;
  createdAt: string;
}

export class RuleError extends Error {
  readonly code: string;
  readonly field: string | undefined;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = "RuleError";
    this.code = code;
    this.field = field;
  }
}

/** Signed effect of a movement on stock. */
export function delta(m: Pick<Movement, "type" | "qty">): number {
  return m.type === "issue" || m.type === "transfer_out" ? -m.qty : m.qty;
}

/** Total stock per product, all warehouses together. */
export function stockLevels(movements: Iterable<Pick<Movement, "productId" | "type" | "qty">>): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of movements) out.set(m.productId, (out.get(m.productId) ?? 0) + delta(m));
  return out;
}

export const stockKey = (productId: string, warehouseId: string) => `${productId}|${warehouseId}`;

/** Stock per product and warehouse, keyed by stockKey(). */
export function stockByWarehouse(movements: Iterable<Pick<Movement, "productId" | "warehouseId" | "type" | "qty">>): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of movements) {
    const k = stockKey(m.productId, m.warehouseId);
    out.set(k, (out.get(k) ?? 0) + delta(m));
  }
  return out;
}

export type StockStatus = "out" | "low" | "ok";

export function stockStatus(stock: number, reorderLevel: number): StockStatus {
  if (stock <= 0) return "out";
  if (stock <= reorderLevel) return "low";
  return "ok";
}

// ---- validation ---------------------------------------------------------------

const SKU_RE = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
const CODE_RE = /^[A-Z0-9-]{4,32}$/;
const MAX_QTY = 1_000_000;
const MAX_MONEY = 1_000_000_000;

const text = (v: unknown) => (typeof v === "string" ? v : "").trim().replace(/\s+/g, " ");
const isInt = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;

/** True for a GTIN-8/12/13/14 whose last digit is the correct check digit. */
export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Normalises a scanned or typed code: GTINs must have a valid check digit, other codes 4–32 letters/digits/dashes. */
export function normaliseBarcode(raw: unknown): string {
  const code = text(raw).toUpperCase().replace(/\s/g, "");
  if (!code) return "";
  if (/^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)) {
    if (!isValidGtin(code)) throw new RuleError("invalid_barcode", "This barcode's check digit is wrong. Re-scan or re-type it.", "barcode");
    return code;
  }
  if (!CODE_RE.test(code)) throw new RuleError("invalid_barcode", "Barcode: a GTIN (EAN/UPC) or 4–32 letters, digits or dashes.", "barcode");
  return code;
}

function money(v: unknown, field: string, label: string): number {
  const n = Number(v);
  if (!isInt(n, 0, MAX_MONEY)) throw new RuleError("invalid_amount", `${label} must be 0 or more.`, field);
  return n;
}

export function validateProduct(input: InputOf<"product">): InputOf<"product"> {
  const sku = text(input.sku).toUpperCase();
  const name = text(input.name);
  const unit = text(input.unit).toLowerCase() || "pcs";
  const category = text(input.category) || "Uncategorised";
  const reorderLevel = Number(input.reorderLevel);
  if (!SKU_RE.test(sku)) throw new RuleError("invalid_sku", "SKU: 2–32 letters, digits or dashes.", "sku");
  if (name.length < 2 || name.length > 80) throw new RuleError("invalid_name", "Name: 2–80 characters.", "name");
  if (!/^[a-z]{1,10}$/.test(unit)) throw new RuleError("invalid_unit", "Unit: up to 10 letters, e.g. pcs, kg, box.", "unit");
  if (category.length > 40) throw new RuleError("invalid_category", "Category: at most 40 characters.", "category");
  if (!isInt(reorderLevel, 0, MAX_QTY)) {
    throw new RuleError("invalid_reorder", "Reorder level must be a whole number of 0 or more.", "reorderLevel");
  }
  return {
    sku, name, unit, category, reorderLevel,
    barcode: normaliseBarcode(input.barcode),
    supplierId: text(input.supplierId),
    priceMinor: money(input.priceMinor ?? 0, "priceMinor", "Price"),
    costMinor: money(input.costMinor ?? 0, "costMinor", "Cost"),
    active: input.active !== false,
  };
}

export function validateSupplier(input: InputOf<"supplier">): InputOf<"supplier"> {
  const name = text(input.name);
  const email = text(input.email).toLowerCase();
  const phone = text(input.phone);
  const leadTimeDays = Number(input.leadTimeDays);
  if (name.length < 2 || name.length > 80) throw new RuleError("invalid_name", "Name: 2–80 characters.", "name");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RuleError("invalid_email", "Enter a valid e-mail address.", "email");
  if (phone && !/^\+?[0-9 ().-]{6,20}$/.test(phone)) throw new RuleError("invalid_phone", "Phone: digits, spaces and + only.", "phone");
  if (!isInt(leadTimeDays, 0, 365)) throw new RuleError("invalid_lead_time", "Lead time: 0–365 days.", "leadTimeDays");
  return { name, contact: text(input.contact).slice(0, 80), email, phone, leadTimeDays, active: input.active !== false };
}

export function validateWarehouse(input: InputOf<"warehouse">): InputOf<"warehouse"> {
  const code = text(input.code).toUpperCase();
  const name = text(input.name);
  if (!/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(code)) throw new RuleError("invalid_code", "Code: 2–16 letters, digits or dashes.", "code");
  if (name.length < 2 || name.length > 60) throw new RuleError("invalid_name", "Name: 2–60 characters.", "name");
  if (input.kind !== "warehouse" && input.kind !== "shop") throw new RuleError("invalid_kind", "Choose warehouse or shop.", "kind");
  return { code, name, kind: input.kind, active: input.active !== false };
}

export function validatePurchaseOrder(input: InputOf<"purchaseOrder">): InputOf<"purchaseOrder"> {
  const supplierId = text(input.supplierId);
  const warehouseId = text(input.warehouseId);
  const note = text(input.note);
  const expectedOn = text(input.expectedOn);
  if (!supplierId) throw new RuleError("supplier_required", "Choose a supplier.", "supplierId");
  if (!warehouseId) throw new RuleError("warehouse_required", "Choose the warehouse that receives the goods.", "warehouseId");
  if (expectedOn && !/^\d{4}-\d{2}-\d{2}$/.test(expectedOn)) throw new RuleError("invalid_date", "Expected date: YYYY-MM-DD.", "expectedOn");
  if (note.length > 200) throw new RuleError("note_too_long", "Note: at most 200 characters.", "note");
  const lines = Array.isArray(input.lines) ? input.lines : [];
  if (lines.length === 0 || lines.length > 50) throw new RuleError("invalid_lines", "Add between 1 and 50 lines.", "lines");
  const seen = new Set<string>();
  const clean = lines.map((l) => {
    if (!l || typeof l !== "object" || typeof l.productId !== "string") throw new RuleError("invalid_lines", "Every line needs a product.", "lines");
    const qty = Number(l.qty);
    const unitCostMinor = Number(l.unitCostMinor);
    if (!l.productId) throw new RuleError("invalid_lines", "Every line needs a product.", "lines");
    if (seen.has(l.productId)) throw new RuleError("duplicate_line", "A product appears twice. Combine the lines.", "lines");
    seen.add(l.productId);
    if (!isInt(qty, 1, MAX_QTY)) throw new RuleError("invalid_qty", "Line quantities must be whole numbers above zero.", "lines");
    if (!isInt(unitCostMinor, 0, MAX_MONEY)) throw new RuleError("invalid_amount", "Unit costs must be 0 or more.", "lines");
    return { productId: l.productId, qty, unitCostMinor };
  });
  return { supplierId, warehouseId, note, expectedOn, lines: clean };
}

export const poTotal = (po: Pick<PurchaseOrder, "lines">) => po.lines.reduce((s, l) => s + l.qty * l.unitCostMinor, 0);

export interface MovementInput {
  productId: string;
  warehouseId: string;
  type: "receive" | "issue" | "adjust";
  qty: number;
  note?: string;
}

/**
 * Checks a movement against the stock currently known in that warehouse.
 * Devices call this against their local view; the server calls it again against the authoritative one.
 */
export function validateMovement(input: MovementInput, currentStock: number): { qty: number; note: string } {
  const qty = Number(input.qty);
  const note = text(input.note);
  if (!["receive", "issue", "adjust"].includes(input.type)) throw new RuleError("invalid_type", "Unknown movement type.", "type");
  if (!Number.isInteger(qty) || Math.abs(qty) > MAX_QTY) throw new RuleError("invalid_qty", "Quantity must be a whole number.", "qty");
  if (input.type === "adjust") {
    if (qty === 0) throw new RuleError("invalid_qty", "An adjustment cannot be zero.", "qty");
    if (note.length < 3) throw new RuleError("note_required", "Explain the adjustment (at least 3 characters).", "note");
  } else if (qty <= 0) {
    throw new RuleError("invalid_qty", "Quantity must be greater than zero.", "qty");
  }
  if (note.length > 200) throw new RuleError("note_too_long", "Note: at most 200 characters.", "note");
  if (currentStock + delta({ type: input.type, qty }) < 0) {
    throw new RuleError("insufficient_stock", `Only ${currentStock} in stock.`, "qty");
  }
  return { qty, note };
}

export interface TransferInput {
  productId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  qty: number;
  note?: string;
}

export function validateTransfer(input: TransferInput, stockAtSource: number): { qty: number; note: string } {
  const qty = Number(input.qty);
  const note = text(input.note);
  if (!input.fromWarehouseId || !input.toWarehouseId) throw new RuleError("warehouse_required", "Choose both warehouses.", "toWarehouseId");
  if (input.fromWarehouseId === input.toWarehouseId) throw new RuleError("same_warehouse", "Choose two different warehouses.", "toWarehouseId");
  if (!isInt(qty, 1, MAX_QTY)) throw new RuleError("invalid_qty", "Quantity must be greater than zero.", "qty");
  if (note.length > 200) throw new RuleError("note_too_long", "Note: at most 200 characters.", "note");
  if (qty > stockAtSource) throw new RuleError("insufficient_stock", `Only ${stockAtSource} in stock at the source.`, "qty");
  return { qty, note };
}
