import { DatabaseSync } from "node:sqlite";
import type { Movement, Product } from "../src/domain/inventory.ts";
import type { ServerStore } from "../src/sync/engine.ts";
import type { Change, ChangeBody } from "../src/sync/protocol.ts";

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, unit TEXT NOT NULL,
  reorder_level INTEGER NOT NULL CHECK (reorder_level >= 0), version INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS movements (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (type IN ('receive','issue','adjust')), qty INTEGER NOT NULL,
  note TEXT NOT NULL, device_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mv_product ON movements (product_id);
CREATE TABLE IF NOT EXISTS applied_ops (op_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL);
`;

type Row = Record<string, string | number>;

const toProduct = (r: Row): Product => ({
  id: String(r.id), sku: String(r.sku), name: String(r.name), unit: String(r.unit),
  reorderLevel: Number(r.reorder_level), version: Number(r.version), updatedAt: String(r.updated_at),
});

export class SqliteStore implements ServerStore {
  readonly db: DatabaseSync;
  private depth = 0;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }

  getProduct(id: string) {
    const r = this.db.prepare("SELECT * FROM products WHERE id = ?").get(id) as Row | undefined;
    return r ? toProduct(r) : undefined;
  }
  findProductBySku(sku: string) {
    const r = this.db.prepare("SELECT * FROM products WHERE sku = ?").get(sku) as Row | undefined;
    return r ? toProduct(r) : undefined;
  }
  putProduct(p: Product) {
    this.db.prepare(
      `INSERT INTO products (id, sku, name, unit, reorder_level, version, updated_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET sku=excluded.sku, name=excluded.name, unit=excluded.unit,
       reorder_level=excluded.reorder_level, version=excluded.version, updated_at=excluded.updated_at`,
    ).run(p.id, p.sku, p.name, p.unit, p.reorderLevel, p.version, p.updatedAt);
  }
  hasMovement(id: string) { return !!this.db.prepare("SELECT 1 FROM movements WHERE id = ?").get(id); }
  hasOp(opId: string) { return !!this.db.prepare("SELECT 1 FROM applied_ops WHERE op_id = ?").get(opId); }
  recordOp(opId: string) { this.db.prepare("INSERT INTO applied_ops (op_id) VALUES (?)").run(opId); }
  stockOf(productId: string) {
    const r = this.db.prepare(
      "SELECT COALESCE(SUM(CASE WHEN type = 'issue' THEN -qty ELSE qty END), 0) AS s FROM movements WHERE product_id = ?",
    ).get(productId) as { s: number };
    return Number(r.s);
  }
  addMovement(m: Movement) {
    this.db.prepare("INSERT INTO movements (id, product_id, type, qty, note, device_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(m.id, m.productId, m.type, m.qty, m.note, m.deviceId, m.createdAt);
  }
  log(change: ChangeBody): number {
    const payload = change.kind === "product" ? change.product : change.movement;
    const r = this.db.prepare("INSERT INTO changes (kind, payload) VALUES (?, ?)").run(change.kind, JSON.stringify(payload));
    return Number(r.lastInsertRowid);
  }
  changesSince(seq: number, limit: number): Change[] {
    return (this.db.prepare("SELECT seq, kind, payload FROM changes WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit) as Row[]).map((r) =>
      r.kind === "product"
        ? { seq: Number(r.seq), kind: "product", product: JSON.parse(String(r.payload)) as Product }
        : { seq: Number(r.seq), kind: "movement", movement: JSON.parse(String(r.payload)) as Movement },
    );
  }
  /** BEGIN IMMEDIATE serialises writers, so two devices cannot both take the last units. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth--;
    }
  }
}
