// Builds the in-browser demo: one sync server and two devices, all saved to localStorage.
import type { Movement, Product } from "../domain/inventory.ts";
import { seedDemo } from "../sync/demoSeed.ts";
import { MemoryServerStore, SyncEngine } from "../sync/engine.ts";
import type { Change } from "../sync/protocol.ts";
import { Replica } from "../sync/replica.ts";
import type { KeyValue } from "../sync/replica.ts";
import { InProcessTransport } from "../sync/transports.ts";

const SERVER_KEY = "stockpilot-demo-server";
export const DEMO_KEYS = [SERVER_KEY, "stockpilot-demo-warehouse", "stockpilot-demo-shop"];

interface ServerSnapshot { products: Product[]; movements: Movement[]; ops: string[]; changes: Change[] }

export interface DemoDevice {
  name: string;
  replica: Replica;
  transport: InProcessTransport;
}

export interface DemoWorld {
  store: MemoryServerStore;
  devices: DemoDevice[];
  onServerChange(fn: () => void): () => void;
  /** Simulates a device losing or regaining its connection. */
  setOnline(index: number, online: boolean): void;
}

/** Saves the demo server after every push, so a reload keeps everything. */
class SavingTransport extends InProcessTransport {
  private readonly after: () => void;
  constructor(engine: SyncEngine, after: () => void) {
    super(engine);
    this.after = after;
  }
  override async push(req: Parameters<InProcessTransport["push"]>[0]) {
    const r = await super.push(req);
    this.after();
    return r;
  }
}

export function createDemo(storage: KeyValue & { removeItem?(k: string): void }, newId?: () => string): DemoWorld {
  const store = new MemoryServerStore();
  try {
    const raw = storage.getItem(SERVER_KEY);
    if (raw) {
      const s = JSON.parse(raw) as ServerSnapshot;
      s.products.forEach((p) => store.products.set(p.id, p));
      s.movements.forEach((m) => store.movements.set(m.id, m));
      store.ops = new Set(s.ops);
      store.changes = s.changes;
    }
  } catch {
    /* corrupt snapshot: start from the seed */
  }
  const engine = new SyncEngine(store);
  if (store.changes.length === 0) seedDemo(engine);

  const listeners = new Set<() => void>();
  const save = () => {
    const snap: ServerSnapshot = { products: [...store.products.values()], movements: [...store.movements.values()], ops: [...store.ops], changes: store.changes };
    try { storage.setItem(SERVER_KEY, JSON.stringify(snap)); } catch { /* storage full: keep in memory */ }
    listeners.forEach((fn) => fn());
  };
  save();

  const device = (name: string, key: string, deviceId: string): DemoDevice => {
    const transport = new SavingTransport(engine, save);
    const replica = new Replica({ transport, storage, storageKey: key, deviceId, ...(newId ? { newId } : {}) });
    return { name, replica, transport };
  };

  const devices = [
    device("Warehouse tablet", "stockpilot-demo-warehouse", "warehouse-tablet"),
    device("Shop phone", "stockpilot-demo-shop", "shop-phone-01"),
  ];
  return {
    store,
    devices,
    setOnline(index, online) {
      const dev = devices[index];
      if (dev) dev.transport.online = online;
    },
    onServerChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
