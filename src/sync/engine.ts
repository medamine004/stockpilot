// Server-side sync engine: checks permissions, applies device operations to the authoritative store,
// and appends every accepted change to a log that devices pull from.
// Storage is behind an interface so the same logic runs on SQLite (server) and in memory (demo, tests).
import {
  RuleError, stockKey, validateMovement, validateProduct, validatePurchaseOrder, validateSupplier, validateTransfer, validateWarehouse,
} from "../domain/inventory.ts";
import type { DraftOf, EntityType, Movement, Product, PurchaseOrder, RecordOf } from "../domain/inventory.ts";
import { can } from "../domain/permissions.ts";
import type { Action, Actor } from "../domain/permissions.ts";
import type { Change, ChangeBody, Op, OpResult, PullResponse, PushRequest, PushResponse } from "./protocol.ts";

export interface ServerStore {
  getRecord<E extends EntityType>(entity: E, id: string): RecordOf<E> | undefined;
  listRecords<E extends EntityType>(entity: E): RecordOf<E>[];
  putRecord<E extends EntityType>(entity: E, record: RecordOf<E>): void;
  hasMovement(id: string): boolean;
  /** Operation ids already applied: makes every retry safe, including record edits. */
  hasOp(opId: string): boolean;
  recordOp(opId: string): void;
  stockOf(productId: string, warehouseId: string): number;
  /** Units held in a warehouse, all products together. */
  warehouseUnits(warehouseId: string): number;
  addMovement(m: Movement): void;
  /** Appends to the change log and returns its sequence number. */
  log(change: ChangeBody): number;
  changesSince(seq: number, limit: number): Change[];
  transaction<T>(fn: () => T): T;
}

export const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const PAGE = 500;

const WRITE_ACTION: Record<EntityType, Action> = {
  product: "product.write", supplier: "supplier.write", warehouse: "warehouse.write", purchaseOrder: "po.write",
};

function allow(actor: Actor, action: Action) {
  if (!can(actor.role, action)) throw new RuleError("forbidden", "Your role does not allow this change.");
}

export class SyncEngine {
  private readonly store: ServerStore;
  private readonly now: () => Date;
  constructor(store: ServerStore, now: () => Date = () => new Date()) {
    this.store = store;
    this.now = now;
  }

  push(req: PushRequest, actor: Actor): PushResponse {
    if (!req || typeof req !== "object") throw new RuleError("invalid_body", "Expected a push request.");
    if (!ID_RE.test(req.deviceId ?? "")) throw new RuleError("invalid_device", "Invalid device id.");
    if (!Array.isArray(req.ops) || req.ops.length > 200) throw new RuleError("invalid_ops", "Send between 0 and 200 operations.");
    // Each op is its own transaction: one rejected op must not block the rest of the queue.
    return { results: req.ops.map((op) => this.applyOne(op, req.deviceId, actor)) };
  }

  pull(since: number): PullResponse {
    const from = Number.isInteger(since) && since >= 0 ? since : 0;
    const changes = this.store.changesSince(from, PAGE + 1);
    const more = changes.length > PAGE;
    const page = changes.slice(0, PAGE);
    return { changes: page, cursor: page.length ? page[page.length - 1]!.seq : from, more };
  }

  private applyOne(op: Op, deviceId: string, actor: Actor): OpResult {
    const opId = typeof op?.opId === "string" ? op.opId : "?";
    try {
      return this.store.transaction(() => {
        if (!ID_RE.test(opId)) throw new RuleError("invalid_op", "Invalid operation id.");
        if (this.store.hasOp(opId)) return { opId, status: "duplicate" } as const;
        let result: OpResult;
        switch (op.kind) {
          case "movement": result = this.applyMovement(op, deviceId, actor); break;
          case "transfer": result = this.applyTransfer(op, deviceId, actor); break;
          case "upsert": result = this.applyUpsert(op, actor); break;
          case "po": result = this.applyPo(op, deviceId, actor); break;
          default: throw new RuleError("invalid_op", "Unknown operation kind.");
        }
        if (result.status === "applied") this.store.recordOp(opId);
        return result;
      });
    } catch (e) {
      if (e instanceof RuleError) return { opId, status: "rejected", code: e.code, message: e.message };
      // A bug or a malformed op the rules did not foresee. The transaction rolled back, so nothing was applied.
      // Refuse this op visibly instead of failing the whole request: otherwise the device would resend it
      // forever and its later changes could never sync.
      console.error(`[sync] op ${opId} failed:`, e);
      return { opId, status: "rejected", code: "internal_error", message: "The server could not process this change because of an internal error. It was not applied." };
    }
  }

