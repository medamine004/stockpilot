// Acceptance: several devices against the real HTTP server and SQLite, with realistic concurrency
// and connections that drop at chosen moments. Every check reads the server's own database too.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth.ts";
import type { Role } from "../src/domain/permissions.ts";
import { seedFixture } from "../src/sync/fixtures.ts";
import { SyncEngine } from "../src/sync/engine.ts";
import { OfflineError } from "../src/sync/protocol.ts";
import type { PullResponse, PushRequest, PushResponse, Transport } from "../src/sync/protocol.ts";
import { Replica } from "../src/sync/replica.ts";
import { HttpTransport } from "../src/sync/transports.ts";
import { createApp } from "./app.ts";
import { nodeCrypto } from "./crypto.ts";
import { SqliteStore } from "./sqliteStore.ts";

let store: SqliteStore;
let server: Server;
let base: string;
const PW = { admin: "admin password 2027", manager: "manager password 2027", clerk: "clerk password 2027", clerk2: "second clerk 2027" };

beforeAll(async () => {
  store = new SqliteStore(":memory:");
  seedFixture(new SyncEngine(store));
  const auth = new AuthService(store, nodeCrypto);
  auth.createUser("bootstrap", { email: "admin@example.com", name: "Ada Admin", role: "admin", password: PW.admin });
  auth.createUser("bootstrap", { email: "manager@example.com", name: "Max Manager", role: "manager", password: PW.manager });
  auth.createUser("bootstrap", { email: "clerk@example.com", name: "Cleo Clerk", role: "clerk", password: PW.clerk });
  auth.createUser("bootstrap", { email: "clerk2@example.com", name: "Carl Clerk", role: "clerk", password: PW.clerk2 });
  server = createApp({ store, auth, loginLimit: { max: 100, windowMs: 60_000 } });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); store.close(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON shape in tests only
type Data = Record<string, any>;
const api = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json()) as Data };
};
const login = async (email: string, password: string) => {
  const r = await api("POST", "/api/v1/auth/login", { email, password });
  return { token: r.data.token as string, userId: r.data.user.id as string };
};

/** Wraps the real HTTP transport. `mode` decides what the "network" does on the next calls. */
class Network implements Transport {
  mode: "up" | "down" | "lose-push-response" = "up";
  pushes = 0;
  readonly http: HttpTransport;
  token: string;
  constructor(token: string) {
    this.token = token;
    this.http = new HttpTransport(base, () => this.token);
  }
  async push(req: PushRequest): Promise<PushResponse> {
    if (this.mode === "down") throw new OfflineError();
    this.pushes++;
    const res = await this.http.push(req); // reaches the server and is applied there
    if (this.mode === "lose-push-response") { this.mode = "up"; throw new OfflineError(); } // ...but the answer never arrives
    return res;
  }
  pull(since: number): Promise<PullResponse> {
    if (this.mode === "down") return Promise.reject(new OfflineError());
    return this.http.pull(since);
  }
}

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
async function device(name: string, email: string, password: string, role: Role) {
  const s = await login(email, password);
  const net = new Network(s.token);
  const r = new Replica({ transport: net, storage: mem(), storageKey: name, deviceId: `device-${name}`, actor: () => ({ userId: s.userId, role }) });
  await r.sync();
  return { r, net, userId: s.userId, token: s.token };
}
const stockOnServer = (p: string, w: string) => store.stockOf(p, w);
const stockOn = (r: Replica, p: string, w: string) => r.view().stock(p, w);
const movementsOnServer = (productId: string) => store.changesSince(0, 100_000).filter((c) => c.kind === "movement" && c.movement.productId === productId);

