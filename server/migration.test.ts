// A StockPilot 1.0 database (single location, no users) opens in 2.0 with its data intact.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { SyncEngine } from "../src/sync/engine.ts";
import { MANAGER } from "../src/sync/fixtures.ts";
import { SCHEMA_VERSION, SqliteStore } from "./sqliteStore.ts";

const dir = mkdtempSync(join(tmpdir(), "stockpilot-migration-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function v1Database(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE products (id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, unit TEXT NOT NULL,
      reorder_level INTEGER NOT NULL CHECK (reorder_level >= 0), version INTEGER NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE movements (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
      type TEXT NOT NULL CHECK (type IN ('receive','issue','adjust')), qty INTEGER NOT NULL,
      note TEXT NOT NULL, device_id TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE applied_ops (op_id TEXT PRIMARY KEY);
    CREATE TABLE changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL);
    INSERT INTO products VALUES ('prod-001', 'OLV-1L', 'Olive oil 1 L', 'bottle', 10, 2, '2026-12-01T08:00:00.000Z');
    INSERT INTO movements VALUES ('mv-000001', 'prod-001', 'receive', 30, 'Opening stock', 'office', '2026-12-01T08:00:00.000Z');
    INSERT INTO movements VALUES ('mv-000002', 'prod-001', 'issue', 4, '', 'shop-phone', '2026-12-02T10:00:00.000Z');
    INSERT INTO applied_ops VALUES ('op-000001');
    INSERT INTO changes (kind, payload) VALUES ('product', '{"id":"prod-001","sku":"OLV-1L","name":"Olive oil 1 L","unit":"bottle","reorderLevel":10,"version":2,"updatedAt":"2026-12-01T08:00:00.000Z"}');
    INSERT INTO changes (kind, payload) VALUES ('movement', '{"id":"mv-000001","productId":"prod-001","type":"receive","qty":30,"note":"Opening stock","deviceId":"office","createdAt":"2026-12-01T08:00:00.000Z"}');
    INSERT INTO changes (kind, payload) VALUES ('movement', '{"id":"mv-000002","productId":"prod-001","type":"issue","qty":4,"note":"","deviceId":"shop-phone","createdAt":"2026-12-02T10:00:00.000Z"}');
  `);
  db.close();
}

describe("database migrations", () => {
  it("creates a new database at the current schema version", () => {
    const store = new SqliteStore(join(dir, "fresh.db"));
    expect(Number((store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)).toBe(SCHEMA_VERSION);
    expect(store.listRecords("product")).toEqual([]);
    store.close();
  });

  it("upgrades a v1 database: products, stock, history and the change log survive", () => {
    const path = join(dir, "v1.db");
    v1Database(path);
    const store = new SqliteStore(path);
    expect(Number((store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)).toBe(2);
    expect(store.getRecord("product", "prod-001")).toMatchObject({ sku: "OLV-1L", version: 2, category: "Uncategorised", barcode: "", active: true, priceMinor: 0 });
    expect(store.getRecord("warehouse", "wh-main")).toMatchObject({ code: "MAIN", kind: "warehouse", active: true });
    expect(store.stockOf("prod-001", "wh-main")).toBe(26);
    expect(store.hasOp("op-000001")).toBe(true);
    const changes = store.changesSince(0, 100);
    expect(changes.map((c) => c.kind)).toEqual(["product", "movement", "movement", "warehouse"]);
    expect(changes[1]).toMatchObject({ kind: "movement", movement: { warehouseId: "wh-main", ref: "", userId: "" } });
    expect(changes[0]).toMatchObject({ kind: "product", record: { category: "Uncategorised", active: true } });

    // The upgraded database accepts v2 operations straight away.
    const engine = new SyncEngine(store);
    const r = engine.push({ deviceId: "new-device", ops: [{ opId: "op-after-upgrade", kind: "movement", movement: { id: "mv-after-1", productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: 6, note: "", createdAt: "" } }] }, MANAGER);
    expect(r.results[0]!.status).toBe("applied");
    expect(store.stockOf("prod-001", "wh-main")).toBe(20);
    store.close();

    // Re-opening does not run the migration twice.
    const again = new SqliteStore(path);
    expect(again.listRecords("warehouse")).toHaveLength(1);
    again.close();
  });
});