  // ---- stock movements ---------------------------------------------------------

  private movable(productId: string, warehouseId: string): Product {
    const product = this.store.getRecord("product", productId);
    if (!product) throw new RuleError("unknown_product", "This product does not exist on the server.");
    if (!product.active) throw new RuleError("inactive_product", `"${product.name}" is archived.`);
    const wh = this.store.getRecord("warehouse", warehouseId);
    if (!wh) throw new RuleError("unknown_warehouse", "This warehouse does not exist on the server.");
    if (!wh.active) throw new RuleError("inactive_warehouse", `${wh.name} is closed.`);
    return product;
  }

  private add(m: Movement) {
    this.store.addMovement(m);
    this.store.log({ kind: "movement", movement: m });
  }

  private applyMovement(op: Extract<Op, { kind: "movement" }>, deviceId: string, actor: Actor): OpResult {
    const m = op.movement;
    if (!m || !ID_RE.test(m.id ?? "")) throw new RuleError("invalid_id", "Invalid movement id.");
    if (this.store.hasMovement(m.id)) return { opId: op.opId, status: "duplicate" };
    if (m.type !== "receive" && m.type !== "issue" && m.type !== "adjust") throw new RuleError("invalid_type", "Unknown movement type.");
    allow(actor, m.type === "receive" ? "stock.receive" : m.type === "issue" ? "stock.issue" : "stock.adjust");
    this.movable(m.productId, m.warehouseId);
    // Re-validate against the authoritative stock: another device may have sold it meanwhile.
    const { qty, note } = validateMovement({ ...m, type: m.type }, this.store.stockOf(m.productId, m.warehouseId));
    this.add({
      id: m.id, productId: m.productId, warehouseId: m.warehouseId, type: m.type, qty, note, ref: "",
      userId: actor.userId, deviceId, createdAt: this.when(m.createdAt),
    });
    return { opId: op.opId, status: "applied" };
  }

  private applyTransfer(op: Extract<Op, { kind: "transfer" }>, deviceId: string, actor: Actor): OpResult {
    const t = op.transfer;
    if (!t || !ID_RE.test(t.id ?? "") || t.id.length > 56) throw new RuleError("invalid_id", "Invalid transfer id.");
    if (this.store.hasMovement(`${t.id}-out`)) return { opId: op.opId, status: "duplicate" };
    allow(actor, "stock.transfer");
    this.movable(t.productId, t.fromWarehouseId);
    this.movable(t.productId, t.toWarehouseId);
    const { qty, note } = validateTransfer(t, this.store.stockOf(t.productId, t.fromWarehouseId));
    const base = { productId: t.productId, qty, note, ref: t.id, userId: actor.userId, deviceId, createdAt: this.when(t.createdAt) };
    // Both halves in one transaction: stock is never "in transit" twice or lost.
    this.add({ ...base, id: `${t.id}-out`, warehouseId: t.fromWarehouseId, type: "transfer_out" });
    this.add({ ...base, id: `${t.id}-in`, warehouseId: t.toWarehouseId, type: "transfer_in" });
    return { opId: op.opId, status: "applied" };
  }

  // ---- records -----------------------------------------------------------------

  private applyUpsert(op: Extract<Op, { kind: "upsert" }>, actor: Actor): OpResult {
    const entity = op.entity;
    if (!WRITE_ACTION[entity]) throw new RuleError("invalid_op", "Unknown record type.");
    allow(actor, WRITE_ACTION[entity]);
    const id = op.record?.id;
    if (!id || !ID_RE.test(id)) throw new RuleError("invalid_id", "Invalid record id.");
    const existing = this.store.getRecord(entity, id);
    if (existing && existing.version !== op.baseVersion) {
      throw new RuleError("version_conflict", `"${label(existing)}" was changed on another device. Your edit was not applied; the latest version is shown.`);
    }
    if (!existing && op.baseVersion !== 0) throw new RuleError("unknown_record", "This record no longer exists on the server.");
    const meta = { id, version: (existing?.version ?? 0) + 1, updatedAt: this.now().toISOString() };
    const record = this.build(op as { entity: EntityType; record: DraftOf<EntityType> }, existing, meta, actor);
    this.store.putRecord(entity, record as never);
    this.store.log({ kind: entity, record } as ChangeBody);
    return { opId: op.opId, status: "applied" };
  }

