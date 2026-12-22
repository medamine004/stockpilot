// Device-side replica: works fully offline, queues operations in an outbox,
// and reconciles with the server when a connection is available.
import {
  ENTITY_TYPES, RuleError, stockKey, validateMovement, validateProduct, validatePurchaseOrder, validateSupplier, validateTransfer, validateWarehouse,
} from "../domain/inventory.ts";
import type { DraftOf, EntityType, InputOf, Movement, MovementInput, PoStatus, Product, PurchaseOrder, RecordOf, Supplier, TransferInput, Warehouse } from "../domain/inventory.ts";
import { can } from "../domain/permissions.ts";
import type { Action, Actor } from "../domain/permissions.ts";
import { AuthError, OfflineError } from "./protocol.ts";
import type { Op, PoAction, Transport } from "./protocol.ts";

export interface Conflict {
  op: Op;
  code: string;
  message: string;
  at: string;
}

type RecordTables = { [E in EntityType]: Record<string, RecordOf<E>> };

export interface ReplicaState {
  deviceId: string;
  cursor: number;
  records: RecordTables;
  movements: Record<string, Movement>;
  outbox: Op[];
  conflicts: Conflict[];
  lastSyncAt: string | null;
}

export type SyncStatus = "idle" | "syncing" | "offline" | "error" | "signed_out";

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type Pending<T> = T & { pending: boolean };
export interface ProductView extends Pending<Product> {
  stock: number;
  /** Stock per warehouse id. */
  byWarehouse: Record<string, number>;
}
export type MovementView = Pending<Movement>;

/** Everything the screens read: server-confirmed data with this device's queued operations applied on top. */
export interface View {
  products: ProductView[];
  suppliers: Pending<Supplier>[];
  warehouses: Pending<Warehouse>[];
  orders: Pending<PurchaseOrder>[];
  /** Newest first. */
  movements: MovementView[];
  stock(productId: string, warehouseId: string): number;
}

export interface ReplicaOptions {
  transport: Transport;
  storage: KeyValue;
  storageKey: string;
  deviceId: string;
  /** The signed-in user, used to stamp local work and hide what the server would refuse. */
  actor: () => Actor | null;
  newId?: () => string;
  now?: () => Date;
}

const emptyTables = (): RecordTables => ({ product: {}, supplier: {}, warehouse: {}, purchaseOrder: {} });

const VALIDATE: { [E in EntityType]: (i: InputOf<E>) => InputOf<E> } = {
  product: validateProduct, supplier: validateSupplier, warehouse: validateWarehouse, purchaseOrder: validatePurchaseOrder,
};
const WRITE: Record<EntityType, Action> = { product: "product.write", supplier: "supplier.write", warehouse: "warehouse.write", purchaseOrder: "po.write" };

export class Replica {
  private state: ReplicaState;
  private readonly opts: Required<ReplicaOptions>;
  private listeners = new Set<() => void>();
  private cached: View | null = null;
  status: SyncStatus = "idle";
  lastError = "";

  constructor(options: ReplicaOptions) {
    this.opts = { newId: () => crypto.randomUUID(), now: () => new Date(), ...options };
    this.state = this.load();
  }

  // ---- persistence ---------------------------------------------------------
  private load(): ReplicaState {
    const empty: ReplicaState = { deviceId: this.opts.deviceId, cursor: 0, records: emptyTables(), movements: {}, outbox: [], conflicts: [], lastSyncAt: null };
    try {
      const raw = this.opts.storage.getItem(this.opts.storageKey);
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as ReplicaState;
      return parsed && typeof parsed.cursor === "number" && Array.isArray(parsed.outbox) && parsed.records ? parsed : empty;
    } catch {
      return empty;
    }
  }