describe("StockPilot acceptance: several devices, real server", () => {
  it("1. offline sales and deliveries queue on the device and apply once on reconnection", async () => {
    const shop = await device("shop-till", "clerk@example.com", PW.clerk, "clerk");
    shop.net.mode = "down";
    shop.r.record({ productId: "prod-003", warehouseId: "wh-shop", type: "receive", qty: 12, note: "Delivery note 4471" });
    shop.r.record({ productId: "prod-003", warehouseId: "wh-shop", type: "issue", qty: 5 });
    shop.r.record({ productId: "prod-003", warehouseId: "wh-shop", type: "issue", qty: 2 });
    await shop.r.sync();
    expect(shop.r.status).toBe("offline");
    expect(shop.r.outbox).toHaveLength(3);
    expect(stockOn(shop.r, "prod-003", "wh-shop")).toBe(5); // optimistic local figure
    expect(stockOnServer("prod-003", "wh-shop")).toBe(0); // nothing reached the server
    expect(() => shop.r.record({ productId: "prod-003", warehouseId: "wh-shop", type: "issue", qty: 6 })).toThrow(/Only 5 in stock/);

    shop.net.mode = "up";
    await shop.r.sync();
    expect(shop.r.status).toBe("idle");
    expect(shop.r.outbox).toHaveLength(0);
    expect(shop.r.conflicts).toHaveLength(0);
    expect(stockOnServer("prod-003", "wh-shop")).toBe(5);
    const mine = movementsOnServer("prod-003").filter((c) => c.kind === "movement" && c.movement.warehouseId === "wh-shop");
    expect(mine).toHaveLength(3);
    expect(mine.every((c) => c.kind === "movement" && c.movement.userId === shop.userId && c.movement.deviceId === "device-shop-till")).toBe(true);
  });

  it("2. four devices sell the same stock offline and sync at the same moment: no oversell, all converge", async () => {
    const devices = await Promise.all([
      device("d-manager", "manager@example.com", PW.manager, "manager"),
      device("d-clerk-a", "clerk@example.com", PW.clerk, "clerk"),
      device("d-clerk-b", "clerk2@example.com", PW.clerk2, "clerk"),
      device("d-admin", "admin@example.com", PW.admin, "admin"),
    ]);
    const oil = "prod-001";
    const start = stockOnServer(oil, "wh-main");
    expect(start).toBe(42);
    for (const d of devices) d.net.mode = "down";
    // Each device believes 42 are available and sells 15: together 60, but only 42 exist.
    for (const d of devices) d.r.record({ productId: oil, warehouseId: "wh-main", type: "issue", qty: 15 });
    for (const d of devices) d.net.mode = "up";
    await Promise.all(devices.map((d) => d.r.sync())); // concurrent HTTP pushes into one SQLite database

    const refused = devices.flatMap((d) => d.r.conflicts);
    expect(refused).toHaveLength(2);
    expect(refused.every((c) => c.code === "insufficient_stock")).toBe(true);
    expect(stockOnServer(oil, "wh-main")).toBe(42 - 2 * 15);
    expect(stockOnServer(oil, "wh-main")).toBeGreaterThanOrEqual(0);
    // Devices that synced before the others' sales landed learn about them on their next pull.
    await Promise.all(devices.map((d) => d.r.sync()));
    for (const d of devices) {
      expect(d.r.outbox).toHaveLength(0);
      expect(stockOn(d.r, oil, "wh-main")).toBe(12);
    }
  });

  it("3. concurrent edits of one product: the first wins, the second is refused and shown, both end equal", async () => {
    const a = await device("edit-a", "manager@example.com", PW.manager, "manager");
    const b = await device("edit-b", "admin@example.com", PW.admin, "admin");
    const before = a.r.view().products.find((p) => p.id === "prod-004")!;
    const input = { sku: before.sku, name: before.name, unit: before.unit, reorderLevel: before.reorderLevel, category: before.category, barcode: before.barcode, supplierId: before.supplierId, priceMinor: before.priceMinor, costMinor: before.costMinor, active: true };
    a.net.mode = "down"; b.net.mode = "down";
    a.r.save("product", { ...input, priceMinor: 1250 }, "prod-004");
    b.r.save("product", { ...input, name: "Tomato paste 400 g (tin)" }, "prod-004");
    a.net.mode = "up"; b.net.mode = "up";
    await a.r.sync();
    await b.r.sync();
    expect(a.r.conflicts).toHaveLength(0);
    expect(b.r.conflicts).toEqual([expect.objectContaining({ code: "version_conflict" })]);
    await a.r.sync();
    const pa = a.r.view().products.find((p) => p.id === "prod-004")!;
    const pb = b.r.view().products.find((p) => p.id === "prod-004")!;
    expect(pa).toEqual(pb);
    expect(pa).toMatchObject({ priceMinor: 1250, name: before.name, version: before.version + 1 });
  });

  it("4. a push whose answer is lost is resent and counted once; a replayed request is a duplicate", async () => {
    const d = await device("lossy", "clerk@example.com", PW.clerk, "clerk");
    const harissa = "prod-003";
    const before = stockOnServer(harissa, "wh-main");
    d.r.record({ productId: harissa, warehouseId: "wh-main", type: "issue", qty: 3 });
    d.net.mode = "lose-push-response";
    await d.r.sync();
    expect(d.r.status).toBe("offline");
    expect(d.r.outbox).toHaveLength(1); // the device cannot know the server applied it
    expect(stockOnServer(harissa, "wh-main")).toBe(before - 3); // ...but it did
    await d.r.sync(); // resends the same op id
    expect(d.r.outbox).toHaveLength(0);
    expect(d.r.conflicts).toHaveLength(0);
    expect(stockOnServer(harissa, "wh-main")).toBe(before - 3);
    expect(d.net.pushes).toBe(2);

    // The same request sent twice at once over HTTP (a retrying proxy, a double tap).
    const body = { deviceId: "replay-device", ops: [{ opId: "op-replay-001", kind: "movement", movement: { id: "mv-replay-001", productId: harissa, warehouseId: "wh-main", type: "issue", qty: 1, note: "", createdAt: "" } }] };
    const [r1, r2] = await Promise.all([api("POST", "/api/v1/push", body, d.token), api("POST", "/api/v1/push", body, d.token)]);
    expect([r1.data.results[0].status, r2.data.results[0].status].sort()).toEqual(["applied", "duplicate"]);
    expect(stockOnServer(harissa, "wh-main")).toBe(before - 4);
    // Same movement id under a new op id is still recognised.
    const again = await api("POST", "/api/v1/push", { ...body, ops: [{ ...body.ops[0], opId: "op-replay-002" }] }, d.token);
    expect(again.data.results[0].status).toBe("duplicate");
    expect(stockOnServer(harissa, "wh-main")).toBe(before - 4);
  });

  it("5. transfers move stock atomically and are refused when a concurrent sale took the stock", async () => {
    const wh = await device("warehouse-tab", "manager@example.com", PW.manager, "manager");
    const till = await device("till-2", "clerk2@example.com", PW.clerk2, "clerk");
    const cous = "prod-002";
    const total = () => stockOnServer(cous, "wh-main") + stockOnServer(cous, "wh-shop");
    const startMain = stockOnServer(cous, "wh-main");
    const startTotal = total();

    wh.r.transfer({ productId: cous, fromWarehouseId: "wh-main", toWarehouseId: "wh-shop", qty: 20, note: "Weekly top-up" });
    await wh.r.sync();
    expect(stockOnServer(cous, "wh-main")).toBe(startMain - 20);
    expect(stockOnServer(cous, "wh-shop")).toBe(20);
    expect(total()).toBe(startTotal);

    // Offline: the till sells most of the main stock while the warehouse plans a second transfer.
    await till.r.sync();
    wh.net.mode = "down"; till.net.mode = "down";
    const left = stockOnServer(cous, "wh-main");
    till.r.record({ productId: cous, warehouseId: "wh-main", type: "issue", qty: left - 5 });
    wh.r.transfer({ productId: cous, fromWarehouseId: "wh-main", toWarehouseId: "wh-shop", qty: 10 });
    wh.net.mode = "up"; till.net.mode = "up";
    await till.r.sync();
    await wh.r.sync();
    expect(wh.r.conflicts).toEqual([expect.objectContaining({ code: "insufficient_stock" })]);
    expect(stockOnServer(cous, "wh-main")).toBe(5);
    expect(stockOnServer(cous, "wh-shop")).toBe(20);
    // A refused transfer leaves no half behind.
    const halves = movementsOnServer(cous).filter((c) => c.kind === "movement" && c.movement.type.startsWith("transfer"));
    expect(halves).toHaveLength(2);
    expect(stockOn(wh.r, cous, "wh-main")).toBe(5);
  });

  it("6. purchase orders: numbered by the server, received once even if two devices receive it", async () => {
    const mgr = await device("po-manager", "manager@example.com", PW.manager, "manager");
    const tea = "prod-006";
    const poId = mgr.r.save("purchaseOrder", { supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: tea, qty: 24, unitCostMinor: 550 }] });
    mgr.r.poAction(poId, "order");
    await mgr.r.sync();
    const po = mgr.r.view().orders.find((o) => o.id === poId)!;
    expect(po).toMatchObject({ status: "ordered", version: 2 });
    expect(po.number).toMatch(/^PO-\d{4}$/);

    const c1 = await device("dock-1", "clerk@example.com", PW.clerk, "clerk");
    const c2 = await device("dock-2", "clerk2@example.com", PW.clerk2, "clerk");
    c1.net.mode = "down"; c2.net.mode = "down";
    c1.r.poAction(poId, "receive");
    c2.r.poAction(poId, "receive");
    c1.net.mode = "up"; c2.net.mode = "up";
    await Promise.all([c1.r.sync(), c2.r.sync()]);
    expect([...c1.r.conflicts, ...c2.r.conflicts]).toEqual([expect.objectContaining({ code: "version_conflict" })]);
    expect(stockOnServer(tea, "wh-main")).toBe(24);
    const receipts = movementsOnServer(tea).filter((c) => c.kind === "movement" && c.movement.ref === po.number);
    expect(receipts).toHaveLength(1);
    // Receiving again, or cancelling a received order, is refused.
    await mgr.r.sync();
    expect(() => mgr.r.poAction(poId, "cancel")).toThrow(/received/);
    expect(() => c1.r.save("purchaseOrder", { supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: tea, qty: 1, unitCostMinor: 1 }] })).toThrow();
  });

  it("7. the server enforces roles and identity whatever the device sends", async () => {
    const clerk = await login("clerk@example.com", PW.clerk);
    const push = (ops: unknown[]) => api("POST", "/api/v1/push", { deviceId: "tampered-01", ops }, clerk.token);
    const res = await push([
      { opId: "op-perm-001", kind: "upsert", entity: "product", baseVersion: 0, record: { id: "prod-hack1", sku: "HACK-1", name: "Free stuff", unit: "pc", reorderLevel: 0, category: "", barcode: "", supplierId: "", priceMinor: 0, costMinor: 0, active: true } },
      { opId: "op-perm-002", kind: "movement", movement: { id: "mv-perm-002", productId: "prod-001", warehouseId: "wh-main", type: "adjust", qty: 500, note: "count", createdAt: "" } },
      { opId: "op-perm-003", kind: "upsert", entity: "warehouse", baseVersion: 0, record: { id: "wh-hack01", code: "HK", name: "Hack", kind: "shop", active: true } },
      { opId: "op-perm-004", kind: "upsert", entity: "purchaseOrder", baseVersion: 0, record: { id: "po-hack01", supplierId: "sup-test01", warehouseId: "wh-main", note: "", expectedOn: "", lines: [{ productId: "prod-001", qty: 1, unitCostMinor: 1 }] } },
      { opId: "op-perm-005", kind: "movement", movement: { id: "mv-perm-005", productId: "prod-001", warehouseId: "wh-main", type: "receive", qty: 1, note: "", createdAt: "", userId: "u-someone-else", deviceId: "other-device" } },
    ]);
    expect(res.status).toBe(200);
    expect(res.data.results.map((r: Data) => r.code ?? r.status)).toEqual(["forbidden", "forbidden", "forbidden", "forbidden", "applied"]);
    const stamped = movementsOnServer("prod-001").find((c) => c.kind === "movement" && c.movement.id === "mv-perm-005");
    expect(stamped?.kind === "movement" && stamped.movement).toMatchObject({ userId: clerk.userId, deviceId: "tampered-01" });
    expect((await api("GET", "/api/v1/users", undefined, clerk.token)).status).toBe(403);
  });

  it("8. malformed operations are refused one by one; valid ones in the same batch still apply", async () => {
    const mgr = await login("manager@example.com", PW.manager);
    const before = stockOnServer("prod-001", "wh-main");
    const res = await api("POST", "/api/v1/push", { deviceId: "fuzz-device", ops: [
      null,
      { opId: "op-bad-001", kind: "movement", movement: { id: "mv-bad-001", productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: -4 } },
      { opId: "op-bad-002", kind: "movement", movement: { id: "mv-bad-002", productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: 1.5 } },
      { opId: "op-bad-003", kind: "movement", movement: { id: "mv-bad-003", productId: "prod-nope", warehouseId: "wh-main", type: "issue", qty: 1 } },
      { opId: "op-bad-004", kind: "upsert", entity: "purchaseOrder", baseVersion: 0, record: { id: "po-bad-004", supplierId: "sup-test01", warehouseId: "wh-main", lines: [null] } },
      { opId: "op-bad-005", kind: "transfer", transfer: { id: "tr-bad-005", productId: "prod-001", fromWarehouseId: "wh-main", toWarehouseId: "wh-main", qty: 1 } },
      { opId: "op-bad-006", kind: "upsert", entity: "__proto__", baseVersion: 0, record: { id: "x-bad-006" } },
      { opId: "op-good-01", kind: "movement", movement: { id: "mv-good-01", productId: "prod-001", warehouseId: "wh-main", type: "receive", qty: 2, note: "", createdAt: "" } },
    ] }, mgr.token);
    expect(res.status).toBe(200);
    expect(res.data.results.map((r: Data) => r.code ?? r.status))
      .toEqual(["invalid_op", "invalid_qty", "invalid_qty", "unknown_product", "invalid_lines", "same_warehouse", "forbidden", "applied"]);
    expect(stockOnServer("prod-001", "wh-main")).toBe(before + 2);
    expect((await api("POST", "/api/v1/push", { deviceId: "fuzz-device", ops: new Array(201).fill(null) }, mgr.token)).status).toBe(400);
    expect((await api("GET", "/api/v1/health")).status).toBe(200); // server still up
  });

  it("9. after everything, a new device and every old one agree with the server's database", async () => {
    const fresh = await device("fresh-device", "admin@example.com", PW.admin, "admin");
    const view = fresh.r.view();
    for (const p of view.products) {
      for (const w of view.warehouses) {
        expect(stockOn(fresh.r, p.id, w.id), `${p.sku} at ${w.code}`).toBe(stockOnServer(p.id, w.id));
        expect(stockOnServer(p.id, w.id)).toBeGreaterThanOrEqual(0);
      }
    }
    const serverMovements = store.changesSince(0, 100_000).filter((c) => c.kind === "movement").length;
    expect(view.movements).toHaveLength(serverMovements);
  });

  it("10. recovers from a dead network and an expired session without losing queued work", async () => {
    const d = await device("recover", "clerk@example.com", PW.clerk, "clerk");
    const dates = "prod-005";
    const before = stockOnServer(dates, "wh-main");
    d.net.mode = "down";
    d.r.record({ productId: dates, warehouseId: "wh-main", type: "issue", qty: 1 });
    for (let i = 0; i < 3; i++) await d.r.sync();
    expect(d.r.status).toBe("offline");
    expect(d.r.lastError).toMatch(/offline|connection|network/i);
    expect(d.r.outbox).toHaveLength(1);

    d.net.mode = "up";
    await api("POST", "/api/v1/auth/logout", undefined, d.token); // session ends while the device is offline
    d.r.record({ productId: dates, warehouseId: "wh-main", type: "issue", qty: 1 });
    await d.r.sync();
    expect(d.r.status).toBe("signed_out");
    expect(d.r.outbox).toHaveLength(2);
    expect(stockOnServer(dates, "wh-main")).toBe(before);

    d.net.token = (await login("clerk@example.com", PW.clerk)).token; // the user signs in again
    await d.r.sync();
    expect(d.r.status).toBe("idle");
    expect(d.r.outbox).toHaveLength(0);
    expect(stockOnServer(dates, "wh-main")).toBe(before - 2);
  });
});
