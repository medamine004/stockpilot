// Integration: real HTTP server, real SQLite, real Replica clients over HTTP.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Replica } from "../src/sync/replica.ts";
import { HttpTransport } from "../src/sync/transports.ts";
import { createApp } from "./app.ts";
import { SqliteStore } from "./sqliteStore.ts";

const TOKEN = "test-device-token-0123456789";
let store: SqliteStore;
let server: Server;
let base: string;

beforeAll(async () => {
  store = new SqliteStore(":memory:");
  server = createApp({ store, tokens: [TOKEN] });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); store.close(); });

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const replica = (name: string, token = TOKEN) =>
  new Replica({ transport: new HttpTransport(base, token), storage: mem(), storageKey: name, deviceId: `device-${name}` });

describe("StockPilot API", () => {
  it("rejects requests without a valid token", async () => {
    expect((await fetch(`${base}/api/v1/pull?since=0`)).status).toBe(401);
    expect((await fetch(`${base}/api/v1/pull?since=0`, { headers: { Authorization: "Bearer wrong-token" } })).status).toBe(401);
    const bad = replica("intruder", "x".repeat(28));
    await bad.sync();
    expect(bad.status).toBe("error");
    expect(bad.lastError).toMatch(/invalid device token/);
  });

  it("refuses to start with a weak token", () => {
    expect(() => createApp({ store, tokens: ["short"] })).toThrow(/24\+ characters/);
  });

  it("syncs two devices through SQLite and resolves an oversell", async () => {
    const office = replica("office");
    const id = office.addProduct({ sku: "OLV-1L", name: "Olive oil 1 L", unit: "bottle", reorderLevel: 5 });
    office.record({ productId: id, type: "receive", qty: 10 });
    await office.sync();
    expect(office.status).toBe("idle");
    expect(store.stockOf(id)).toBe(10);

    const shop = replica("shop");
    const van = replica("van");
    await shop.sync();
    await van.sync();
    shop.record({ productId: id, type: "issue", qty: 7 });
    van.record({ productId: id, type: "issue", qty: 7 });
    await shop.sync();
    await van.sync();
    expect(store.stockOf(id)).toBe(3);
    expect(van.conflicts[0]).toMatchObject({ code: "insufficient_stock" });

    await office.sync();
    expect(office.products()[0]).toMatchObject({ stock: 3, version: 1 });
  });

  it("validates bodies and content type", async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${base}/api/v1/push`, { method: "POST", headers: { ...auth, "Content-Type": "text/plain" }, body: "x" })).status).toBe(415);
    expect((await fetch(`${base}/api/v1/push`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{" })).status).toBe(400);
    const r = await fetch(`${base}/api/v1/push`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: "x", ops: [] }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("invalid_device");
  });

  it("serves health without auth and 404 for unknown paths", async () => {
    expect((await fetch(`${base}/api/v1/health`)).status).toBe(200);
    expect((await fetch(`${base}/api/v1/nope`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });
});