  private commit(): void {
    this.cached = null;
    try {
      this.opts.storage.setItem(this.opts.storageKey, JSON.stringify(this.state));
    } catch {
      this.lastError = "Could not save to this device's storage.";
    }
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---- read model ------------------------------------------------------------
  get deviceId() { return this.state.deviceId; }
  get outbox(): readonly Op[] { return this.state.outbox; }
  get conflicts(): readonly Conflict[] { return this.state.conflicts; }
  get lastSyncAt() { return this.state.lastSyncAt; }
  get hasData() { return this.state.cursor > 0; }

  /** Cached until the next change, so React can compare snapshots by reference. */
  view(): View {
    if (!this.cached) this.cached = this.build();
    return this.cached;
  }

  private build(): View {
    const t = this.state.records;
    const rec = {
      product: new Map(Object.values(t.product).map((r) => [r.id, { ...r, pending: false }])),
      supplier: new Map(Object.values(t.supplier).map((r) => [r.id, { ...r, pending: false }])),
      warehouse: new Map(Object.values(t.warehouse).map((r) => [r.id, { ...r, pending: false }])),
      purchaseOrder: new Map(Object.values(t.purchaseOrder).map((r) => [r.id, { ...r, pending: false }])),
    };
    const movements: MovementView[] = Object.values(this.state.movements).map((m) => ({ ...m, pending: false }));
    const me = this.opts.actor()?.userId ?? "";
    for (const op of this.state.outbox) {
      if (op.kind === "upsert") {
        const table = rec[op.entity] as Map<string, Pending<RecordOf<EntityType>>>;
        const base = table.get(op.record.id);
        const extra = op.entity === "purchaseOrder"
          ? { number: (base as PurchaseOrder | undefined)?.number ?? "", status: "draft" as PoStatus, createdBy: me, orderedAt: "", receivedAt: "" }
          : {};
        table.set(op.record.id, { ...base, ...extra, ...op.record, version: base?.version ?? 0, updatedAt: base?.updatedAt ?? "", pending: true } as Pending<RecordOf<EntityType>>);
      } else if (op.kind === "po") {
        const po = rec.purchaseOrder.get(op.poId);
        if (!po) continue;
        const status: PoStatus = op.action === "order" ? "ordered" : op.action === "cancel" ? "cancelled" : "received";
        rec.purchaseOrder.set(po.id, { ...po, status, pending: true });
        if (op.action === "receive") {
          po.lines.forEach((l, i) => movements.push({
            id: `${po.id}-r${i}`, productId: l.productId, warehouseId: po.warehouseId, type: "receive", qty: l.qty,
            note: `Received on ${po.number || "new order"}`, ref: po.number, userId: me, deviceId: this.deviceId, createdAt: op.at, pending: true,
          }));
        }
      } else if (op.kind === "movement") {
        movements.push({ ...op.movement, ref: "", userId: me, deviceId: this.deviceId, pending: true });
      } else {
        const x = op.transfer;
        const base = { productId: x.productId, qty: x.qty, note: x.note, ref: x.id, userId: me, deviceId: this.deviceId, createdAt: x.createdAt, pending: true };
        movements.push({ ...base, id: `${x.id}-out`, warehouseId: x.fromWarehouseId, type: "transfer_out" });
        movements.push({ ...base, id: `${x.id}-in`, warehouseId: x.toWarehouseId, type: "transfer_in" });
      }
    }
    const stock = new Map<string, number>();
    const total = new Map<string, number>();
    const byWh = new Map<string, Record<string, number>>();
    for (const m of movements) {
      const d = m.type === "issue" || m.type === "transfer_out" ? -m.qty : m.qty;
      const k = stockKey(m.productId, m.warehouseId);
      stock.set(k, (stock.get(k) ?? 0) + d);
      total.set(m.productId, (total.get(m.productId) ?? 0) + d);
      const w = byWh.get(m.productId) ?? {};
      w[m.warehouseId] = (w[m.warehouseId] ?? 0) + d;
      byWh.set(m.productId, w);
    }
    const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
    return {
      products: [...rec.product.values()].map((p) => ({ ...p, stock: total.get(p.id) ?? 0, byWarehouse: byWh.get(p.id) ?? {} })).sort(byName),
      suppliers: [...rec.supplier.values()].sort(byName),
      warehouses: [...rec.warehouse.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "warehouse" ? -1 : 1)),
      orders: [...rec.purchaseOrder.values()].sort((a, b) => (b.number || "~").localeCompare(a.number || "~")),
      movements: movements.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
      stock: (p, w) => stock.get(stockKey(p, w)) ?? 0,
    };
  }

  // ---- local writes (work offline) -----------------------------------------
  private check(action: Action): Actor {
    const actor = this.opts.actor();
    if (!actor) throw new RuleError("signed_out", "Sign in first.");
    if (!can(actor.role, action)) throw new RuleError("forbidden", "Your role does not allow this.");
    return actor;
  }

  /** The version the server will hold once every queued operation on this record has been applied. */
  private expectedVersion(entity: EntityType, id: string): number {
    let v = this.state.records[entity][id]?.version ?? 0;
    for (const op of this.state.outbox) {
      if ((op.kind === "upsert" && op.entity === entity && op.record.id === id) || (op.kind === "po" && entity === "purchaseOrder" && op.poId === id)) v++;
    }
    return v;
  }

