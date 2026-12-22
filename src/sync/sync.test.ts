import { beforeEach, describe, expect, it } from "vitest";
import {
  RuleError, isValidGtin, stockByWarehouse, stockKey, stockLevels, stockStatus,
  validateMovement, validateProduct, validatePurchaseOrder, validateSupplier, validateTransfer, validateWarehouse,
} from "../domain/inventory.ts";
import { can } from "../domain/permissions.ts";
import type { Actor } from "../domain/permissions.ts";
import { MemoryServerStore, SyncEngine } from "./engine.ts";
import { ADMIN, CLERK, MANAGER, product, seedFixture } from "./fixtures.ts";
import type { Op } from "./protocol.ts";
import { Replica, describeOp } from "./replica.ts";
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
const NOW = () => new Date("2027-01-04T09:00:00Z");

function world() {
  const store = new MemoryServerStore();
  const engine = new SyncEngine(store, NOW);
  seedFixture(engine);
  const device = (name: string, storage = kv(), who: Actor | null = MANAGER) => {
    const actor = { current: who };
    const transport = new InProcessTransport(engine, () => actor.current);
    const replica = new Replica({ transport, storage, storageKey: `sp-${name}`, deviceId: `device-${name}`, newId, now: NOW, actor: () => actor.current });
    return { replica, transport, storage, actor };
  };
  const push = (ops: Op[], who: Actor = MANAGER) => engine.push({ deviceId: "dev-a1", ops }, who).results;
  return { store, engine, device, push };
}

const mv = (id: string, productId: string, type: "receive" | "issue" | "adjust", qty: number, warehouseId = "wh-main", note = ""): Op =>
  ({ opId: `op-${id}`, kind: "movement", movement: { id: `mv-${id}`, productId, warehouseId, type, qty, note, createdAt: "2027-01-04T08:00:00Z" } });
const olive = (r: Replica) => r.view().products.find((p) => p.sku === "OLV-1L")!;

beforeEach(() => { n = 0; });

