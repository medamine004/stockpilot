// Wire format between devices and the server. Plain JSON, versioned by path (/api/v1).
import type { Movement, Product } from "../domain/inventory.ts";

/** An operation recorded on a device while it may be offline. */
export type Op =
  | { opId: string; kind: "movement"; movement: Movement }
  | { opId: string; kind: "product"; product: Omit<Product, "version" | "updatedAt">; baseVersion: number };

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
export type ChangeBody = { kind: "movement"; movement: Movement } | { kind: "product"; product: Product };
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
