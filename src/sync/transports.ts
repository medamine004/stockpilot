import type { Actor } from "../domain/permissions.ts";
import type { SyncEngine } from "./engine.ts";
import { AuthError, OfflineError } from "./protocol.ts";
import type { PullResponse, PushRequest, PushResponse, Transport } from "./protocol.ts";

/**
 * Demo transport: talks to a SyncEngine running in the same page.
 * Data is JSON round-tripped like on a real network, and `online` simulates losing the connection.
 */
export class InProcessTransport implements Transport {
  online = true;
  private readonly engine: SyncEngine;
  private readonly actor: () => Actor | null;
  constructor(engine: SyncEngine, actor: () => Actor | null) {
    this.engine = engine;
    this.actor = actor;
  }
  private wire<T>(fn: (actor: Actor) => T): Promise<T> {
    if (!this.online) return Promise.reject(new OfflineError());
    const actor = this.actor();
    if (!actor) return Promise.reject(new AuthError());
    return Promise.resolve(JSON.parse(JSON.stringify(fn(actor))) as T);
  }
  push(req: PushRequest): Promise<PushResponse> {
    const copy = JSON.parse(JSON.stringify(req)) as PushRequest;
    return this.wire((actor) => this.engine.push(copy, actor));
  }
  pull(since: number): Promise<PullResponse> {
    return this.wire(() => this.engine.pull(since));
  }
}

/** HTTP transport for the Node API. The session token is sent as a bearer token. */
export class HttpTransport implements Transport {
  private readonly base: string;
  private readonly token: () => string | null;
  constructor(base: string, token: () => string | null) {
    this.base = base.replace(/\/$/, "");
    this.token = token;
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = this.token();
    if (!token) throw new AuthError();
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new OfflineError();
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { message: string } };
    if (res.status === 401) throw new AuthError(data.error?.message);
    if (!res.ok) throw new Error(data.error?.message ?? `Server error ${res.status}`);
    return data as T;
  }
  push(req: PushRequest) { return this.req<PushResponse>("POST", "/api/v1/push", req); }
  pull(since: number) { return this.req<PullResponse>("GET", `/api/v1/pull?since=${since}`); }
}
