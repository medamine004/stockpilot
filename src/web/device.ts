import type { User } from "../auth/auth.ts";
import { Replica } from "../sync/replica.ts";
import type { KeyValue } from "../sync/replica.ts";
import type { Transport } from "../sync/protocol.ts";
import type { Backend } from "./backend.ts";

function deviceId(storage: KeyValue): string {
  let id = storage.getItem("stockpilot-device-id");
  if (!id) {
    id = `browser-${crypto.randomUUID().slice(0, 12)}`;
    storage.setItem("stockpilot-device-id", id);
  }
  return id;
}

/** This browser as a StockPilot device: its replica, its link to the server, and who is signed in on it. */
export class Device {
  readonly replica: Replica;
  private readonly transport: Transport & { online?: boolean };
  private token: string | null = null;
  private user: User | null = null;

  constructor(backend: Backend, storage: KeyValue) {
    this.transport = backend.transport(() => this.token);
    this.replica = new Replica({
      transport: this.transport, storage,
      storageKey: backend.mode === "demo" ? "stockpilot-v2-device" : "stockpilot-device",
      deviceId: deviceId(storage),
      actor: () => (this.user ? { userId: this.user.id, role: this.user.role } : null),
    });
  }

  signIn(token: string | null, user: User | null) {
    this.token = token;
    this.user = user;
  }

  /** Demo only: the in-page server can be made unreachable to simulate losing the network. */
  setOnline(v: boolean) {
    if (this.transport.online !== undefined) this.transport.online = v;
  }
}