describe("inventory rules", () => {
  it("derives stock per product and per warehouse, transfers included, and classifies it", () => {
    const moves = [
      { productId: "a", warehouseId: "w1", type: "receive" as const, qty: 10 },
      { productId: "a", warehouseId: "w1", type: "issue" as const, qty: 3 },
      { productId: "a", warehouseId: "w1", type: "adjust" as const, qty: -2 },
      { productId: "a", warehouseId: "w1", type: "transfer_out" as const, qty: 4 },
      { productId: "a", warehouseId: "w2", type: "transfer_in" as const, qty: 4 },
    ];
    expect(stockLevels(moves).get("a")).toBe(5);
    expect(stockByWarehouse(moves).get(stockKey("a", "w1"))).toBe(1);
    expect(stockByWarehouse(moves).get(stockKey("a", "w2"))).toBe(4);
    expect(stockStatus(0, 5)).toBe("out");
    expect(stockStatus(5, 5)).toBe("low");
    expect(stockStatus(6, 5)).toBe("ok");
  });

  it("normalises and validates products, including barcode check digits", () => {
    expect(validateProduct({ ...product(" olv-1l ", " Olive  oil ", "", 3), category: " ", barcode: " 4006381333931 " })).toEqual({
      sku: "OLV-1L", name: "Olive oil", unit: "pcs", reorderLevel: 3, category: "Uncategorised", barcode: "4006381333931",
      supplierId: "sup-test01", priceMinor: 1000, costMinor: 600, active: true,
    });
    expect(isValidGtin("4006381333931")).toBe(true);
    expect(code(() => validateProduct(product("AB", "Oil", "pcs", 1, { barcode: "4006381333932" })))).toBe("invalid_barcode");
    expect(validateProduct(product("AB", "Oil", "pcs", 1, { barcode: "int-0042" })).barcode).toBe("INT-0042");
    expect(code(() => validateProduct(product("a b", "Oil", "pcs", 1)))).toBe("invalid_sku");
    expect(code(() => validateProduct(product("AB", "O", "pcs", 1)))).toBe("invalid_name");
    expect(code(() => validateProduct(product("AB", "Oil", "pcs", -1)))).toBe("invalid_reorder");
    expect(code(() => validateProduct(product("AB", "Oil", "pcs", 1, { priceMinor: -5 })))).toBe("invalid_amount");
  });

  it("validates movements and never lets stock go negative", () => {
    const m = (type: "receive" | "issue" | "adjust", qty: number, note?: string) => ({ productId: "a", warehouseId: "w", type, qty, ...(note ? { note } : {}) });
    expect(validateMovement(m("issue", 5), 5)).toEqual({ qty: 5, note: "" });
    expect(code(() => validateMovement(m("issue", 6), 5))).toBe("insufficient_stock");
    expect(code(() => validateMovement(m("receive", 0), 5))).toBe("invalid_qty");
    expect(code(() => validateMovement(m("receive", 1.5), 5))).toBe("invalid_qty");
    expect(code(() => validateMovement(m("adjust", -2), 5))).toBe("note_required");
    expect(code(() => validateMovement(m("adjust", -6, "count"), 5))).toBe("insufficient_stock");
  });

  it("validates transfers, suppliers, locations and purchase orders", () => {
    const t = { productId: "a", fromWarehouseId: "w1", toWarehouseId: "w2", qty: 3 };
    expect(validateTransfer(t, 3)).toEqual({ qty: 3, note: "" });
    expect(code(() => validateTransfer({ ...t, toWarehouseId: "w1" }, 9))).toBe("same_warehouse");
    expect(code(() => validateTransfer(t, 2))).toBe("insufficient_stock");
    expect(code(() => validateSupplier({ name: "Acme", contact: "", email: "not-an-email", phone: "", leadTimeDays: 3, active: true }))).toBe("invalid_email");
    expect(code(() => validateSupplier({ name: "Acme", contact: "", email: "", phone: "", leadTimeDays: 400, active: true }))).toBe("invalid_lead_time");
    expect(validateWarehouse({ code: "sh-2", name: "Second shop", kind: "shop", active: true }).code).toBe("SH-2");
    const po = { supplierId: "s", warehouseId: "w", note: "", expectedOn: "", lines: [{ productId: "a", qty: 5, unitCostMinor: 100 }] };
    expect(validatePurchaseOrder(po).lines).toHaveLength(1);
    expect(code(() => validatePurchaseOrder({ ...po, lines: [] }))).toBe("invalid_lines");
    expect(code(() => validatePurchaseOrder({ ...po, lines: [...po.lines, ...po.lines] }))).toBe("duplicate_line");
    expect(code(() => validatePurchaseOrder({ ...po, lines: [{ productId: "a", qty: 0, unitCostMinor: 1 }] }))).toBe("invalid_qty");
  });

  it("grants each role only its own actions", () => {
    expect(can("clerk", "stock.issue")).toBe(true);
    expect(can("clerk", "po.receive")).toBe(true);
    expect(can("clerk", "stock.adjust")).toBe(false);
    expect(can("clerk", "product.write")).toBe(false);
    expect(can("manager", "po.order")).toBe(true);
    expect(can("manager", "warehouse.write")).toBe(false);
    expect(can("admin", "users.manage")).toBe(true);
    expect(can(undefined, "stock.issue")).toBe(false);
  });
});

