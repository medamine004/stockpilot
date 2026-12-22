# StockPilot

[![CI](https://github.com/medamine004/stockpilot/actions/workflows/ci.yml/badge.svg)](https://github.com/medamine004/stockpilot/actions/workflows/ci.yml) · [Architecture diagram](docs/ARCHITECTURE.md)

Inventory for a small business with a warehouse and shops: stock per location, transfers, suppliers and purchase orders, barcode lookup, reorder suggestions and analytics. Every device keeps working without a network and syncs when it comes back; the server re-checks every change, so two tills cannot sell the same last units.

**Live demo:** https://medamine004.github.io/stockpilot/  
The demo runs entirely in your browser with a fictional company (Atlas Pantry), fictional products, suppliers and people, and 8 weeks of generated sales history. The sign-in page has one-click demo accounts for each role. Nothing is sent anywhere.

![Dashboard](docs/screenshots/dashboard.png)

| Products | Reorder plan | Demand forecast |
|---|---|---|
| ![Product list with stock status](docs/screenshots/products.png) | ![Reorder plan](docs/screenshots/reorder.png) | ![Forecast explained on a product page](docs/screenshots/product-forecast.png) |

| Sync lab: two devices offline | Analytics | Dark theme |
|---|---|---|
| ![A sale refused after both devices sold offline](docs/screenshots/sync-lab.png) | ![Analytics](docs/screenshots/analytics.png) | ![Dashboard in dark theme](docs/screenshots/dashboard-dark.png) |

| Mobile: dashboard | Mobile: scan | Purchasing |
|---|---|---|
| ![Mobile dashboard](docs/screenshots/mobile-dashboard.png) | ![Mobile scan page](docs/screenshots/mobile-scan.png) | ![Purchase orders](docs/screenshots/purchasing.png) |

## What it does

- **Offline-first.** Each device holds a full copy of the data. Sales, receipts, transfers, corrections, product edits and purchase-order steps are queued on the device and pushed when the network returns. The interface marks every change that is "Not synced" yet.
- **Server-side checks and conflicts.** The server applies each queued change only if it is still valid: enough stock at that location, record not edited by someone else since (version check), order still in the right status. Refused changes are shown on the device with the reason, and the device's figures return to the server's. Pushing the same batch twice applies it once.
- **Several locations.** Stock is tracked per warehouse and shop. A transfer is one operation that creates both movement lines, so it is never half-applied. A location can only be closed when it is empty.
- **Products and categories**, with SKU, unit, price, cost, reorder level, default supplier and an optional barcode (EAN/UPC check digit verified).
- **Suppliers and purchase orders.** Draft → ordered → received (or cancelled). Receiving adds every line to stock at the delivery location, with the order number on each movement. Order numbers are assigned by the server, so two offline devices cannot create the same number.
- **Barcode and SKU lookup.** With the camera where the browser offers the Barcode Detection API (for example Chrome on Android); everywhere, with a USB or Bluetooth scanner that types the code, or the keyboard. One tap sells one unit.
- **Reorder suggestions** from a statistical forecast (below), with "Create draft" per supplier.
- **Analytics.** Units sold per shop per day, sales value and gross margin, best day, top sellers, units by category and stock value by category, over 14, 30 or 56 days. Every chart has a table view.
- **Roles**, enforced by the server: stock clerk (sales, receipts, transfers, receiving orders), stock manager (also corrections, products, suppliers, purchase orders), administrator (also locations and user accounts).
- **Accounts.** Administrators create users, change roles, reset passwords and deactivate users; deactivating or changing a role ends that person's sessions.
- Light and dark themes, mobile layout with a bottom navigation bar, keyboard navigation, and an app that opens without a network after the first visit (service worker).

### The forecast is statistics, not AI

For each product: simple exponential smoothing (α = 0.3) of daily sales over the last 8 weeks, skipping days when the product had no stock (otherwise a stock-out looks like falling demand). Target stock = expected sales over the supplier's lead time plus a 7-day review period, plus safety stock of 1.65 × the standard deviation of past one-day forecast errors × √days. Suggested order = target − stock − stock already on order. The product page shows each of these numbers and how it was obtained. It does not model promotions, holidays or seasons.

## What it does not do

- No real customers or production use; the demo data is generated.
- No accounting, invoicing or point-of-sale integration. Sales are recorded by hand, by scanning, or as daily totals.
- Purchase orders are received in full; partial deliveries and returns to suppliers are not supported.
- Sales value and margin use today's price and cost, not the price at the time of each sale.
- Orders are not sent to suppliers; "Place order" only changes the status.
- In the browser demo, accounts and sessions live in the browser's storage with no real password protection. The Node server hashes passwords (below).
- Not tested with large catalogues: each device downloads everything, which suits hundreds of products, not hundreds of thousands.

## Architecture

```mermaid
flowchart LR
  subgraph Device["Each device (browser)"]
    UI["React UI"] --> R["Replica: local copy + outbox<br/>(localStorage)"]
  end
  R -- "push: queued operations<br/>pull: changes since cursor" --> T{{"Transport"}}
  T -- "demo: in the page" --> E
  T -- "HTTP + bearer token" --> API["Node HTTP API<br/>auth, roles, rate limit"] --> E
  E["SyncEngine<br/>validates every op, version checks,<br/>stock never below zero"] --> DB[("SQLite<br/>records, movements,<br/>applied ops, change log")]
```

- **Domain** (`src/domain`): inventory rules and validation, permissions per role, forecast, analytics. Pure functions, shared by device and server.
- **Sync** (`src/sync`): the operation protocol, the server-side `SyncEngine` (one transaction per operation, idempotent by operation id), and the device `Replica` (outbox, folding of repeated edits, optimistic view, conflict list).
- **Auth** (`src/auth`): users and sessions behind a store interface, used by the server with SQLite and scrypt, and by the demo in memory.
- **Server** (`server/`): `node:http` and `node:sqlite`, no framework. Schema versions migrate on start; a v1 database is upgraded in place.
- **Web** (`src/web`): React 19 + TypeScript, no UI library; the same screens run against the in-page demo server or a real API.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### API

All routes under `/api/v1`, JSON only, bearer token except login and health.

| Method and path | Who | What |
|---|---|---|
| `GET /health` | anyone | Liveness check |
| `POST /auth/login` | anyone | E-mail and password → session token (12 h). Limited to 10 attempts per 15 minutes per IP |
| `POST /auth/logout`, `GET /auth/me` | signed in | End the session; current user |
| `POST /push` | signed in | Up to 200 queued operations; each answered `applied`, `duplicate` or `rejected` with a reason |
| `GET /pull?since=n` | signed in | Changes after cursor `n` |
| `GET /users`, `POST /users`, `PATCH /users/:id` | administrator | List, create, update users |

## Run it

Requires Node.js 22.18 or newer (the server's TypeScript runs natively, no build step).

```bash
npm install
npm test                 # unit, integration and UI tests (Vitest)
npm run dev              # demo mode at http://localhost:5173
```

With the real API and database:

```bash
# terminal 1: API on :8788; creates an administrator from these variables on first start (10+ character password)
STOCKPILOT_ADMIN_EMAIL=you@example.com STOCKPILOT_ADMIN_PASSWORD='choose-a-long-password' npm run api

# terminal 2: the UI using the API
VITE_API_URL=http://localhost:8788 npm run dev
```

Other variables: `STOCKPILOT_DB` (SQLite file, default `stockpilot.db`), `PORT`, `STOCKPILOT_ORIGINS` (comma-separated CORS allow-list), `STOCKPILOT_ADMIN_NAME`. A fresh database starts with one location, "Main warehouse". No secrets are stored in the repository.

To deploy: run `npm run api` behind a TLS-terminating reverse proxy on any host with Node 22.18+, back up the SQLite file, and build the UI with `VITE_API_URL` set to the API's public address (any static host works). The public demo on GitHub Pages does not use a server.

Browser tests: `npm run build && npm run test:e2e` (uses the installed Microsoft Edge locally, Playwright's Chromium in CI).

## Tests

**67 Vitest tests** (`npm test`):

| Suite | Tests | What it covers |
|---|--:|---|
| `src/sync/sync.test.ts` | 25 | Inventory rules, barcode check digits, roles, the server engine (version conflicts, transfers, purchase-order workflow, closing locations, forged user ids ignored), and the device replica: **two devices overselling offline**, connection lost mid-sync, repeated pushes, offline purchase orders and transfers |
| `src/domain/analytics.test.ts` | 9 | Forecast, safety stock and suggested quantities, **stock-out days left out of the forecast**, opening stock worked back from movements, daily sales per shop, top sellers, stock value, reorder ranking, demo data consistency |
| `src/auth/auth.test.ts` | 5 | Sign-in, session expiry, user management rules (no self-lockout, keep one administrator), sessions ended on deactivation |
| `server/app.test.ts` | 7 |
| `server/acceptance.test.ts` | 10 | Four devices against the real HTTP server and SQLite: offline sales and deliveries, simultaneous oversell from four devices, concurrent product edits, a push whose answer is lost, replayed requests, transfers racing a sale, one purchase order received on two devices, role and identity tampering, malformed operations mixed with valid ones, convergence of every device with the database, and recovery from a dead network and an expired session | Real HTTP server and SQLite: login, roles over HTTP, push and pull, body limits, JSON only, CORS allow-list, login rate limit |
| `server/migration.test.ts` | 2 | Fresh database at schema version 2; a v1 database with data upgraded in place |
| `src/web/App.test.tsx` | 9 | The app driven like a user: sign-in errors, a failed sync reported as a failure, the two-device Sync lab with the refusal reason shown, a sale that syncs, offline sales and an oversell refused, barcode lookup, product creation with a bad barcode, reorder → purchase order → receipt, user management, the warning before signing out with unsynced changes, clerk restrictions |

Coverage (`npm run test:coverage`) of domain, sync, auth and server code: 92.6% statements, 83.3% branches, 97.9% functions.

**10 Playwright browser tests** (`npm run test:e2e`, desktop 1280×800 and Pixel 7 mobile, 4 more skipped by design): the two-device offline scenario in the Sync lab, the app opening and recording a sale with the network switched off (service worker), mobile navigation, and an **axe-core WCAG 2.1 AA check of every page, an order, and the record dialog in light and dark themes**, plus a check that no page scrolls sideways.

CI runs lint, type checking, the Vitest suite, the dependency audit, the build and the browser tests, then deploys the demo.

## Security notes

- Passwords hashed with scrypt; session tokens are random 256-bit values stored only as SHA-256 hashes; sessions end after 12 hours, on sign-out, deactivation, password change or role change.
- Roles checked by the server on every operation; the server stamps each movement with the signed-in user and ignores any user id sent by the device.
- Login limited per IP (in memory; several server instances would need a shared store). Request bodies capped at 512 KB, at most 200 operations per push, ids and fields validated, JSON only, CORS allow-list, `Content-Security-Policy: default-src 'none'` and `nosniff` on API responses.
- Before signing out with changes still on the device, the app warns that they would otherwise be sent under the next user's session and offers to sync first or discard them.

## How this was built

This project was AI-generated under my direction. The code was written by an AI coding assistant (Claude, by Anthropic). I supervised the requirements, the architecture decisions, the testing and the review. Commits list me as author and maintainer, with Claude credited as co-author. Every number in this README comes from running the test suites.

## License

MIT
