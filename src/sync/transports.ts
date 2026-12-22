import type { SyncEngine } from "./engine.ts";
import { OfflineError } from "./protocol.ts";
import type { PullResponse, PushRequest, PushResponse, Transport } from "./protocol.ts";

/**
 * Demo transport: talks to a SyncEngine running in the same page.
 * Data is JSON round-tripped like on a real network, and `online` simulates losing the connection.
 */
export class InProcessTransport implements Transport {
  online = true;
  private readonly engine: SyncEngine;
  constructor(engine: SyncEngine) {
    this.engine = engine;
  }
  private wire<T>(fn: () => T): Promise<T> {
    if (!this.online) return Promise.reject(new OfflineError());
    return Promise.resolve(JSON.parse(JSON.stringify(fn())) as T);
  }
  push(req: PushRequest): Promise<PushResponse> {
    const copy = JSON.parse(JSON.stringify(req)) as PushRequest;
    return this.wire(() => this.engine.push(copy));
  }
  pull(since: number): Promise<PullResponse> {
    return this.wire(() => this.engine.pull(since));
  }
}

/** HTTP transport for the Node API. The device token is sent as a bearer token. */
export class HttpTransport implements Transport {
  private readonly base: string;
  private readonly token: string;
  constructor(base: string, token: string) {
    this.base = base.replace(/\/$/, "");
    this.token = token;
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new OfflineError();
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { message: string } };
    if (!res.ok) throw new Error(data.error?.message ?? `Server error ${res.status}`);
    return data as T;
  }
  push(req: PushRequest) { return this.req<PushResponse>("POST", "/api/v1/push", req); }
  pull(since: number) { return this.req<PullResponse>("GET", `/api/v1/pull?since=${since}`); }
}
