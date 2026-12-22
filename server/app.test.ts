// Integration: real HTTP server, real SQLite, real scrypt, real Replica clients over HTTP.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth.ts";
import { MANAGER, seedFixture } from "../src/sync/fixtures.ts";
import { SyncEngine } from "../src/sync/engine.ts";
import { Replica } from "../src/sync/replica.ts";
import { HttpTransport } from "../src/sync/transports.ts";
import { createApp } from "./app.ts";
import { nodeCrypto } from "./crypto.ts";
import { SqliteStore } from "./sqliteStore.ts";

let store: SqliteStore;
let server: Server;
let base: string;
const ADMIN_PW = "admin password 2027";

beforeAll(async () => {
  store = new SqliteStore(":memory:");
  seedFixture(new SyncEngine(store));
  const auth = new AuthService(store, nodeCrypto);
  auth.createUser("bootstrap", { email: "admin@example.com", name: "Ada Admin", role: "admin", password: ADMIN_PW });
  server = createApp({ store, auth, loginLimit: { max: 14, windowMs: 60_000 } });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); store.close(); });

// Response bodies vary by route; tests read the fields they expect.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON shape in tests only
type Data = Record<string, any>;
const api = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, data: (await res.json()) as Data };
};
const login = async (email: string, password: string) => (await api("POST", "/api/v1/auth/login", { email, password })).data.token as string;

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const replica = (name: string, token: string, role: "admin" | "manager" | "clerk") =>
  new Replica({ transport: new HttpTransport(base, () => token), storage: mem(), storageKey: name, deviceId: `device-${name}`, actor: () => ({ userId: name, role }) });

describe("StockPilot API", () => {
  it("requires a session for sync and user endpoints", async () => {
    expect((await api("GET", "/api/v1/pull?since=0")).status).toBe(401);
    expect((await api("GET", "/api/v1/pull?since=0", undefined, "not-a-real-session-token")).status).toBe(401);
    expect((await api("GET", "/api/v1/users")).status).toBe(401);
  });

  it("signs in, tells who is signed in, and signs out", async () => {
    const bad = await api("POST", "/api/v1/auth/login", { email: "admin@example.com", password: "wrong" });
    expect(bad).toMatchObject({ status: 401, data: { error: { message: "E-mail or password is incorrect." } } });
    const token = await login("admin@example.com", ADMIN_PW);
    expect((await api("GET", "/api/v1/auth/me", undefined, token)).data.user).toMatchObject({ role: "admin", name: "Ada Admin" });
    expect((await api("POST", "/api/v1/auth/logout", undefined, token)).status).toBe(200);
    expect((await api("GET", "/api/v1/auth/me", undefined, token)).status).toBe(401);
  });

  it("lets an administrator create users; roles are then enforced on sync", async () => {
    const admin = await login("admin@example.com", ADMIN_PW);
    for (const [email, role] of [["manager@example.com", "manager"], ["clerk@example.com", "clerk"]]) {
      expect((await api("POST", "/api/v1/users", { email, name: `${role} user`, role, password: `${role} password 1` }, admin)).status).toBe(201);
    }
    expect((await api("POST", "/api/v1/users", { email: "x@example.com", name: "X", role: "clerk", password: "short" }, admin)))
      .toMatchObject({ status: 400, data: { error: { field: "name" } } });
    const clerk = await login("clerk@example.com", "clerk password 1");
    expect((await api("GET", "/api/v1/users", undefined, clerk)).status).toBe(403);
    const push = await api("POST", "/api/v1/push", { deviceId: "clerk-phone", ops: [
      { opId: "op-http-adj", kind: "movement", movement: { id: "mv-http-adj", productId: "prod-001", warehouseId: "wh-main", type: "adjust", qty: -1, note: "count", createdAt: "" } },
      { opId: "op-http-sale", kind: "movement", movement: { id: "mv-http-sale", productId: "prod-001", warehouseId: "wh-main", type: "issue", qty: 1, note: "", createdAt: "" } },
    ] }, clerk);
    expect(push.data.results.map((r: { status: string; code?: string }) => r.code ?? r.status)).toEqual(["forbidden", "applied"]);
  });

  it("syncs two devices through SQLite and resolves an oversell", async () => {
    const a = replica("dev-manager", await login("manager@example.com", "manager password 1"), "manager");
    const b = replica("dev-clerk", await login("clerk@example.com", "clerk password 1"), "clerk");
    await a.sync();
    await b.sync();
    expect(a.view().products).toHaveLength(6);
    const dates = "prod-005";
    a.record({ productId: dates, warehouseId: "wh-main", type: "issue", qty: 6 });
    b.record({ productId: dates, warehouseId: "wh-main", type: "issue", qty: 6 });
    await a.sync();
    await b.sync();
    expect(store.stockOf(dates, "wh-main")).toBe(3);
    expect(b.conflicts[0]).toMatchObject({ code: "insufficient_stock" });
    expect(b.view().products.find((p) => p.id === dates)!.stock).toBe(3);
    expect(a.view().movements.find((m) => m.type === "issue" && m.productId === dates)!.userId).toMatch(/^u-/);
  });

  it("ends a deactivated user's sessions at once", async () => {
    const admin = await login("admin@example.com", ADMIN_PW);
    const clerk = await login("clerk@example.com", "clerk password 1");
    const users = (await api("GET", "/api/v1/users", undefined, admin)).data.users as { id: string; email: string }[];
    const id = users.find((u) => u.email === "clerk@example.com")!.id;
    expect((await api("PATCH", `/api/v1/users/${id}`, { active: false }, admin)).data.user.active).toBe(false);
    expect((await api("GET", "/api/v1/pull?since=0", undefined, clerk)).status).toBe(401);
    const r = replica("dev-old-clerk", clerk, "clerk");
    await r.sync();
    expect(r.status).toBe("signed_out");
  });

  it("validates bodies and content type, and sends security headers", async () => {
    const token = await login("admin@example.com", ADMIN_PW);
    const res = await fetch(`${base}/api/v1/push`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" }, body: "{}" });
    expect(res.status).toBe(415);
    const bad = await fetch(`${base}/api/v1/push`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{oops" });
    expect(bad.status).toBe(400);
    const health = await api("GET", "/api/v1/health");
    expect(health.data).toEqual({ ok: true });
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await api("GET", "/api/v1/nothing")).status).toBe(404);
  });

  it("rate-limits sign-in attempts", async () => {
    let last = 0;
    for (let i = 0; i < 20 && last !== 429; i++) last = (await api("POST", "/api/v1/auth/login", { email: "admin@example.com", password: "guess" })).status;
    expect(last).toBe(429);
  });
});

void MANAGER;
