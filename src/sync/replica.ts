// Device-side replica: works fully offline, queues operations in an outbox,
// and reconciles with the server when a connection is available.
import { RuleError, stockLevels, validateMovement, validateProduct } from "../domain/inventory.ts";
import type { Movement, MovementInput, Product, ProductInput } from "../domain/inventory.ts";
import { OfflineError } from "./protocol.ts";
import type { Op, Transport } from "./protocol.ts";

export interface Conflict {
  op: Op;
  code: string;
  message: string;
  at: string;
}

export interface ReplicaState {
  deviceId: string;
  cursor: number;
  products: Record<string, Product>;
  movements: Record<string, Movement>;
  outbox: Op[];
  conflicts: Conflict[];
  lastSyncAt: string | null;
}

export type SyncStatus = "idle" | "syncing" | "offline" | "error";

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ProductView extends Product {
  stock: number;
  /** Not yet confirmed by the server. */
  pending: boolean;
}

export interface ReplicaOptions {
  transport: Transport;
  storage: KeyValue;
  storageKey: string;
  deviceId: string;
  newId?: () => string;
  now?: () => Date;
}

export class Replica {
  private state: ReplicaState;
  private readonly opts: Required<ReplicaOptions>;
  private listeners = new Set<() => void>();
  status: SyncStatus = "idle";
  lastError = "";

  constructor(options: ReplicaOptions) {
    this.opts = {
      newId: () => crypto.randomUUID(),
      now: () => new Date(),
      ...options,
    };
    this.state = this.load();
  }

  // ---- persistence ---------------------------------------------------------
  private load(): ReplicaState {
    const empty: ReplicaState = { deviceId: this.opts.deviceId, cursor: 0, products: {}, movements: {}, outbox: [], conflicts: [], lastSyncAt: null };
    try {
      const raw = this.opts.storage.getItem(this.opts.storageKey);
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as ReplicaState;
      return parsed && typeof parsed.cursor === "number" && Array.isArray(parsed.outbox) ? parsed : empty;
    } catch {
      return empty;
    }
  }

  private commit(): void {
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

  /** Server-confirmed data with this device's pending operations applied on top. */
  products(): ProductView[] {
    const products = new Map(Object.values(this.state.products).map((p) => [p.id, { ...p, pending: false }]));
    const movements: Pick<Movement, "productId" | "type" | "qty">[] = Object.values(this.state.movements);
    for (const op of this.state.outbox) {
      if (op.kind === "product") {
        const base = products.get(op.product.id);
        products.set(op.product.id, { ...op.product, version: base?.version ?? 0, updatedAt: base?.updatedAt ?? "", pending: true });
      } else {
        movements.push(op.movement);
      }
    }
    const stock = stockLevels(movements);
    return [...products.values()]
      .map((p) => ({ ...p, stock: stock.get(p.id) ?? 0 }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  history(productId: string): (Movement & { pending: boolean })[] {
    const confirmed = Object.values(this.state.movements).filter((m) => m.productId === productId).map((m) => ({ ...m, pending: false }));
    const pending = this.state.outbox.flatMap((op) => (op.kind === "movement" && op.movement.productId === productId ? [{ ...op.movement, pending: true }] : []));
    return [...confirmed, ...pending].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ---- local writes (work offline) -----------------------------------------
  addProduct(input: ProductInput): string {
    const clean = validateProduct(input);
    if (this.products().some((p) => p.sku === clean.sku)) throw new RuleError("duplicate_sku", `SKU ${clean.sku} already exists.`, "sku");
    const id = this.id();
    this.state.outbox.push({ opId: this.id(), kind: "product", product: { id, ...clean }, baseVersion: 0 });
    this.commit();
    return id;
  }

  editProduct(id: string, input: ProductInput): void {
    const clean = validateProduct(input);
    const current = this.products().find((p) => p.id === id);
    if (!current) throw new RuleError("unknown_product", "Product not found.");
    if (this.products().some((p) => p.sku === clean.sku && p.id !== id)) throw new RuleError("duplicate_sku", `SKU ${clean.sku} already exists.`, "sku");
    // Fold successive offline edits of the same product into one queued operation.
    const queued = this.state.outbox.find((op): op is Extract<Op, { kind: "product" }> => op.kind === "product" && op.product.id === id);
    // (Not while a sync is in flight: that op may already be on the server.)
    if (queued && this.status !== "syncing") queued.product = { id, ...clean };
    else this.state.outbox.push({ opId: this.id(), kind: "product", product: { id, ...clean }, baseVersion: this.state.products[id]?.version ?? 0 });
    this.commit();
  }

  record(input: MovementInput): void {
    const product = this.products().find((p) => p.id === input.productId);
    if (!product) throw new RuleError("unknown_product", "Product not found.", "productId");
    const { qty, note } = validateMovement(input, product.stock);
    const movement: Movement = {
      id: this.id(), productId: input.productId, type: input.type, qty, note,
      deviceId: this.state.deviceId, createdAt: this.opts.now().toISOString(),
    };
    this.state.outbox.push({ opId: this.id(), kind: "movement", movement });
    this.commit();
  }

  dismissConflict(index: number): void {
    this.state.conflicts.splice(index, 1);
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
          if (c.kind === "product") this.state.products[c.product.id] = c.product;
          else this.state.movements[c.movement.id] = c.movement;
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
      this.status = e instanceof OfflineError ? "offline" : "error";
      this.lastError = e instanceof Error ? e.message : "Sync failed.";
    }
    this.commit();
  }

  private id(): string {
    return this.opts.newId().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  }
}
