// Server-side sync engine: applies device operations to the authoritative store.
// Storage is behind an interface so the same logic runs on SQLite (server) and in memory (demo, tests).
import { RuleError, stockLevels, validateMovement, validateProduct } from "../domain/inventory.ts";
import type { Movement, Product } from "../domain/inventory.ts";
import type { Change, ChangeBody, Op, OpResult, PullResponse, PushRequest, PushResponse } from "./protocol.ts";

export interface ServerStore {
  getProduct(id: string): Product | undefined;
  findProductBySku(sku: string): Product | undefined;
  putProduct(p: Product): void;
  hasMovement(id: string): boolean;
  /** Operation ids already applied: makes every retry safe, including product edits. */
  hasOp(opId: string): boolean;
  recordOp(opId: string): void;
  stockOf(productId: string): number;
  addMovement(m: Movement): void;
  /** Appends to the change log and returns its sequence number. */
  log(change: ChangeBody): number;
  changesSince(seq: number, limit: number): Change[];
  transaction<T>(fn: () => T): T;
}

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const PAGE = 500;

export class SyncEngine {
  private readonly store: ServerStore;
  private readonly now: () => Date;
  constructor(store: ServerStore, now: () => Date = () => new Date()) {
    this.store = store;
    this.now = now;
  }

  push(req: PushRequest): PushResponse {
    if (!ID_RE.test(req.deviceId ?? "")) throw new RuleError("invalid_device", "Invalid device id.");
    if (!Array.isArray(req.ops) || req.ops.length > 200) throw new RuleError("invalid_ops", "Send between 0 and 200 operations.");
    // Each op is its own transaction: one rejected op must not block the rest of the queue.
    return { results: req.ops.map((op) => this.applyOne(op, req.deviceId)) };
  }

  pull(since: number): PullResponse {
    const from = Number.isInteger(since) && since >= 0 ? since : 0;
    const changes = this.store.changesSince(from, PAGE + 1);
    const more = changes.length > PAGE;
    const page = changes.slice(0, PAGE);
    return { changes: page, cursor: page.length ? page[page.length - 1]!.seq : from, more };
  }

  private applyOne(op: Op, deviceId: string): OpResult {
    const opId = typeof op?.opId === "string" ? op.opId : "?";
    try {
      return this.store.transaction(() => {
        if (!ID_RE.test(opId)) throw new RuleError("invalid_op", "Invalid operation id.");
        if (this.store.hasOp(opId)) return { opId, status: "duplicate" } as const;
        let result: OpResult;
        if (op.kind === "movement") result = this.applyMovement(op, deviceId);
        else if (op.kind === "product") result = this.applyProduct(op);
        else throw new RuleError("invalid_op", "Unknown operation kind.");
        if (result.status === "applied") this.store.recordOp(opId);
        return result;
      });
    } catch (e) {
      if (e instanceof RuleError) return { opId, status: "rejected", code: e.code, message: e.message };
      throw e;
    }
  }

  private applyMovement(op: Extract<Op, { kind: "movement" }>, deviceId: string): OpResult {
    const m = op.movement;
    if (!m || !ID_RE.test(m.id ?? "")) throw new RuleError("invalid_id", "Invalid movement id.");
    if (this.store.hasMovement(m.id)) return { opId: op.opId, status: "duplicate" };
    const product = this.store.getProduct(m.productId);
    if (!product) throw new RuleError("unknown_product", "This product does not exist on the server.");
    // Re-validate against the authoritative stock: another device may have issued it meanwhile.
    const { qty, note } = validateMovement(m, this.store.stockOf(m.productId));
    const createdAt = isIsoDate(m.createdAt) ? m.createdAt : this.now().toISOString();
    const stored: Movement = { id: m.id, productId: m.productId, type: m.type, qty, note, deviceId, createdAt };
    this.store.addMovement(stored);
    this.store.log({ kind: "movement", movement: stored });
    return { opId: op.opId, status: "applied" };
  }

  private applyProduct(op: Extract<Op, { kind: "product" }>): OpResult {
    const p = op.product;
    if (!p || !ID_RE.test(p.id ?? "")) throw new RuleError("invalid_id", "Invalid product id.");
    const clean = validateProduct(p);
    const existing = this.store.getProduct(p.id);
    const sameSku = this.store.findProductBySku(clean.sku);
    if (sameSku && sameSku.id !== p.id) throw new RuleError("duplicate_sku", `SKU ${clean.sku} is already used by "${sameSku.name}".`);
    if (existing && existing.version !== op.baseVersion) {
      throw new RuleError("version_conflict", `"${existing.name}" was changed on another device. Your edit was not applied; the latest version is shown.`);
    }
    if (!existing && op.baseVersion !== 0) throw new RuleError("unknown_product", "This product no longer exists on the server.");
    const product: Product = { id: p.id, ...clean, version: (existing?.version ?? 0) + 1, updatedAt: this.now().toISOString() };
    this.store.putProduct(product);
    this.store.log({ kind: "product", product });
    return { opId: op.opId, status: "applied" };
  }
}

function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
}

/** In-memory ServerStore for the browser demo and tests. */
export class MemoryServerStore implements ServerStore {
  products = new Map<string, Product>();
  movements = new Map<string, Movement>();
  ops = new Set<string>();
  changes: Change[] = [];

  getProduct(id: string) { return this.products.get(id); }
  findProductBySku(sku: string) { return [...this.products.values()].find((p) => p.sku === sku); }
  putProduct(p: Product) { this.products.set(p.id, { ...p }); }
  hasMovement(id: string) { return this.movements.has(id); }
  hasOp(opId: string) { return this.ops.has(opId); }
  recordOp(opId: string) { this.ops.add(opId); }
  stockOf(productId: string) { return stockLevels([...this.movements.values()].filter((m) => m.productId === productId)).get(productId) ?? 0; }
  addMovement(m: Movement) { this.movements.set(m.id, { ...m }); }
  log(change: ChangeBody): number {
    const seq = this.changes.length + 1;
    this.changes.push({ ...change, seq } as Change);
    return seq;
  }
  changesSince(seq: number, limit: number) { return this.changes.filter((c) => c.seq > seq).slice(0, limit); }
  transaction<T>(fn: () => T): T {
    const snap = { p: new Map(this.products), m: new Map(this.movements), o: new Set(this.ops), c: this.changes.length };
    try {
      return fn();
    } catch (e) {
      this.products = snap.p; this.movements = snap.m; this.ops = snap.o; this.changes.length = snap.c;
      throw e;
    }
  }
}
