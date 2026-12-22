// SQLite storage for the sync engine and user accounts, with versioned schema migrations (PRAGMA user_version).
import { DatabaseSync } from "node:sqlite";
import type { AuthStore, StoredUser } from "../src/auth/auth.ts";
import type { EntityType, Movement, RecordOf } from "../src/domain/inventory.ts";
import type { ServerStore } from "../src/sync/engine.ts";
import type { Change, ChangeBody } from "../src/sync/protocol.ts";

type Row = Record<string, string | number | null>;

/** v1: the original single-location schema (StockPilot 1.0). Kept so old databases upgrade through the same path. */
const V1 = `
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

/** v2: warehouses, suppliers, purchase orders (generic versioned records), users and sessions. */
const V2 = `
CREATE TABLE records (entity TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (entity, id));
CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','clerk')), active INTEGER NOT NULL, created_at TEXT NOT NULL, password_hash TEXT NOT NULL
);
CREATE TABLE sessions (digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
CREATE INDEX idx_sessions_user ON sessions (user_id);

-- The one location every v1 movement belonged to.
INSERT INTO records (entity, id, version, data) VALUES ('warehouse', 'wh-main', 1,
  json_object('id','wh-main','code','MAIN','name','Main warehouse','kind','warehouse','active',json('true'),'version',1,'updatedAt',strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT INTO changes (kind, payload) SELECT 'warehouse', data FROM records WHERE entity = 'warehouse' AND id = 'wh-main';

-- Products become versioned records with the new fields' defaults.
INSERT INTO records (entity, id, version, data)
  SELECT 'product', id, version, json_object('id',id,'sku',sku,'name',name,'unit',unit,'category','Uncategorised','barcode','',
    'supplierId','','priceMinor',0,'costMinor',0,'reorderLevel',reorder_level,'active',json('true'),'version',version,'updatedAt',updated_at)
  FROM products;

-- Movements gain a warehouse, a reference and a user; the type list grows (transfers), so the table is rebuilt.
CREATE TABLE movements_v2 (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL, warehouse_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('receive','issue','adjust','transfer_out','transfer_in')), qty INTEGER NOT NULL,
  note TEXT NOT NULL, ref TEXT NOT NULL, user_id TEXT NOT NULL, device_id TEXT NOT NULL, created_at TEXT NOT NULL
);
INSERT INTO movements_v2 SELECT id, product_id, 'wh-main', type, qty, note, '', '', device_id, created_at FROM movements;
DROP TABLE movements;
ALTER TABLE movements_v2 RENAME TO movements;
CREATE INDEX idx_mv_stock ON movements (product_id, warehouse_id);
CREATE INDEX idx_mv_wh ON movements (warehouse_id);

-- Old log entries get the same defaults, so devices syncing from zero see consistent records.
UPDATE changes SET payload = json_set(payload, '$.category','Uncategorised', '$.barcode','', '$.supplierId','', '$.priceMinor',0, '$.costMinor',0, '$.active',json('true'))
  WHERE kind = 'product' AND json_extract(payload, '$.category') IS NULL;
UPDATE changes SET payload = json_set(payload, '$.warehouseId','wh-main', '$.ref','', '$.userId','')
  WHERE kind = 'movement' AND json_extract(payload, '$.warehouseId') IS NULL;
DROP TABLE products;
`;

const MIGRATIONS = [V1, V2];
export const SCHEMA_VERSION = MIGRATIONS.length;

export class SqliteStore implements ServerStore, AuthStore {
  readonly db: DatabaseSync;
  private depth = 0;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.migrate();
  }
  close() { this.db.close(); }

  private migrate() {
    const current = Number((this.db.prepare("PRAGMA user_version").get() as Row).user_version);
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw new Error(`Database migration to version ${v + 1} failed: ${(e as Error).message}`, { cause: e });
      }
    }
  }

  // ---- ServerStore -------------------------------------------------------------
  getRecord<E extends EntityType>(entity: E, id: string) {
    const r = this.db.prepare("SELECT data FROM records WHERE entity = ? AND id = ?").get(entity, id) as Row | undefined;
    return r ? (JSON.parse(String(r.data)) as RecordOf<E>) : undefined;
  }
  listRecords<E extends EntityType>(entity: E) {
    return (this.db.prepare("SELECT data FROM records WHERE entity = ?").all(entity) as Row[]).map((r) => JSON.parse(String(r.data)) as RecordOf<E>);
  }
  putRecord<E extends EntityType>(entity: E, record: RecordOf<E>) {
    this.db.prepare("INSERT INTO records (entity, id, version, data) VALUES (?,?,?,?) ON CONFLICT(entity, id) DO UPDATE SET version = excluded.version, data = excluded.data")
      .run(entity, record.id, record.version, JSON.stringify(record));
  }
  hasMovement(id: string) { return !!this.db.prepare("SELECT 1 FROM movements WHERE id = ?").get(id); }
  hasOp(opId: string) { return !!this.db.prepare("SELECT 1 FROM applied_ops WHERE op_id = ?").get(opId); }
  recordOp(opId: string) { this.db.prepare("INSERT INTO applied_ops (op_id) VALUES (?)").run(opId); }
  private sum(where: string, ...args: string[]) {
    const r = this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN type IN ('issue','transfer_out') THEN -qty ELSE qty END), 0) AS s FROM movements WHERE ${where}`).get(...args) as { s: number };
    return Number(r.s);
  }
  stockOf(productId: string, warehouseId: string) { return this.sum("product_id = ? AND warehouse_id = ?", productId, warehouseId); }
  warehouseUnits(warehouseId: string) { return this.sum("warehouse_id = ?", warehouseId); }
  addMovement(m: Movement) {
    this.db.prepare("INSERT INTO movements (id, product_id, warehouse_id, type, qty, note, ref, user_id, device_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(m.id, m.productId, m.warehouseId, m.type, m.qty, m.note, m.ref, m.userId, m.deviceId, m.createdAt);
  }
  log(change: ChangeBody): number {
    const payload = change.kind === "movement" ? change.movement : change.record;
    const r = this.db.prepare("INSERT INTO changes (kind, payload) VALUES (?, ?)").run(change.kind, JSON.stringify(payload));
    return Number(r.lastInsertRowid);
  }
  changesSince(seq: number, limit: number): Change[] {
    return (this.db.prepare("SELECT seq, kind, payload FROM changes WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit) as Row[]).map((r) => {
      const body = JSON.parse(String(r.payload));
      return (r.kind === "movement" ? { seq: Number(r.seq), kind: "movement", movement: body } : { seq: Number(r.seq), kind: r.kind, record: body }) as Change;
    });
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

  // ---- AuthStore ---------------------------------------------------------------
  private toUser(r: Row | undefined): StoredUser | undefined {
    return r && {
      id: String(r.id), email: String(r.email), name: String(r.name), role: r.role as StoredUser["role"],
      active: Number(r.active) === 1, createdAt: String(r.created_at), passwordHash: String(r.password_hash),
    };
  }
  findUserByEmail(email: string) { return this.toUser(this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as Row | undefined); }
  getUser(id: string) { return this.toUser(this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined); }
  listUsers() { return (this.db.prepare("SELECT * FROM users").all() as Row[]).map((r) => this.toUser(r)!); }
  putUser(u: StoredUser) {
    this.db.prepare(`INSERT INTO users (id, email, name, role, active, created_at, password_hash) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role, active = excluded.active, password_hash = excluded.password_hash`)
      .run(u.id, u.email, u.name, u.role, u.active ? 1 : 0, u.createdAt, u.passwordHash);
  }
  createSession(digest: string, userId: string, expiresAt: string) {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
    this.db.prepare("INSERT INTO sessions (digest, user_id, expires_at) VALUES (?,?,?)").run(digest, userId, expiresAt);
  }
  getSession(digest: string) {
    const r = this.db.prepare("SELECT user_id, expires_at FROM sessions WHERE digest = ?").get(digest) as Row | undefined;
    return r ? { userId: String(r.user_id), expiresAt: String(r.expires_at) } : undefined;
  }
  deleteSession(digest: string) { this.db.prepare("DELETE FROM sessions WHERE digest = ?").run(digest); }
  deleteSessionsOf(userId: string) { this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId); }
}