  private build(op: { entity: EntityType; record: DraftOf<EntityType> }, existing: RecordOf<EntityType> | undefined, meta: { id: string; version: number; updatedAt: string }, actor: Actor): RecordOf<EntityType> {
    const others = <E extends EntityType>(e: E) => this.store.listRecords(e).filter((r) => r.id !== meta.id);
    switch (op.entity) {
      case "product": {
        const clean = validateProduct(op.record as DraftOf<"product">);
        const sku = others("product").find((p) => p.sku === clean.sku);
        if (sku) throw new RuleError("duplicate_sku", `SKU ${clean.sku} is already used by "${sku.name}".`);
        const bc = clean.barcode ? others("product").find((p) => p.barcode === clean.barcode) : undefined;
        if (bc) throw new RuleError("duplicate_barcode", `Barcode ${clean.barcode} is already used by "${bc.name}".`);
        if (clean.supplierId && !this.store.getRecord("supplier", clean.supplierId)) throw new RuleError("unknown_supplier", "This supplier does not exist on the server.");
        return { ...clean, ...meta };
      }
      case "supplier":
        return { ...validateSupplier(op.record as DraftOf<"supplier">), ...meta };
      case "warehouse": {
        const clean = validateWarehouse(op.record as DraftOf<"warehouse">);
        const same = others("warehouse").find((w) => w.code === clean.code);
        if (same) throw new RuleError("duplicate_code", `Code ${clean.code} is already used by ${same.name}.`);
        if (existing && !clean.active && this.store.warehouseUnits(meta.id) > 0) {
          throw new RuleError("warehouse_not_empty", "Move or adjust all stock out of this location before closing it.");
        }
        return { ...clean, ...meta };
      }
      case "purchaseOrder": {
        const prev = existing as PurchaseOrder | undefined;
        if (prev && prev.status !== "draft") throw new RuleError("po_locked", `${prev.number} is ${prev.status} and can no longer be edited.`);
        const clean = validatePurchaseOrder(op.record as DraftOf<"purchaseOrder">);
        if (!this.store.getRecord("supplier", clean.supplierId)) throw new RuleError("unknown_supplier", "This supplier does not exist on the server.");
        if (!this.store.getRecord("warehouse", clean.warehouseId)) throw new RuleError("unknown_warehouse", "This warehouse does not exist on the server.");
        for (const l of clean.lines) if (!this.store.getRecord("product", l.productId)) throw new RuleError("unknown_product", "A line's product does not exist on the server.");
        const number = prev?.number ?? `PO-${String(this.store.listRecords("purchaseOrder").length + 1).padStart(4, "0")}`;
        return {
          ...clean, ...meta, number, status: "draft",
          createdBy: prev?.createdBy ?? actor.userId, orderedAt: "", receivedAt: "",
        };
      }
    }
  }

  // ---- purchase order workflow --------------------------------------------------

  private applyPo(op: Extract<Op, { kind: "po" }>, deviceId: string, actor: Actor): OpResult {
    const actions = { order: "po.order", cancel: "po.cancel", receive: "po.receive" } as const;
    const action = actions[op.action];
    if (!action) throw new RuleError("invalid_op", "Unknown purchase order action.");
    allow(actor, action);
    const po = this.store.getRecord("purchaseOrder", op.poId ?? "");
    if (!po) throw new RuleError("unknown_record", "This purchase order does not exist on the server.");
    if (po.version !== op.baseVersion) throw new RuleError("version_conflict", `${po.number} was changed on another device. Check it and try again.`);
    const at = this.when(op.at);
    const next: PurchaseOrder = { ...po, version: po.version + 1, updatedAt: this.now().toISOString() };
    if (op.action === "order") {
      if (po.status !== "draft") throw new RuleError("invalid_status", `${po.number} is already ${po.status}.`);
      next.status = "ordered";
      next.orderedAt = at;
    } else if (op.action === "cancel") {
      if (po.status !== "draft" && po.status !== "ordered") throw new RuleError("invalid_status", `${po.number} is ${po.status} and cannot be cancelled.`);
      next.status = "cancelled";
    } else {
      if (po.status !== "ordered") throw new RuleError("invalid_status", po.status === "received" ? `${po.number} was already received.` : `${po.number} must be ordered before it is received.`);
      po.lines.forEach((l, i) => {
        this.movable(l.productId, po.warehouseId);
        this.add({
          id: `${po.id}-r${i}`, productId: l.productId, warehouseId: po.warehouseId, type: "receive", qty: l.qty,
          note: `Received on ${po.number}`, ref: po.number, userId: actor.userId, deviceId, createdAt: at,
        });
      });
      next.status = "received";
      next.receivedAt = at;
    }
    this.store.putRecord("purchaseOrder", next);
    this.store.log({ kind: "purchaseOrder", record: next });
    return { opId: op.opId, status: "applied" };
  }

