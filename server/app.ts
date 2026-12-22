// StockPilot API: session sign-in, user administration, and the two sync endpoints. JSON only.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AuthService } from "../src/auth/auth.ts";
import { RuleError } from "../src/domain/inventory.ts";
import type { Actor } from "../src/domain/permissions.ts";
import { SyncEngine } from "../src/sync/engine.ts";
import type { ServerStore } from "../src/sync/engine.ts";
import type { PushRequest } from "../src/sync/protocol.ts";

export interface AppOptions {
  store: ServerStore;
  auth: AuthService;
  allowedOrigins?: string[];
  now?: () => Date;
  /** Sign-in attempts allowed per client address per window (default 10 per 15 minutes). */
  loginLimit?: { max: number; windowMs: number };
}

const MAX_BODY = 512 * 1024;
const SECURITY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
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

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "unsupported_media_type", "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "body_too_large", "Request body is too large.");
    chunks.push(c as Buffer);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json", "Body is not valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "invalid_body", "Expected a JSON object.");
  return body as Record<string, unknown>;
}

const RULE_STATUS: Record<string, number> = { unauthorized: 401, invalid_credentials: 401, forbidden: 403, not_found: 404 };

export function createApp(opts: AppOptions): Server {
  const engine = new SyncEngine(opts.store, opts.now);
  const { auth } = opts;
  const limit = opts.loginLimit ?? { max: 10, windowMs: 15 * 60_000 };
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const clock = () => (opts.now ?? (() => new Date()))().getTime();

  function token(req: IncomingMessage): string {
    const m = /^Bearer ([A-Za-z0-9_-]{16,200})$/.exec(req.headers.authorization ?? "");
    if (!m) throw new HttpError(401, "unauthorized", "Sign in first.");
    return m[1]!;
  }
  const actor = (req: IncomingMessage): Actor => auth.actor(token(req));

  function throttle(req: IncomingMessage) {
    const key = req.socket.remoteAddress ?? "unknown";
    const now = clock();
    const a = attempts.get(key);
    if (!a || a.resetAt <= now) {
      attempts.set(key, { count: 1, resetAt: now + limit.windowMs });
      return;
    }
    if (++a.count > limit.max) {
      throw Object.assign(new HttpError(429, "too_many_attempts", "Too many sign-in attempts. Wait a few minutes and try again."), { retryAfter: Math.ceil((a.resetAt - now) / 1000) });
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/api/v1/health") return send(res, 200, { ok: true });

    if (method === "POST" && path === "/api/v1/auth/login") {
      throttle(req);
      const body = await readJson(req);
      return send(res, 200, auth.login(String(body.email ?? ""), String(body.password ?? "")));
    }
    if (method === "POST" && path === "/api/v1/auth/logout") {
      auth.logout(token(req));
      return send(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/api/v1/auth/me") return send(res, 200, { user: auth.me(token(req)) });

    if (method === "GET" && path === "/api/v1/users") return send(res, 200, { users: auth.listUsers(actor(req)) });
    if (method === "POST" && path === "/api/v1/users") {
      const who = actor(req);
      const b = await readJson(req);
      return send(res, 201, { user: auth.createUser(who, { email: String(b.email ?? ""), name: String(b.name ?? ""), role: b.role as never, password: String(b.password ?? "") }) });
    }
    const userPath = /^\/api\/v1\/users\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (method === "PATCH" && userPath) {
      const who = actor(req);
      const b = await readJson(req);
      const patch = {
        ...(b.name !== undefined ? { name: String(b.name) } : {}),
        ...(b.role !== undefined ? { role: b.role as never } : {}),
        ...(b.active !== undefined ? { active: b.active === true } : {}),
        ...(b.password ? { password: String(b.password) } : {}),
      };
      return send(res, 200, { user: auth.updateUser(who, userPath[1]!, patch) });
    }

    if (method === "POST" && path === "/api/v1/push") {
      const who = actor(req);
      const body = (await readJson(req)) as unknown as PushRequest;
      return send(res, 200, engine.push(body, who));
    }
    if (method === "GET" && path === "/api/v1/pull") {
      actor(req);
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
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
    }
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    route(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) {
        const retry = (e as HttpError & { retryAfter?: number }).retryAfter;
        return send(res, e.status, { error: { code: e.code, message: e.message } }, retry ? { "Retry-After": String(retry) } : {});
      }
      if (e instanceof RuleError) return send(res, RULE_STATUS[e.code] ?? 400, { error: { code: e.code, message: e.message, field: e.field } });
      console.error(e);
      send(res, 500, { error: { code: "internal", message: "Something went wrong." } });
    });
  });
}
