# Architecture

## Data flow

```mermaid
sequenceDiagram
  participant D as Device (Replica)
  participant S as Server (SyncEngine)
  D->>D: record sale / edit / transfer → outbox (shown at once as "Not synced")
  D->>S: push(ops) with the signed-in session
  loop each op, own transaction
    S->>S: seen opId? → duplicate
    S->>S: role allowed? record version still the one the device saw? stock stays ≥ 0?
    S->>S: apply + append to change log (seq)
  end
  S-->>D: applied / duplicate / rejected (code, message)
  D->>S: pull(since = cursor)
  S-->>D: changes after cursor (pages of 500)
  D->>D: drop applied ops from outbox, keep rejected ones as conflicts
```

## Data model

- **Versioned records**: products, suppliers, locations (warehouses and shops) and purchase orders. Each has `version` and `updatedAt`; edits carry the version the device last saw.
- **Movements**: append-only lines per product and location: receipt, sale, correction, transfer out, transfer in. Stock is always the sum of movements; it is never stored as a number a device can overwrite.
- **Applied ops**: every operation id the server has applied, written in the same transaction as the change.
- **Change log**: every accepted change with a sequence number; devices pull by cursor.
- **Users and sessions**: users with a role; sessions stored as SHA-256 digests of random tokens.

## Decisions

**Operations, not state.** Devices send what happened ("sold 6 of X at the City shop", "renamed product Y, based on version 2", "receive PO-0004"), never "stock is now 3". The server re-checks each operation against the latest truth.

**Idempotency by operation id.** A device that lost its connection after pushing pushes again and receives `duplicate`. The outbox is cleared only after a successful pull, so no operation is lost or applied twice; a test cuts the connection between push and pull to check this.

**One rejected op does not block the queue.** Each op has its own transaction. Rejections come back with a code and a message and stay on the device as conflicts the user can read and dismiss.

**Conflict policy.**
- Stock movements: accepted in arrival order; one that would take stock at that location below zero is refused. That is the business rule ("you cannot sell what you do not have"), and the user sees which sale was refused.
- Record edits: optimistic concurrency with the version number. A stale edit is refused and the device shows the server's version. Repeated offline edits of the same record are folded into one operation while it is still the last one queued.
- Purchase orders: status transitions (draft → ordered → received or cancelled) are operations with a version check; receiving creates one receipt line per order line in the same transaction, with the order number as reference. Order numbers are assigned by the server.
- Transfers: one operation creating the "out" and "in" lines together, checked against stock at the source.

**Roles on the server.** The engine receives the signed-in actor from the session, checks the action against the role, and stamps movements with that user id; a user id sent by the device is ignored.

**Same engine in the browser.** The demo creates the `SyncEngine` and `AuthService` over in-memory stores, saved to `localStorage`, and connects replicas through an in-process transport that JSON round-trips every message and can be switched "offline". The demo runs the same validation and conflict code as the server.

**Schema migrations.** `PRAGMA user_version` records the schema version. Migration 2 adds locations, suppliers, purchase orders and users, moves existing stock to a default "Main warehouse", and rewrites old change-log entries to the new shape, so v1 devices' data is kept.

**SQLite with `BEGIN IMMEDIATE`.** Writers are serialised, so two pushes for the last units cannot interleave between the stock check and the insert.

**Forecast you can explain.** Exponential smoothing with a backtested error and a safety stock formula, rather than a model nobody can check. Days with no stock are left out, so a stock-out does not read as low demand. All of it is in `src/domain/forecast.ts` and `src/domain/analytics.ts` with tests.

## Known trade-offs

- Movement order on the server is arrival order, not the time recorded on the device. A late-syncing device can be refused even if its sale happened first. A business could prefer to accept it and flag negative stock instead; the rule lives in one function (`validateMovement`).
- `localStorage` for device storage; IndexedDB would be needed for large catalogues or long histories.
- The login rate limit is in memory; several server instances would need a shared store.
- Purchase orders are received in full only.
