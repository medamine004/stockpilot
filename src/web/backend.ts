// Where the app gets its data: the in-browser demo (default on GitHub Pages) or a real StockPilot API
// when the build sets VITE_API_URL. Both expose the same operations, so the screens do not know which one runs.
import { AuthService, MemoryAuthStore, demoCrypto } from "../auth/auth.ts";
import type { StoredUser, User, UserInput, UserPatch } from "../auth/auth.ts";
import { RuleError } from "../domain/inventory.ts";
import type { Actor } from "../domain/permissions.ts";
import { DEMO_USERS, seedDemo } from "../sync/demoData.ts";
import { MemoryServerStore, SyncEngine } from "../sync/engine.ts";
import type { Change, Transport } from "../sync/protocol.ts";
import { Replica } from "../sync/replica.ts";
import type { KeyValue } from "../sync/replica.ts";
import { HttpTransport, InProcessTransport } from "../sync/transports.ts";

export class ApiError extends Error {
  readonly field: string | undefined;
  readonly status: number;
  constructor(message: string, status: number, field?: string) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

export interface Backend {
  mode: "demo" | "server";
  login(email: string, password: string): Promise<{ token: string; user: User }>;
  me(token: string): Promise<User>;
  logout(token: string): Promise<void>;
  listUsers(token: string): Promise<User[]>;
  createUser(token: string, input: UserInput): Promise<User>;
  updateUser(token: string, id: string, patch: UserPatch): Promise<User>;
  /** A transport for this device's replica, authenticated with the current session. */
  transport(token: () => string | null): Transport & { online?: boolean };
}

const DEMO = {
  server: "stockpilot-v2-demo-server",
  users: "stockpilot-v2-demo-users",
  device: "stockpilot-v2-device",
  lab: "stockpilot-v2-lab-device",
};
export const DEMO_STORAGE_KEYS = Object.values(DEMO);

/** Runs the sync server, the user accounts and a second simulated device inside the page. */
export class DemoBackend implements Backend {
  readonly mode = "demo" as const;
  readonly store: MemoryServerStore;
  readonly engine: SyncEngine;
  readonly auth: AuthService;
  private readonly authStore = new MemoryAuthStore();
  private readonly storage: KeyValue;
  private listeners = new Set<() => void>();
  /** The "second device" on the Sync page: a shop till signed in as the demo clerk. */
  readonly lab: { replica: Replica; transport: InProcessTransport };

  constructor(storage: KeyValue, now: () => Date = () => new Date()) {
    this.storage = storage;
    this.store = this.restore() ?? new MemoryServerStore();
    if (this.store.changes.length === 0) seedDemo(this.store, now());
    this.engine = new SyncEngine(this.store, now);
    this.auth = new AuthService(this.authStore, demoCrypto, now);
    this.restoreUsers();
    this.save();
    const clerk: Actor = { userId: "u-clerk", role: "clerk" };
    const labTransport = new SavingTransport(this.engine, () => clerk, () => this.save());
    this.lab = {
      transport: labTransport,
      replica: new Replica({ transport: labTransport, storage, storageKey: DEMO.lab, deviceId: "till-city-02", actor: () => clerk, now }),
    };
  }

  private restore(): MemoryServerStore | null {
    try {
      const raw = this.storage.getItem(DEMO.server);
      if (!raw) return null;
      const snap = JSON.parse(raw) as { changes: Change[]; ops: string[] };
      return MemoryServerStore.fromChanges(snap.changes, snap.ops);
    } catch {
      return null; // corrupt snapshot: start again from the generated history
    }
  }

  private restoreUsers() {
    try {
      const raw = this.storage.getItem(DEMO.users);
      if (raw) {
        const saved = JSON.parse(raw) as { users: StoredUser[]; sessions: [string, { userId: string; expiresAt: string }][] };
        for (const u of saved.users) this.authStore.putUser(u);
        for (const [k, v] of saved.sessions) this.authStore.sessions.set(k, v);
      }
    } catch { /* fall back to the built-in accounts */ }
    if (this.authStore.listUsers().length === 0) {
      for (const u of DEMO_USERS) {
        this.authStore.putUser({ id: u.id, email: u.email, name: u.name, role: u.role, active: true, createdAt: new Date(0).toISOString(), passwordHash: demoCrypto.hashPassword(u.password) });
      }
    }
  }

