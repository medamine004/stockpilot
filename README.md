# StockPilot

Offline-first inventory for shops and small warehouses. Each device keeps its own copy of the catalogue and stock, records deliveries, sales and count corrections with no connection, and syncs when the network comes back. The server re-checks every movement, so two devices that both sold the last units while offline cannot push stock below zero: the second sale is rejected and shown to the user as a conflict.

**Live demo:** https://medamine004.github.io/stockpilot/  
The demo runs two simulated devices and the sync server in your browser, with fictional products. Switch both devices to "No signal", sell 6 boxes of dates on each (only 9 exist), then reconnect them.

| Both devices synced | Offline, sales queued | Reconnected: conflict caught | Mobile |
|---|---|---|---|
| ![Synced](docs/screenshots/1-synced.jpg) | ![Offline](docs/screenshots/2-offline.jpg) | ![Conflict](docs/screenshots/3-conflict.jpg) | ![Mobile](docs/screenshots/4-mobile.jpg) |

## What it does

- **Works without a connection.** Products, stock and every recorded movement are stored on the device. A service worker caches the app so it opens offline after the first visit.
- **Queues changes in an outbox** and shows them immediately ("3 waiting to sync"), with local validation: a device cannot sell more than it believes is in stock.
- **Syncs safely.** Operations carry IDs created on the device, so a retry after a dropped connection is recognised as a duplicate and never applied twice. Operations leave the outbox only after the device has pulled the server's state.
- **Detects conflicts on the server:** overselling across devices (`insufficient_stock`), edits of a product that changed elsewhere (`version_conflict`, using version numbers), and duplicate SKUs. Rejected operations are listed on the device that sent them, which then shows the true server stock.
- **Stock is never stored as a counter.** It is always the sum of movements, so there is a full history and no drift.
- Low-stock and out-of-stock flags from each product's reorder level.

## Architecture

```
src/domain/      Inventory rules: validation, stock from movements, stock status.
src/sync/
  protocol.ts    Wire format: Op, OpResult, Change, PullResponse.
  engine.ts      Server-side SyncEngine over a ServerStore interface (+ in-memory store).
  replica.ts     Device-side Replica: local state, outbox, optimistic view, sync loop.
  transports.ts  HttpTransport (real API) and InProcessTransport (demo, can be "offline").
server/          Node.js API (node:http) with SQLite (node:sqlite) and device-token auth.
src/web/         React UI: device panels, server view, demo wiring.
public/sw.js     Service worker for the offline app shell.
```

The same `SyncEngine` runs in the Node server (with SQLite) and in the browser demo (in memory), so the demo exercises the real sync logic. More detail in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Stack:** TypeScript, React 19, Vite, Node.js 22+ (`node:http`, `node:sqlite`, `node:crypto`), SQLite, Service Worker, Vitest, Testing Library, ESLint, GitHub Actions.

### Sync protocol

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | `/api/v1/push` | `{ deviceId, ops: Op[] }` (max 200) | `{ results: [{ opId, status: applied \| duplicate \| rejected, code?, message? }] }` |
| GET | `/api/v1/pull?since=<cursor>` | | `{ changes: Change[], cursor, more }` (pages of 500) |
| GET | `/api/v1/health` | | `{ ok: true }` |

Push and pull require `Authorization: Bearer <device token>`.

## Run it

Requires Node.js 22.18 or newer.

```bash
npm install
npm test              # 23 tests
npm run dev           # demo at http://localhost:5173
```

With the real API:

```bash
# Generate a token and start the API on :8788
export STOCKPILOT_TOKENS=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")
npm run api

# In another terminal: the UI as a real device (enter the same token when asked)
VITE_API_URL=http://localhost:8788 npm run dev
```

Other settings: `STOCKPILOT_DB` (SQLite file), `PORT`, `STOCKPILOT_ORIGINS` (CORS allow-list). No secrets are stored in the repository.

## Tests

| Suite | Count | Covers |
|---|---|---|
| `src/sync/sync.test.ts` | 16 | Rules; server idempotency, per-op rejection, version conflicts, duplicate SKUs, cursor paging; device offline queue, persistence across restart, **two offline devices overselling**, **connection lost between push and pull**, folded offline edits, stale edits |
| `server/app.test.ts` | 5 | Real HTTP server + SQLite with three `Replica` clients over HTTP; token auth; refusing weak tokens; body and content-type validation |
| `src/web/App.test.tsx` | 2 | The demo UI driven like a user, including the oversell scenario end to end |

Coverage of domain, sync and server code: 90% statements, 81% branches. CI runs lint, typecheck, tests, audit and build on every push, then deploys the demo.

## Limits

- Device tokens are shared secrets per fleet, not per-user accounts. There are no roles or audit of who did what beyond the device id on each movement.
- Product deletion, multiple locations and transfers between them are not implemented.
- Device storage uses `localStorage` (simple and synchronous, about 5 MB). A large catalogue would need IndexedDB.
- In the live (non-demo) mode the device token is kept in `localStorage`.
- Not used in production by any business. The products in the demo are invented.

## How this was built

This project was AI-generated under my direction. The code was written by an AI coding assistant (Claude, by Anthropic). I supervised the requirements, the architecture decisions, the testing and the review. Commits list me as author and maintainer, with Claude credited as co-author. Every number in this README comes from running the test suite.

## License

MIT