describe("SyncEngine (server)", () => {
  it("applies operations and treats re-sent ones as duplicates", () => {
    const { push, store } = world();
    const op = mv("123456", "prod-001", "issue", 2);
    expect(push([op])[0]!.status).toBe("applied");
    expect(push([op])[0]!.status).toBe("duplicate");
    expect(store.stockOf("prod-001", "wh-main")).toBe(40);
  });

  it("rejects one bad operation without blocking the others", () => {
    const { push } = world();
    const r = push([mv("bad001", "prod-006", "issue", 1), mv("ok0001", "prod-001", "issue", 1)]);
    expect(r.map((x) => x.status)).toEqual(["rejected", "applied"]);
    expect(r[0]).toMatchObject({ code: "insufficient_stock" });
  });

  it("detects conflicting edits by version, and duplicate SKUs and barcodes", () => {
    const { push } = world();
    const edit = (opId: string, name: string, baseVersion: number, extra = {}) =>
      push([{ opId, kind: "upsert", entity: "product", baseVersion, record: { id: "prod-001", ...product("OLV-1L", name, "bottle", 10, extra) } }])[0]!;
    expect(edit("op-edit01", "Olive oil extra virgin 1 L", 1, { barcode: "4006381333931" }).status).toBe("applied");
    expect(edit("op-edit02", "Olive oil (stale edit)", 1)).toMatchObject({ status: "rejected", code: "version_conflict" });
    const add = (opId: string, sku: string, barcode = "") =>
      push([{ opId, kind: "upsert", entity: "product", baseVersion: 0, record: { id: `p-${opId}`, ...product(sku, "Copy", "pcs", 0, { barcode }) } }])[0]!;
    expect(add("op-dup001", "OLV-1L")).toMatchObject({ status: "rejected", code: "duplicate_sku" });
    expect(add("op-dup002", "NEW-1", "4006381333931")).toMatchObject({ status: "rejected", code: "duplicate_barcode" });
  });

  it("pages the change log with a cursor", () => {
    const { engine } = world();
    const all = engine.pull(0);
    expect(all.changes.length).toBe(14); // 2 locations + 1 supplier + 6 products + 5 opening stock movements
    expect(all.more).toBe(false);
    expect(engine.pull(all.cursor).changes).toEqual([]);
  });

  it("refuses malformed requests", () => {
    const { engine, push } = world();
    expect(code(() => engine.push({ deviceId: "x", ops: [] }, ADMIN))).toBe("invalid_device");
    expect(push([{ opId: "no", kind: "movement" } as unknown as Op])[0]).toMatchObject({ status: "rejected", code: "invalid_op" });
    expect(push([{ opId: "op-weird1", kind: "teleport" } as unknown as Op])[0]).toMatchObject({ status: "rejected", code: "invalid_op" });
  });

  it("enforces roles on the server and stamps the signed-in user, not the device's claim", () => {
    const { push, store } = world();
    expect(push([mv("adj001", "prod-001", "adjust", -1, "wh-main", "count")], CLERK)[0]).toMatchObject({ code: "forbidden" });
    expect(push([{ opId: "op-prod01", kind: "upsert", entity: "product", baseVersion: 0, record: { id: "p-clerk1", ...product("CLK-1", "Clerk product", "pcs", 0) } }], CLERK)[0]).toMatchObject({ code: "forbidden" });
    expect(push([{ opId: "op-wh0001", kind: "upsert", entity: "warehouse", baseVersion: 0, record: { id: "wh-new01", code: "NEW", name: "New", kind: "shop", active: true } }], MANAGER)[0]).toMatchObject({ code: "forbidden" });
    const forged = { ...mv("sale01", "prod-001", "issue", 1), movement: { ...(mv("sale01", "prod-001", "issue", 1) as Extract<Op, { kind: "movement" }>).movement, userId: "u-admin" } } as unknown as Op;
    expect(push([forged], CLERK)[0]!.status).toBe("applied");
    expect(store.movements.get("mv-sale01")).toMatchObject({ userId: "u-clerk", deviceId: "dev-a1" });
  });

  it("moves stock between locations atomically and refuses more than the source holds", () => {
    const { push, store } = world();
    const tr = (id: string, qty: number): Op => ({ opId: `op-${id}`, kind: "transfer", transfer: { id, productId: "prod-001", fromWarehouseId: "wh-main", toWarehouseId: "wh-shop", qty, note: "", createdAt: "2027-01-04T08:00:00Z" } });
    expect(push([tr("tr-000001", 10)], CLERK)[0]!.status).toBe("applied");
    expect(push([tr("tr-000001", 10)], CLERK)[0]!.status).toBe("duplicate");
    expect(store.stockOf("prod-001", "wh-main")).toBe(32);
    expect(store.stockOf("prod-001", "wh-shop")).toBe(10);
    expect(push([tr("tr-000002", 33)], CLERK)[0]).toMatchObject({ code: "insufficient_stock" });
    expect(store.stockOf("prod-001", "wh-main")).toBe(32);
  });

  it("runs the purchase order workflow: draft, order, receive into stock", () => {
    const { push, store } = world();
    const draft = (opId: string, baseVersion: number, qty: number): Op => ({
      opId, kind: "upsert", entity: "purchaseOrder", baseVersion,
      record: { id: "po-000001", supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: "prod-006", qty, unitCostMinor: 300 }] },
    });
    const act = (opId: string, action: "order" | "cancel" | "receive", baseVersion: number, who: Actor = MANAGER) =>
      push([{ opId, kind: "po", poId: "po-000001", action, baseVersion, at: "2027-01-04T08:30:00Z" }], who)[0]!;
    expect(push([draft("op-po0001", 0, 24)], CLERK)[0]).toMatchObject({ code: "forbidden" });
    expect(push([draft("op-po0001", 0, 24)])[0]!.status).toBe("applied");
    expect(store.getRecord("purchaseOrder", "po-000001")).toMatchObject({ number: "PO-0001", status: "draft", createdBy: "u-manager" });
    expect(push([draft("op-po0002", 1, 30)])[0]!.status).toBe("applied");
    expect(act("op-po0003", "receive", 2)).toMatchObject({ code: "invalid_status" });
    expect(act("op-po0004", "order", 1)).toMatchObject({ code: "version_conflict" });
    expect(act("op-po0005", "order", 2).status).toBe("applied");
    expect(push([draft("op-po0006", 3, 40)])[0]).toMatchObject({ code: "po_locked" });
    expect(act("op-po0007", "receive", 3, CLERK).status).toBe("applied");
    expect(store.stockOf("prod-006", "wh-main")).toBe(30);
    expect(store.movements.get("po-000001-r0")).toMatchObject({ ref: "PO-0001", userId: "u-clerk", type: "receive" });
    expect(act("op-po0008", "receive", 4)).toMatchObject({ code: "invalid_status" });
    expect(act("op-po0009", "cancel", 4)).toMatchObject({ code: "invalid_status" });
  });

  it("refuses to close a location that still holds stock, and to move archived products", () => {
    const { push } = world();
    const close = (opId: string, id: string, code: string, base: number) =>
      push([{ opId, kind: "upsert", entity: "warehouse", baseVersion: base, record: { id, code, name: "Closing", kind: "shop", active: false } }], ADMIN)[0]!;
    expect(close("op-close1", "wh-main", "MAIN", 1)).toMatchObject({ code: "warehouse_not_empty" });
    expect(close("op-close2", "wh-shop", "SHOP", 1).status).toBe("applied");
    expect(push([mv("shop01", "prod-001", "receive", 1, "wh-shop")])[0]).toMatchObject({ code: "inactive_warehouse" });
    expect(push([{ opId: "op-arch01", kind: "upsert", entity: "product", baseVersion: 1, record: { id: "prod-002", ...product("CSC-1KG", "Couscous", "bag", 20, { active: false }) } }])[0]!.status).toBe("applied");
    expect(push([mv("arch02", "prod-002", "issue", 1)])[0]).toMatchObject({ code: "inactive_product" });
  });
});