  private save() {
    try {
      this.storage.setItem(DEMO.server, JSON.stringify({ changes: this.store.changes, ops: [...this.store.ops] }));
      this.storage.setItem(DEMO.users, JSON.stringify({ users: this.authStore.listUsers(), sessions: [...this.authStore.sessions] }));
    } catch { /* storage full: the demo keeps working in memory */ }
    this.listeners.forEach((fn) => fn());
  }

  /** Simulates the second device losing or regaining its network. */
  setLabOnline(v: boolean) {
    this.lab.transport.online = v;
    this.listeners.forEach((fn) => fn());
  }

  onServerChange(fn: () => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private call<T>(fn: () => T): Promise<T> {
    try {
      const v = fn();
      return Promise.resolve(v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
    } catch (e) {
      if (e instanceof RuleError) {
        const status = e.code === "unauthorized" || e.code === "invalid_credentials" ? 401 : e.code === "forbidden" ? 403 : 400;
        return Promise.reject(new ApiError(e.message, status, e.field));
      }
      return Promise.reject(e);
    }
  }

  login(email: string, password: string) { return this.call(() => { const r = this.auth.login(email, password); this.save(); return r; }); }
  me(token: string) { return this.call(() => this.auth.me(token)); }
  logout(token: string) { return this.call(() => { this.auth.logout(token); this.save(); }); }
  listUsers(token: string) { return this.call(() => this.auth.listUsers(this.auth.actor(token))); }
  createUser(token: string, input: UserInput) { return this.call(() => { const u = this.auth.createUser(this.auth.actor(token), input); this.save(); return u; }); }
  updateUser(token: string, id: string, patch: UserPatch) { return this.call(() => { const u = this.auth.updateUser(this.auth.actor(token), id, patch); this.save(); return u; }); }

  transport(token: () => string | null) {
    return new SavingTransport(this.engine, () => {
      const t = token();
      if (!t) return null;
      try { return this.auth.actor(t); } catch { return null; }
    }, () => this.save());
  }
}

/** Saves the demo server after every push, so a reload keeps everything. */
class SavingTransport extends InProcessTransport {
  private readonly after: () => void;
  constructor(engine: SyncEngine, actor: () => Actor | null, after: () => void) {
    super(engine, actor);
    this.after = after;
  }
  override async push(req: Parameters<InProcessTransport["push"]>[0]) {
    const r = await super.push(req);
    this.after();
    return r;
  }
}

/** A real StockPilot API (server/main.ts). */
export class HttpBackend implements Backend {
  readonly mode = "server" as const;
  private readonly base: string;
  constructor(base: string) {
    this.base = base.replace(/\/$/, "");
  }
  private async req<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError("Cannot reach the StockPilot server. Check the connection.", 0);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { message: string; field?: string } } & T;
    if (!res.ok) throw new ApiError(data.error?.message ?? `Server error ${res.status}`, res.status, data.error?.field);
    return data;
  }
  login(email: string, password: string) { return this.req<{ token: string; user: User }>("POST", "/api/v1/auth/login", { email, password }); }
  async me(token: string) { return (await this.req<{ user: User }>("GET", "/api/v1/auth/me", undefined, token)).user; }
  async logout(token: string) { await this.req("POST", "/api/v1/auth/logout", undefined, token); }
  async listUsers(token: string) { return (await this.req<{ users: User[] }>("GET", "/api/v1/users", undefined, token)).users; }
  async createUser(token: string, input: UserInput) { return (await this.req<{ user: User }>("POST", "/api/v1/users", input, token)).user; }
  async updateUser(token: string, id: string, patch: UserPatch) { return (await this.req<{ user: User }>("PATCH", `/api/v1/users/${encodeURIComponent(id)}`, patch, token)).user; }
  transport(token: () => string | null) { return new HttpTransport(this.base, token); }
}

export function createBackend(storage: KeyValue): Backend {
  const url = import.meta.env.VITE_API_URL as string | undefined;
  return url ? new HttpBackend(url) : new DemoBackend(storage);
}
