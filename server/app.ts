// StockPilot sync API: two endpoints, bearer-token auth per device fleet, JSON only.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { RuleError } from "../src/domain/inventory.ts";
import { SyncEngine } from "../src/sync/engine.ts";
import type { ServerStore } from "../src/sync/engine.ts";
import type { PushRequest } from "../src/sync/protocol.ts";

export interface AppOptions {
  store: ServerStore;
  /** Device tokens allowed to sync (at least 24 characters each). */
  tokens: string[];
  allowedOrigins?: string[];
  now?: () => Date;
}

const MAX_BODY = 512 * 1024;
const sha = (s: string) => createHash("sha256").update(s).digest();

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "unsupported_media_type", "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "body_too_large", "Request body is too large.");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json", "Body is not valid JSON.");
  }
}

export function createApp(opts: AppOptions): Server {
  if (!opts.tokens.length || opts.tokens.some((t) => t.length < 24)) throw new Error("Configure at least one device token of 24+ characters.");
  const engine = new SyncEngine(opts.store, opts.now);
  // Compare hashes so the comparison time does not depend on how much of a token matches.
  const tokenHashes = opts.tokens.map(sha);

  function authorise(req: IncomingMessage) {
    const m = /^Bearer (\S{1,200})$/.exec(req.headers.authorization ?? "");
    const given = m ? sha(m[1]!) : null;
    if (!given || !tokenHashes.some((h) => timingSafeEqual(h, given))) throw new HttpError(401, "unauthorized", "Missing or invalid device token.");
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/api/v1/health") return send(res, 200, { ok: true });
    if (req.method === "POST" && url.pathname === "/api/v1/push") {
      authorise(req);
      const body = (await readJson(req)) as PushRequest;
      if (typeof body !== "object" || body === null) throw new HttpError(400, "invalid_body", "Expected a JSON object.");
      return send(res, 200, engine.push(body));
    }
    if (req.method === "GET" && url.pathname === "/api/v1/pull") {
      authorise(req);
      return send(res, 200, engine.pull(Number(url.searchParams.get("since") ?? 0)));
    }
    throw new HttpError(404, "not_found", "No such endpoint.");
  }

  return createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && opts.allowedOrigins?.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    route(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof RuleError) return send(res, 400, { error: { code: e.code, message: e.message } });
      console.error(e);
      send(res, 500, { error: { code: "internal", message: "Something went wrong." } });
    });
  });
}