  /** Creates (no id) or updates a record. Returns its id. */
  save<E extends EntityType>(entity: E, input: InputOf<E>, id?: string): string {
    this.check(WRITE[entity]);
    const clean = VALIDATE[entity](input);
    const view = this.view();
    if (id && !this.find(entity, id)) throw new RuleError("unknown_record", "Record not found.");
    const recId = id ?? this.id();
    if (entity === "product") {
      const p = clean as InputOf<"product">;
      const sku = view.products.find((x) => x.sku === p.sku && x.id !== recId);
      if (sku) throw new RuleError("duplicate_sku", `SKU ${p.sku} already exists.`, "sku");
      if (p.barcode && view.products.some((x) => x.barcode === p.barcode && x.id !== recId)) throw new RuleError("duplicate_barcode", `Barcode ${p.barcode} already exists.`, "barcode");
    }
    if (entity === "warehouse" && view.warehouses.some((w) => w.code === (clean as InputOf<"warehouse">).code && w.id !== recId)) {
      throw new RuleError("duplicate_code", "This code already exists.", "code");
    }
    if (entity === "purchaseOrder" && id) {
      const po = view.orders.find((o) => o.id === id);
      if (po && po.status !== "draft") throw new RuleError("po_locked", "Only draft orders can be edited.");
    }
    const record = { id: recId, ...clean } as DraftOf<E>;
    // Fold successive offline edits of the same record into one queued operation
    // (not while a sync is in flight: that op may already be on the server).
    const queued = this.state.outbox.find((op) => op.kind === "upsert" && op.entity === entity && op.record.id === recId);
    const isLast = queued && this.state.outbox.filter((op) => (op.kind === "upsert" || op.kind === "po") && ("record" in op ? op.record.id : op.poId) === recId).at(-1) === queued;
    if (queued && isLast && this.status !== "syncing") (queued as unknown as { record: DraftOf<E> }).record = record;
    else this.state.outbox.push({ opId: this.id(), kind: "upsert", entity, record, baseVersion: this.expectedVersion(entity, recId) } as Op);
    this.commit();
    return recId;
  }

  private find(entity: EntityType, id: string) {
    const v = this.view();
    const list = { product: v.products, supplier: v.suppliers, warehouse: v.warehouses, purchaseOrder: v.orders }[entity] as { id: string }[];
    return list.find((r) => r.id === id);
  }

  private activeTarget(productId: string, warehouseId: string): ProductView {
    const v = this.view();
    const product = v.products.find((p) => p.id === productId);
    if (!product) throw new RuleError("unknown_product", "Product not found.", "productId");
    if (!product.active) throw new RuleError("inactive_product", `"${product.name}" is archived.`, "productId");
    const wh = v.warehouses.find((w) => w.id === warehouseId);
    if (!wh || !wh.active) throw new RuleError("unknown_warehouse", "Choose an open location.", "warehouseId");
    return product;
  }

  record(input: MovementInput): string {
    this.check(input.type === "receive" ? "stock.receive" : input.type === "issue" ? "stock.issue" : "stock.adjust");
    this.activeTarget(input.productId, input.warehouseId);
    const { qty, note } = validateMovement(input, this.view().stock(input.productId, input.warehouseId));
    const id = this.id();
    this.state.outbox.push({
      opId: this.id(), kind: "movement",
      movement: { id, productId: input.productId, warehouseId: input.warehouseId, type: input.type, qty, note, createdAt: this.opts.now().toISOString() },
    });
    this.commit();
    return id;
  }

  transfer(input: TransferInput): string {
    this.check("stock.transfer");
    this.activeTarget(input.productId, input.fromWarehouseId);
    this.activeTarget(input.productId, input.toWarehouseId);
    const { qty, note } = validateTransfer(input, this.view().stock(input.productId, input.fromWarehouseId));
    const id = this.id().slice(0, 40);
    this.state.outbox.push({
      opId: this.id(), kind: "transfer",
      transfer: { id, productId: input.productId, fromWarehouseId: input.fromWarehouseId, toWarehouseId: input.toWarehouseId, qty, note, createdAt: this.opts.now().toISOString() },
    });
    this.commit();
    return id;
  }

  poAction(poId: string, action: PoAction): void {
    this.check(action === "order" ? "po.order" : action === "cancel" ? "po.cancel" : "po.receive");
    const po = this.view().orders.find((o) => o.id === poId);
    if (!po) throw new RuleError("unknown_record", "Purchase order not found.");
    const ok = action === "order" ? po.status === "draft" : action === "cancel" ? po.status === "draft" || po.status === "ordered" : po.status === "ordered";
    if (!ok) throw new RuleError("invalid_status", `This order is ${po.status}.`);
    this.state.outbox.push({ opId: this.id(), kind: "po", poId, action, baseVersion: this.expectedVersion("purchaseOrder", poId), at: this.opts.now().toISOString() });
    this.commit();
  }

