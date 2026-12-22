// Inventory rules, shared by devices (offline) and the server (authoritative).
// Stock is never stored as a number that can drift: it is always the sum of movements.

export interface Product {
  id: string;
  sku: string;
  name: string;
  unit: string;
  reorderLevel: number;
  /** Incremented by the server on every accepted change; used to detect conflicting edits. */
  version: number;
  updatedAt: string;
}

export type MovementType = "receive" | "issue" | "adjust";

export interface Movement {
  /** Generated on the device, so retrying a sync never records a movement twice. */
  id: string;
  productId: string;
  type: MovementType;
  /** receive/issue: positive quantity. adjust: signed correction (e.g. -2 after a stock count). */
  qty: number;
  note: string;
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
  return m.type === "issue" ? -m.qty : m.qty;
}

export function stockLevels(movements: Iterable<Pick<Movement, "productId" | "type" | "qty">>): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of movements) out.set(m.productId, (out.get(m.productId) ?? 0) + delta(m));
  return out;
}

export type StockStatus = "out" | "low" | "ok";

export function stockStatus(stock: number, reorderLevel: number): StockStatus {
  if (stock <= 0) return "out";
  if (stock <= reorderLevel) return "low";
  return "ok";
}

const SKU_RE = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
const MAX_QTY = 1_000_000;

export interface ProductInput {
  sku: string;
  name: string;
  unit: string;
  reorderLevel: number;
}

export function validateProduct(input: ProductInput): ProductInput {
  const sku = (input.sku ?? "").trim().toUpperCase();
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  const unit = (input.unit ?? "").trim().toLowerCase() || "pcs";
  const reorderLevel = Number(input.reorderLevel);
  if (!SKU_RE.test(sku)) throw new RuleError("invalid_sku", "SKU: 2–32 letters, digits or dashes.", "sku");
  if (name.length < 2 || name.length > 80) throw new RuleError("invalid_name", "Name: 2–80 characters.", "name");
  if (!/^[a-z]{1,10}$/.test(unit)) throw new RuleError("invalid_unit", "Unit: up to 10 letters, e.g. pcs, kg, box.", "unit");
  if (!Number.isInteger(reorderLevel) || reorderLevel < 0 || reorderLevel > MAX_QTY) {
    throw new RuleError("invalid_reorder", "Reorder level must be a whole number of 0 or more.", "reorderLevel");
  }
  return { sku, name, unit, reorderLevel };
}

export interface MovementInput {
  productId: string;
  type: MovementType;
  qty: number;
  note?: string;
}

/**
 * Checks a movement against the stock currently known.
 * Devices call this against their local view; the server calls it again against the authoritative one.
 */
export function validateMovement(input: MovementInput, currentStock: number): { qty: number; note: string } {
  const qty = Number(input.qty);
  const note = (input.note ?? "").trim();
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