describe("Replica (device)", () => {
  it("pulls the catalogue on first sync", async () => {
    const { device } = world();
    const { replica } = device("a");
    expect(replica.view().products).toEqual([]);
    await replica.sync();
    expect(replica.view().products).toHaveLength(6);
    expect(replica.view().warehouses.map((w) => w.code)).toEqual(["MAIN", "SHOP"]);
    expect(olive(replica)).toMatchObject({ stock: 42, pending: false, byWarehouse: { "wh-main": 42 } });
  });

  it("records movements offline, shows them at once, and sends them later", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    transport.online = false;
    replica.record({ productId: olive(replica).id, warehouseId: "wh-main", type: "issue", qty: 5 });
    expect(olive(replica).stock).toBe(37);
    expect(replica.view().movements[0]).toMatchObject({ pending: true, userId: "u-manager" });
    await replica.sync();
    expect(replica.status).toBe("offline");
    expect(replica.outbox).toHaveLength(1);
    expect(store.stockOf("prod-001", "wh-main")).toBe(42);

    transport.online = true;
    await replica.sync();
    expect(replica.outbox).toHaveLength(0);
    expect(store.stockOf("prod-001", "wh-main")).toBe(37);
    expect(olive(replica)).toMatchObject({ stock: 37, pending: false });
  });

  it("syncOrThrow reports a failed sync to the caller instead of a silent success", async () => {
    const { device } = world();
    const { replica, transport } = device("a");
    transport.online = false;
    await expect(replica.syncOrThrow()).rejects.toThrow("No connection to the server.");
    expect(replica.hasData).toBe(false);
    transport.online = true;
    await expect(replica.syncOrThrow()).resolves.toBeUndefined();
    expect(replica.hasData).toBe(true);
  });

  it("keeps queued work across a restart (persistence)", async () => {
    const { device } = world();
    const first = device("a");
    await first.replica.sync();
    first.transport.online = false;
    first.replica.record({ productId: "prod-001", warehouseId: "wh-main", type: "receive", qty: 8 });
    const restarted = device("a", first.storage);
    expect(restarted.replica.outbox).toHaveLength(1);
    expect(olive(restarted.replica).stock).toBe(50);
  });

  it("refuses an issue larger than the local stock, and work the user's role does not allow", async () => {
    const { device } = world();
    const { replica, actor } = device("a");
    await replica.sync();
    expect(code(() => replica.record({ productId: "prod-005", warehouseId: "wh-main", type: "issue", qty: 10 }))).toBe("insufficient_stock");
    actor.current = CLERK;
    expect(code(() => replica.record({ productId: "prod-001", warehouseId: "wh-main", type: "adjust", qty: -1, note: "count" }))).toBe("forbidden");
    expect(code(() => replica.save("supplier", { name: "Nope", contact: "", email: "", phone: "", leadTimeDays: 1, active: true }))).toBe("forbidden");
    actor.current = null;
    expect(code(() => replica.record({ productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: 1 }))).toBe("signed_out");
    await replica.sync();
    expect(replica.status).toBe("signed_out");
  });

  it("reports a conflict when two offline devices sell the last units", async () => {
    const { device, store } = world();
    const a = device("a");
    const b = device("b", kv(), CLERK);
    await a.replica.sync();
    await b.replica.sync();
    a.transport.online = false;
    b.transport.online = false;
    // 9 boxes of dates: each device sells 6 while offline. Both are valid locally.
    a.replica.record({ productId: "prod-005", warehouseId: "wh-main", type: "issue", qty: 6 });
    b.replica.record({ productId: "prod-005", warehouseId: "wh-main", type: "issue", qty: 6 });
    a.transport.online = true;
    b.transport.online = true;
    await a.replica.sync();
    await b.replica.sync();
    expect(store.stockOf("prod-005", "wh-main")).toBe(3);
    expect(a.replica.conflicts).toHaveLength(0);
    expect(b.replica.conflicts).toHaveLength(1);
    expect(b.replica.conflicts[0]).toMatchObject({ code: "insufficient_stock" });
    expect(describeOp(b.replica.conflicts[0]!.op, b.replica.view())).toBe("Sale: 6 × Deglet Nour dates 500 g at Main warehouse");
    expect(b.replica.outbox).toHaveLength(0);
    // Device B now shows the true server stock, not its optimistic guess.
    expect(b.replica.view().products.find((p) => p.id === "prod-005")!.stock).toBe(3);
  });

  it("does not lose or double-apply an operation when the connection drops after push", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    replica.record({ productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: 2 });
    const realPull = transport.pull.bind(transport);
    transport.pull = () => Promise.reject(new (class extends Error {})("network reset"));
    await replica.sync();
    expect(replica.status).toBe("error");
    expect(replica.outbox).toHaveLength(1); // still queued
    expect(store.stockOf("prod-001", "wh-main")).toBe(40); // but already applied on the server
    transport.pull = realPull;
    await replica.sync(); // re-sent: server says duplicate
    expect(store.stockOf("prod-001", "wh-main")).toBe(40);
    expect(replica.outbox).toHaveLength(0);
    expect(olive(replica).stock).toBe(40);
  });

  it("adds and edits products offline, folding repeated edits into one operation", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    transport.online = false;
    const id = replica.save("product", product("zit-500", "Green olives 500 g", "jar", 5));
    replica.save("product", product("ZIT-500", "Green olives 500 g (pitted)", "jar", 6), id);
    expect(replica.outbox).toHaveLength(1);
    expect(code(() => replica.save("product", product("ZIT-500", "Dup", "jar", 1)))).toBe("duplicate_sku");
    transport.online = true;
    await replica.sync();
    expect(store.getRecord("product", id)).toMatchObject({ name: "Green olives 500 g (pitted)", reorderLevel: 6, version: 1 });
  });

  it("rejects a stale product edit from the second device", async () => {
    const { device } = world();
    const a = device("a");
    const b = device("b");
    await a.replica.sync();
    await b.replica.sync();
    a.replica.save("product", product("HAR-200", "Harissa 200 g (new label)", "jar", 15), "prod-003");
    b.replica.save("product", product("HAR-200", "Harissa 200 g", "jar", 30), "prod-003");
    await a.replica.sync();
    await b.replica.sync();
    expect(b.replica.conflicts[0]).toMatchObject({ code: "version_conflict" });
    expect(b.replica.view().products.find((p) => p.id === "prod-003")).toMatchObject({ name: "Harissa 200 g (new label)", reorderLevel: 15 });
    b.replica.dismissConflict(0);
    expect(b.replica.conflicts).toHaveLength(0);
  });

  it("creates, places and receives a purchase order entirely offline, then syncs it in order", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a");
    await replica.sync();
    transport.online = false;
    const id = replica.save("purchaseOrder", { supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: "prod-006", qty: 12, unitCostMinor: 300 }] });
    replica.poAction(id, "order");
    expect(code(() => replica.save("purchaseOrder", { supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: "prod-006", qty: 1, unitCostMinor: 1 }] }, id))).toBe("po_locked");
    replica.poAction(id, "receive");
    expect(replica.view().orders.find((o) => o.id === id)).toMatchObject({ status: "received", pending: true, number: "" });
    expect(replica.view().stock("prod-006", "wh-main")).toBe(12);
    expect(replica.outbox.map((o) => describeOp(o, replica.view()))).toEqual(["New purchase order: new order", "Place new order", "Receive new order"]);
    transport.online = true;
    await replica.sync();
    expect(replica.conflicts).toEqual([]);
    expect(store.getRecord("purchaseOrder", id)).toMatchObject({ status: "received", number: "PO-0001", version: 3 });
    expect(replica.view().orders[0]).toMatchObject({ number: "PO-0001", pending: false });
    expect(store.stockOf("prod-006", "wh-main")).toBe(12);
  });

  it("shows an offline transfer at once in both locations", async () => {
    const { device, store } = world();
    const { replica, transport } = device("a", kv(), CLERK);
    await replica.sync();
    transport.online = false;
    replica.transfer({ productId: "prod-001", fromWarehouseId: "wh-main", toWarehouseId: "wh-shop", qty: 7 });
    expect(olive(replica).byWarehouse).toEqual({ "wh-main": 35, "wh-shop": 7 });
    expect(olive(replica).stock).toBe(42);
    expect(code(() => replica.transfer({ productId: "prod-001", fromWarehouseId: "wh-main", toWarehouseId: "wh-shop", qty: 36 }))).toBe("insufficient_stock");
    transport.online = true;
    await replica.sync();
    expect(store.stockOf("prod-001", "wh-shop")).toBe(7);
  });
});