  /** Devices stamp offline work with their own clock; anything implausible falls back to the server's. */
  private when(v: unknown): string {
    if (typeof v === "string" && v.length <= 40) {
      const t = Date.parse(v);
      if (!Number.isNaN(t) && t <= this.now().getTime() + 5 * 60_000) return new Date(t).toISOString();
    }
    return this.now().toISOString();
  }
}

function label(r: RecordOf<EntityType>): string {
  return "number" in r ? r.number : r.name;
}

type Records = { [E in EntityType]: Map<string, RecordOf<E>> };

/** In-memory ServerStore for the browser demo and tests. */
export class MemoryServerStore implements ServerStore {
  records: Records = { product: new Map(), supplier: new Map(), warehouse: new Map(), purchaseOrder: new Map() };
  movements = new Map<string, Movement>();
  stock = new Map<string, number>();
  ops = new Set<string>();
  changes: Change[] = [];

  /** Rebuilds a store from its change log (how the demo restores itself from localStorage). */
  static fromChanges(changes: Change[], ops: string[] = []): MemoryServerStore {
    const s = new MemoryServerStore();
    for (const c of changes) {
      if (c.kind === "movement") s.addMovement(c.movement);
      else s.putRecord(c.kind, c.record as never);
    }
    s.changes = [...changes];
    s.ops = new Set(ops);
    return s;
  }

  getRecord<E extends EntityType>(entity: E, id: string) { return this.records[entity].get(id) as RecordOf<E> | undefined; }
  listRecords<E extends EntityType>(entity: E) { return [...this.records[entity].values()] as RecordOf<E>[]; }
  putRecord<E extends EntityType>(entity: E, record: RecordOf<E>) { (this.records[entity] as Map<string, RecordOf<E>>).set(record.id, structuredClone(record)); }
  hasMovement(id: string) { return this.movements.has(id); }
  hasOp(opId: string) { return this.ops.has(opId); }
  recordOp(opId: string) { this.ops.add(opId); }
  stockOf(productId: string, warehouseId: string) { return this.stock.get(stockKey(productId, warehouseId)) ?? 0; }
  warehouseUnits(warehouseId: string) {
    let n = 0;
    for (const [k, v] of this.stock) if (k.endsWith(`|${warehouseId}`)) n += v;
    return n;
  }
  addMovement(m: Movement) {
    this.movements.set(m.id, { ...m });
    const k = stockKey(m.productId, m.warehouseId);
    this.stock.set(k, (this.stock.get(k) ?? 0) + (m.type === "issue" || m.type === "transfer_out" ? -m.qty : m.qty));
  }
  log(change: ChangeBody): number {
    const seq = this.changes.length + 1;
    this.changes.push({ ...structuredClone(change), seq });
    return seq;
  }
  changesSince(seq: number, limit: number) {
    // Sequence numbers are dense (1, 2, 3...), so the page starts at index `seq`.
    return this.changes.slice(seq, seq + limit);
  }
  transaction<T>(fn: () => T): T {
    const snap = {
      r: Object.fromEntries(Object.entries(this.records).map(([k, v]) => [k, new Map(v as Map<string, unknown>)])) as unknown as Records,
      m: new Map(this.movements), s: new Map(this.stock), o: new Set(this.ops), c: this.changes.length,
    };
    try {
      return fn();
    } catch (e) {
      this.records = snap.r; this.movements = snap.m; this.stock = snap.s; this.ops = snap.o; this.changes.length = snap.c;
      throw e;
    }
  }
}
