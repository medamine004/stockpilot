import { useEffect, useMemo, useReducer, useState } from "react";
import { stockStatus } from "../domain/inventory.ts";
import { Replica } from "../sync/replica.ts";
import { HttpTransport } from "../sync/transports.ts";
import { DevicePanel } from "./components/DevicePanel.tsx";
import { createDemo, DEMO_KEYS } from "./demo.ts";
import type { DemoWorld } from "./demo.ts";

export function App({ world: injected, autoSyncMs }: { world?: DemoWorld; autoSyncMs?: number }) {
  const apiUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (apiUrl && !injected) return <LiveApp apiUrl={apiUrl} />;
  return <DemoApp injected={injected} autoSyncMs={autoSyncMs} />;
}

function Header({ subtitle }: { subtitle: string }) {
  return (
    <header className="top">
      <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" /><path d="M8 11l8-4 8 4v10l-8 4-8-4zM8 11l8 4 8-4M16 15v10" /></svg>
      <div><strong>StockPilot</strong><small>{subtitle}</small></div>
    </header>
  );
}

function DemoApp({ injected, autoSyncMs }: { injected?: DemoWorld; autoSyncMs?: number }) {
  const world = useMemo(() => injected ?? createDemo(localStorage), [injected]);
  const [online, setOnline] = useState(world.devices.map(() => true));
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => world.onServerChange(force), [world]);

  const setDeviceOnline = (i: number, v: boolean) => {
    world.setOnline(i, v);
    setOnline((o) => o.map((x, j) => (j === i ? v : x)));
  };

  const serverRows = [...world.store.products.values()].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <div className="demo-banner" role="note">
        <strong>Demo mode.</strong> Two simulated devices and the sync server run in this browser. Fictional products.
        <button className="link" onClick={() => { DEMO_KEYS.forEach((k) => localStorage.removeItem(k)); location.reload(); }}>Reset demo</button>
      </div>
      <Header subtitle="Offline-first inventory" />
      <main>
        <section className="intro">
          <h1>Keep counting stock when the connection drops.</h1>
          <p>
            Each device keeps its own copy and records sales and deliveries offline. When it reconnects, it sends its queue
            and the server re-checks every movement. <strong>Try it:</strong> switch both devices to “No signal”, sell 6 boxes of
            dates on each (only 9 exist), then reconnect them.
          </p>
        </section>
        <div className="devices">
          {world.devices.map((d, i) => (
            <DevicePanel key={d.name} title={d.name} replica={d.replica} autoSyncMs={autoSyncMs}
              connection={{ online: online[i]!, setOnline: (v) => setDeviceOnline(i, v) }} />
          ))}
        </div>
        <section className="server" aria-label="Server">
          <h2>Server <small>the source of truth · {world.store.changes.length} changes logged</small></h2>
          <div className="server-grid">
            {serverRows.map((p) => {
              const stock = world.store.stockOf(p.id);
              const st = stockStatus(stock, p.reorderLevel);
              return (
                <div key={p.id} className={`server-card ${st}`}>
                  <span>{p.name}</span>
                  <strong>{stock}</strong>
                </div>
              );
            })}
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

function LiveApp({ apiUrl }: { apiUrl: string }) {
  const [token, setToken] = useState(() => localStorage.getItem("stockpilot-token") ?? "");
  const [draft, setDraft] = useState("");
  const replica = useMemo(() => {
    if (!token) return null;
    let deviceId = localStorage.getItem("stockpilot-device-id");
    if (!deviceId) {
      deviceId = `device-${crypto.randomUUID().slice(0, 12)}`;
      localStorage.setItem("stockpilot-device-id", deviceId);
    }
    return new Replica({ transport: new HttpTransport(apiUrl, token), storage: localStorage, storageKey: "stockpilot-replica", deviceId });
  }, [apiUrl, token]);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener("online", on);
    addEventListener("offline", off);
    return () => { removeEventListener("online", on); removeEventListener("offline", off); };
  }, []);

  return (
    <>
      <Header subtitle="Offline-first inventory" />
      <main>
        {!replica ? (
          <form className="device narrow" onSubmit={(e) => { e.preventDefault(); localStorage.setItem("stockpilot-token", draft.trim()); setToken(draft.trim()); }}>
            <h2>Connect this device</h2>
            <label>Device token<input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" /></label>
            <button className="primary" disabled={draft.trim().length < 24}>Connect</button>
          </form>
        ) : (
          <DevicePanel title="This device" replica={replica} connection={{ online, setOnline: () => undefined }} />
        )}
      </main>
      <Footer />
    </>
  );
}

function Footer() {
  return (
    <footer className="foot">
      StockPilot is an open-source portfolio project by <a href="https://medamine004.github.io/">Med Amine Labaoui</a> ·{" "}
      <a href="https://github.com/medamine004/stockpilot">Source code</a>
    </footer>
  );
}
