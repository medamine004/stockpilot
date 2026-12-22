# Architecture

## Data flow

```
 Device (Replica)                                   Server (SyncEngine)
 ┌──────────────────────────────┐                   ┌──────────────────────────────┐
 │ confirmed state (from pulls) │                   │ products, movements          │
 │ + outbox of Ops              │ ── push(ops) ───▶ │ per op, in a transaction:     │
 │ = optimistic view shown      │ ◀─ results ────── │   seen opId? → duplicate      │
 │                              │                   │   rules on server stock       │
 │ cursor                       │ ── pull(since) ─▶ │   apply + append change log   │
 │                              │ ◀─ changes ────── │ change log (seq)              │
 └──────────────────────────────┘                   └──────────────────────────────┘
```

## Decisions

**Operations, not state.** Devices send what happened ("sold 6 of X", "renamed product to Y, based on version 2"), never "stock is now 3". The server can therefore re-check each operation against the latest truth.

**Idempotency by operation id.** Every op gets an id on the device. The server records applied op ids in the same transaction as the change. A device that lost its connection after pushing simply pushes again and receives `duplicate`.

**Outbox cleared only after pull.** If the pull fails, the ops stay queued. Combined with idempotency this means no op is ever lost or applied twice, which the test "does not lose or double-apply an operation when the connection drops after push" checks.

**One rejected op does not block the queue.** Each op runs in its own transaction. Rejections come back with a code and message and are kept on the device as conflicts.

**Conflict policy.**
- Stock movements: the server accepts movements in arrival order and rejects one that would make stock negative. It is the business rule that matters ("you cannot sell what you do not have"), and the user sees which sale was refused.
- Product edits: optimistic concurrency with a version number. A stale edit is rejected and the device shows the server's version. Successive offline edits of the same product are folded into one op.

**Change log with a cursor.** Every accepted change gets a sequence number. Devices pull "everything after N" in pages of 500, so a device that was offline for a week catches up in a few requests.

**SQLite with `BEGIN IMMEDIATE`.** Writers are serialised, so two pushes for the last units cannot interleave between the stock check and the insert.

**Same engine in the browser.** The demo creates a `SyncEngine` over an in-memory store and connects two replicas with an `InProcessTransport` that JSON round-trips every message and can be switched "offline". The demo therefore runs the same code paths as the server.

## Known trade-offs

- Movement order on the server is arrival order, not the time recorded on the device. A late-syncing device can be refused even if its sale happened first. A business could prefer to accept it and flag negative stock instead; the rule lives in one function (`validateMovement`).
- `localStorage` for device storage; IndexedDB would be needed for large catalogues.
- Device tokens are shared per fleet; per-user accounts would be the next step.
