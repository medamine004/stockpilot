// Wire format between devices and the server. Plain JSON, versioned by path (/api/v1).
import type { DraftOf, EntityType, Movement, RecordOf } from "../domain/inventory.ts";

export type MovementDraft = Pick<Movement, "id" | "productId" | "warehouseId" | "type" | "qty" | "note" | "createdAt">;
export interface TransferDraft {
  id: string;
  productId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  qty: number;
  note: string;
  createdAt: string;
}
export type PoAction = "order" | "cancel" | "receive";

type UpsertOp = { [E in EntityType]: { opId: string; kind: "upsert"; entity: E; record: DraftOf<E>; baseVersion: number } }[EntityType];

/** An operation recorded on a device while it may be offline. */
export type Op =
  | { opId: string; kind: "movement"; movement: MovementDraft }
  | { opId: string; kind: "transfer"; transfer: TransferDraft }
  | UpsertOp
  | { opId: string; kind: "po"; poId: string; action: PoAction; baseVersion: number; at: string };

export type OpResult =
  | { opId: string; status: "applied" }
  | { opId: string; status: "duplicate" }
  | { opId: string; status: "rejected"; code: string; message: string };

export interface PushRequest {
  deviceId: string;
  ops: Op[];
}

export interface PushResponse {
  results: OpResult[];
}

/** One entry of the server's append-only change log. */
export type RecordChange = { [E in EntityType]: { kind: E; record: RecordOf<E> } }[EntityType];
export type ChangeBody = { kind: "movement"; movement: Movement } | RecordChange;
export type Change = ChangeBody & { seq: number };

export interface PullResponse {
  changes: Change[];
  /** Pass back as `since` on the next pull. */
  cursor: number;
  /** True when more changes are waiting beyond this page. */
  more: boolean;
}

export interface Transport {
  push(req: PushRequest): Promise<PushResponse>;
  pull(since: number): Promise<PullResponse>;
}

export class OfflineError extends Error {
  constructor(message = "No connection to the server.") {
    super(message);
    this.name = "OfflineError";
  }
}

/** The server refused the session (expired or signed out elsewhere). */
export class AuthError extends Error {
  constructor(message = "Your session has ended. Sign in again.") {
    super(message);
    this.name = "AuthError";
  }
}
