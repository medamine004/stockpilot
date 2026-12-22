import { beforeEach, describe, expect, it } from "vitest";
import { RuleError, stockLevels, stockStatus, validateMovement, validateProduct } from "../domain/inventory.ts";
import { seedDemo } from "./demoSeed.ts";
import { MemoryServerStore, SyncEngine } from "./engine.ts";
import type { Op } from "./protocol.ts";
import { Replica } from "./replica.ts";
import type { KeyValue } from "./replica.ts";
import { InProcessTransport } from "./transports.ts";

const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { if (e instanceof RuleError) return e.code; throw e; }
  return "ok";
};

function kv(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

let n = 0;
const newId = () => `id-${String(++n).padStart(6, "0")}`;

function world() {
  const store = new MemoryServerStore();
  const engine = new SyncEngine(store, () => new Date("2027-01-04T09:00:00Z"));
  seedDemo(engine);
  const device = (name: string, storage = kv()) => {
    const transport = new InProcessTransport(engine);
    const replica = new Replica({ transport, storage, storageKey: `sp-${name}`, deviceId: `device-${name}`, newId });
    return { replica, transport, storage };
  };
  return { store, engine, device };
}

const olive = (r: Replica) => r.products().find((p) => p.sku === "OLV-1L")!;

beforeEach(() => { n = 0; });

describe("inventory rules", () => {
  it("derives stock from movements and classifies it", () => {
    const s = stockLevels([{ productId: "a", type: "receive", qty: 10 }, { productId: "a", type: "issue", qty: 3 }, { productId: "a", type: "adjust", qty: -2 }]);
    expect(s.get("a")).toBe(5);
    expect(stockStatus(0, 5)).toBe("out");
    expect(stockStatus(5, 5)).toBe("low");
    expect(stockStatus(6, 5)).toBe("ok");
  });

  it("normalises and validates products", () => {
    expect(validateProduct({ sku: " olv-1l ", name: " Olive  oil ", unit: "", reorderLevel: 3 })).toEqual({ sku: "OLV-1L", name: "Olive oil", unit: "pcs", reorderLevel: 3 });
    expect(code(() => validateProduct({ sku: "a b", name: "Oil", unit: "pcs", reorderLevel: 1 }))).toBe("invalid_sku");
    expect(code(() => validateProduct({ sku: "AB", name: "O", unit: "pcs", reorderLevel: 1 }))).toBe("invalid_name");
    expect(code(() => validateProduct({ sku: "AB", name: "Oil", unit: "pcs", reorderLevel: -1 }))).toBe("invalid_reorder");
  });

  it("validates movements and never lets stock go negative", () => {
    expect(validateMovement({ productId: "a", type: "issue", qty: 5 }, 5)).toEqual({ qty: 5, note: "" });
    expect(code(() => validateMovement({ productId: "a", type: "issue", qty: 6 }, 5))).toBe("insufficient_stock");
    expect(code(() => validateMovement({ productId: "a", type: "receive", qty: 0 }, 5))).toBe("invalid_qty");
    expect(code(() => validateMovement({ productId: "a", type: "receive", qty: 1.5 }, 5))).toBe("invalid_qty");
    expect(code(() => validateMovement({ productId: "a", type: "adjust", qty: -2 }, 5))).toBe("note_required");
    expect(code(() => validateMovement({ productId: "a", type: "adjust", qty: -6, note: "count" }, 5))).toBe("insufficient_stock");
  });
});

describe("SyncEngine (server)", () => {
  it("applies operations and treats re-sent ones as duplicates", () => {
    const { engine, store } = world();
    const op: Op = { opId: "op-123456", kind: "movement", movement: { id: "mv-123456", productId: "prod-001", type: "issue", qty: 2, note: "", deviceId: "x", createdAt: "2027-01-04T08:00:00Z" } };
    expect(engine.push({ deviceId: "dev-a1", ops: [op] }).results[0]!.status).toBe("applied");
    expect(engine.push({ deviceId: "dev-a1", ops: [op] }).results[0]!.status).toBe("duplicate");
    expect(store.stockOf("prod-001")).toBe(40);
  });

  it("rejects one bad operation without blocking the others", () => {
    const { engine } = world();
    const r = engine.push({ deviceId: "dev-a1", ops: [
      { opId: "op-bad001", kind: "movement", movement: { id: "mv-bad001", productId: "prod-006", type: "issue", qty: 1, note: "", deviceId: "x", createdAt: "" } },
      { opId: "op-ok0001", kind: "movement", movement: { id: "mv-ok0001", productId: "prod-001", type: "issue", qty: 1, note: "", deviceId: "x", createdAt: "" } },
    ] }).results;
    expect(r.map((x) => x.status)).toEqual(["rejected", "applied"]);
    expect(r[0]).toMatchObject({ code: "insufficient_stock" });
  });

  it("detects conflicting product edits by version and duplicate SKUs", () => {
    const { engine } = world();
    const edit = (opId: string, name: string, baseVersion: number) =>
      engine.push({ deviceId: "dev-a1", ops: [{ opId, kind: "product", product: { id: "prod-001", sku: "OLV-1L", name, unit: "bottle", reorderLevel: 10 }, baseVersion }] }).results[0]!;
    expect(edit("op-edit01", "Olive oil extra virgin 1 L", 1).status).toBe("applied");
    expect(edit("op-edit02", "Olive oil (stale edit)", 1)).toMatchObject({ status: "rejected", code: "version_conflict" });
    const dup = engine.push({ deviceId: "dev-a1", ops: [{ opId: "op-dup001", kind: "product", product: { id: "prod-new1", sku: "OLV-1L", name: "Copy", unit: "pcs", reorderLevel: 0 }, baseVersion: 0 }] }).results[0]!;
    expect(dup).toMatchObject({ status: "rejected", code: "duplicate_sku" });
  });

  it("pages the change log with a cursor", () => {
    const { engine } = world();
    const all = engine.pull(0);
    expect(all.changes.length).toBe(11); // 6 products + 5 opening stock movements
    expect(all.more).toBe(false);
    expect(engine.pull(all.cursor).changes).toEqual([]);
  });

  it("refuses malformed requests", () => {
    const { engine } = world();
    expect(code(() => engine.push({ deviceId: "x", ops: [] }))).toBe("invalid_device");
    expect(engine.push({ deviceId: "dev-a1", ops: [{ opId: "no", kind: "movement" } as unknown as Op] }).results[0]).toMatchObject({ status: "rejected", code: "invalid_op" });
  });
});

describe("Replica (device)", () => {
  it("pulls the catalogue on first sync", async () => {
    const { device } = world();
    const { replica } = device("a");
    expect(replica.products()).toEqual([]);
    await replica.sync();
    expect(replica.products()).toHaveLength(6);
    expect(olive(replica)).toMatchObject({ stock: 42, pending: false });
  });

  it("records movements offline, shows them at once, and sends them later", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    transport.online = false;
    replica.record({ productId: olive(replica).id, type: "issue", qty: 5 });
    expect(olive(replica).stock).toBe(37);
    await replica.sync();
    expect(replica.status).toBe("offline");
    expect(replica.outbox).toHaveLength(1);
    expect(store.stockOf("prod-001")).toBe(42);

    transport.online = true;
    await replica.sync();
    expect(replica.outbox).toHaveLength(0);
    expect(store.stockOf("prod-001")).toBe(37);
    expect(olive(replica)).toMatchObject({ stock: 37, pending: false });
  });

  it("keeps queued work across a restart (persistence)", async () => {
    const { device } = world();
    const first = device("a");
    await first.replica.sync();
    first.transport.online = false;
    first.replica.record({ productId: "prod-001", type: "receive", qty: 8 });
    const restarted = device("a", first.storage);
    expect(restarted.replica.outbox).toHaveLength(1);
    expect(olive(restarted.replica).stock).toBe(50);
  });

  it("refuses an issue larger than the local stock", async () => {
    const { device } = world();
    const { replica } = device("a");
    await replica.sync();
    expect(code(() => replica.record({ productId: "prod-005", type: "issue", qty: 10 }))).toBe("insufficient_stock");
  });

  it("reports a conflict when two offline devices sell the last units", async () => {
    const { device, store } = world();
    const a = device("a");
    const b = device("b");
    await a.replica.sync();
    await b.replica.sync();
    a.transport.online = false;
    b.transport.online = false;
    // 9 boxes of dates: each device sells 6 while offline. Both are valid locally.
    a.replica.record({ productId: "prod-005", type: "issue", qty: 6 });
    b.replica.record({ productId: "prod-005", type: "issue", qty: 6 });
    a.transport.online = true;
    b.transport.online = true;
    await a.replica.sync();
    await b.replica.sync();
    expect(store.stockOf("prod-005")).toBe(3);
    expect(a.replica.conflicts).toHaveLength(0);
    expect(b.replica.conflicts).toHaveLength(1);
    expect(b.replica.conflicts[0]).toMatchObject({ code: "insufficient_stock" });
    expect(b.replica.outbox).toHaveLength(0);
    // Device B now shows the true server stock, not its optimistic guess.
    expect(b.replica.products().find((p) => p.id === "prod-005")!.stock).toBe(3);
  });

  it("does not lose or double-apply an operation when the connection drops after push", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    replica.record({ productId: "prod-001", type: "issue", qty: 2 });
    const realPull = transport.pull.bind(transport);
    transport.pull = () => Promise.reject(new (class extends Error {})("network reset"));
    await replica.sync();
    expect(replica.status).toBe("error");
    expect(replica.outbox).toHaveLength(1); // still queued
    expect(store.stockOf("prod-001")).toBe(40); // but already applied on the server
    transport.pull = realPull;
    await replica.sync(); // re-sent: server says duplicate
    expect(store.stockOf("prod-001")).toBe(40);
    expect(replica.outbox).toHaveLength(0);
    expect(olive(replica).stock).toBe(40);
  });

  it("adds and edits products offline, folding repeated edits into one operation", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    transport.online = false;
    const id = replica.addProduct({ sku: "zit-500", name: "Green olives 500 g", unit: "jar", reorderLevel: 5 });
    replica.editProduct(id, { sku: "ZIT-500", name: "Green olives 500 g (pitted)", unit: "jar", reorderLevel: 6 });
    expect(replica.outbox).toHaveLength(1);
    expect(code(() => replica.addProduct({ sku: "ZIT-500", name: "Dup", unit: "jar", reorderLevel: 1 }))).toBe("duplicate_sku");
    transport.online = true;
    await replica.sync();
    expect(store.getProduct(id)).toMatchObject({ name: "Green olives 500 g (pitted)", reorderLevel: 6, version: 1 });
  });

  it("rejects a stale product edit from the second device", async () => {
    const { device } = world();
    const a = device("a");
    const b = device("b");
    await a.replica.sync();
    await b.replica.sync();
    a.replica.editProduct("prod-003", { sku: "HAR-200", name: "Harissa 200 g (new label)", unit: "jar", reorderLevel: 15 });
    b.replica.editProduct("prod-003", { sku: "HAR-200", name: "Harissa 200 g", unit: "jar", reorderLevel: 30 });
    await a.replica.sync();
    await b.replica.sync();
    expect(b.replica.conflicts[0]).toMatchObject({ code: "version_conflict" });
    expect(b.replica.products().find((p) => p.id === "prod-003")).toMatchObject({ name: "Harissa 200 g (new label)", reorderLevel: 15 });
    b.replica.dismissConflict(0);
    expect(b.replica.conflicts).toHaveLength(0);
  });
});