  dismissConflict(index: number): void {
    this.state.conflicts.splice(index, 1);
    this.commit();
  }

  /** Drops queued work (used when a user signs out without syncing and chooses to discard). */
  discardOutbox(): void {
    this.state.outbox = [];
    this.commit();
  }

  // ---- sync ------------------------------------------------------------------
  /**
   * Push the outbox, then pull everything new.
   * Ops leave the outbox only after the pull succeeds, so a dropped connection never loses one;
   * the server treats a re-sent op as a duplicate.
   */
  async sync(): Promise<void> {
    if (this.status === "syncing") return;
    if (!this.opts.actor()) {
      this.status = "signed_out";
      return;
    }
    this.status = "syncing";
    this.lastError = "";
    this.commit();
    const sent = [...this.state.outbox];
    try {
      const rejected = new Map<string, Conflict>();
      if (sent.length) {
        const { results } = await this.opts.transport.push({ deviceId: this.state.deviceId, ops: sent });
        for (const r of results) {
          if (r.status === "rejected") {
            const op = sent.find((o) => o.opId === r.opId);
            if (op) rejected.set(r.opId, { op, code: r.code, message: r.message, at: this.opts.now().toISOString() });
          }
        }
      }
      let more = true;
      while (more) {
        const page = await this.opts.transport.pull(this.state.cursor);
        for (const c of page.changes) {
          if (c.kind === "movement") this.state.movements[c.movement.id] = c.movement;
          else if (ENTITY_TYPES.includes(c.kind)) (this.state.records[c.kind] as Record<string, RecordOf<EntityType>>)[c.record.id] = c.record;
        }
        this.state.cursor = page.cursor;
        more = page.more;
      }
      const done = new Set(sent.map((o) => o.opId));
      this.state.outbox = this.state.outbox.filter((o) => !done.has(o.opId));
      this.state.conflicts.push(...rejected.values());
      this.state.lastSyncAt = this.opts.now().toISOString();
      this.status = "idle";
    } catch (e) {
      this.status = e instanceof OfflineError ? "offline" : e instanceof AuthError ? "signed_out" : "error";
      this.lastError = e instanceof Error ? e.message : "Sync failed.";
    }
    this.commit();
  }

  /** Sync for a button the user pressed: throws when the sync did not complete, so the interface never reports a false success. */
  async syncOrThrow(): Promise<void> {
    await this.sync();
    if (this.status === "offline") throw new OfflineError(this.lastError || undefined);
    if (this.status === "signed_out") throw new AuthError(this.lastError || undefined);
    if (this.status === "error") throw new Error(this.lastError || "Sync failed.");
  }

  private id(): string {
    return this.opts.newId().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  }
}

/** Short human description of a queued operation, for the outbox and conflict lists. */
export function describeOp(op: Op, v: View): string {
  const product = (id: string) => v.products.find((p) => p.id === id)?.name ?? "a product";
  const place = (id: string) => v.warehouses.find((w) => w.id === id)?.name ?? "a location";
  switch (op.kind) {
    case "movement": {
      const m = op.movement;
      const verb = m.type === "issue" ? "Sale" : m.type === "receive" ? "Receipt" : "Correction";
      return `${verb}: ${m.type === "adjust" && m.qty > 0 ? "+" : ""}${m.qty} × ${product(m.productId)} at ${place(m.warehouseId)}`;
    }
    case "transfer":
      return `Transfer: ${op.transfer.qty} × ${product(op.transfer.productId)}, ${place(op.transfer.fromWarehouseId)} → ${place(op.transfer.toWarehouseId)}`;
    case "upsert": {
      const kind = { product: "Product", supplier: "Supplier", warehouse: "Location", purchaseOrder: "Purchase order" }[op.entity];
      const name = "name" in op.record ? op.record.name : v.orders.find((o) => o.id === op.record.id)?.number || "new order";
      return `${op.baseVersion === 0 ? "New" : "Edit"} ${kind.toLowerCase()}: ${name}`;
    }
    case "po": {
      const po = v.orders.find((o) => o.id === op.poId);
      return `${{ order: "Place", cancel: "Cancel", receive: "Receive" }[op.action]} ${po?.number || "new order"}`;
    }
  }
}
