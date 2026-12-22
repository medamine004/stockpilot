import { useCallback, useState, useSyncExternalStore } from "react";
import { describeOp } from "../../sync/replica.ts";
import type { Replica } from "../../sync/replica.ts";
import { DemoBackend } from "../backend.ts";
import { ago, qty, stamp } from "../format.ts";
import { useSession } from "../session.tsx";
import { Icon, Select, useAction } from "../ui.tsx";

function useReplica(r: Replica) {
  return useSyncExternalStore(useCallback((fn) => r.subscribe(fn), [r]), () => r.view());
}

function Outbox({ replica }: { replica: Replica }) {
  const view = useReplica(replica);
  if (replica.outbox.length === 0) return <p className="muted small"><Icon name="check" /> Nothing waiting. Everything on this device is on the server.</p>;
  return (
    <ol className="outbox">
      {replica.outbox.map((op, i) => <li key={i}><Icon name="sync" />{describeOp(op, view)}</li>)}
    </ol>
  );
}

function Conflicts({ replica }: { replica: Replica }) {
  const view = useReplica(replica);
  if (replica.conflicts.length === 0) return <p className="muted small">No refused changes.</p>;
  return (
    <ul className="list">
      {replica.conflicts.map((c, i) => (
        <li key={`${c.at}-${i}`}>
          <div><strong>{describeOp(c.op, view)}</strong><small>Refused {stamp(c.at)}: {c.message}</small></div>
          <button className="btn ghost sm" onClick={() => replica.dismissConflict(i)}>Dismiss</button>
        </li>
      ))}
    </ul>
  );
}

export function SyncPage() {
  const { replica, online, setOnline, backend } = useSession();
  const { run, busy } = useAction();
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Sync</h1><p className="muted">This device keeps a full copy of the data. Changes made here wait in the outbox until the server accepts or refuses them.</p></div>
        <button className="btn primary" disabled={busy || replica.status === "syncing"} onClick={() => run(() => replica.syncOrThrow())}><Icon name="sync" />Sync now</button>
      </div>
      <div className="grid cols-2">
        <section className="card">
          <h2>This device</h2>
          <dl className="kv">
            <div><dt>Device ID</dt><dd className="mono">{replica.deviceId}</dd></div>
            <div><dt>Status</dt><dd>{online ? { idle: "Ready", syncing: "Syncing…", offline: "Offline", error: "Last sync failed", signed_out: "Session ended" }[replica.status] : "Offline (simulated)"}</dd></div>
            <div><dt>Last sync</dt><dd>{ago(replica.lastSyncAt)}</dd></div>
            <div><dt>Waiting</dt><dd className="num">{qty(replica.outbox.length)}</dd></div>
          </dl>
          {replica.status === "signed_out" && (
            <div className="alert err" role="alert"><Icon name="lock" /><div>Your session has ended, so nothing can sync. <a href="#/login">Sign in again</a>; changes waiting on this device are kept.</div></div>
          )}
          {replica.status === "error" && replica.lastError && (
            <div className="alert err" role="alert"><Icon name="alert" /><div><strong>Last sync failed:</strong> {replica.lastError} Changes stay on this device and are retried automatically.</div></div>
          )}
          {backend.mode === "demo" && (
            <label className="check"><input type="checkbox" checked={!online} onChange={(e) => setOnline(!e.target.checked)} />Simulate no network on this device</label>
          )}
          <h3>Outbox</h3>
          <Outbox replica={replica} />
        </section>
        <section className="card">
          <h2>Refused by the server</h2>
          <p className="muted small">The server re-checks every change. When another device got there first (for example, sold the last units), the change is refused here and the stock shown returns to the server's figure.</p>
          <Conflicts replica={replica} />
        </section>
      </div>
      {backend instanceof DemoBackend && <SyncLab backend={backend} />}
    </div>
  );
}

/** Demo only: a second device (a shop till) to show two devices working offline and reconciling. */
function SyncLab({ backend }: { backend: DemoBackend }) {
  const { replica: mine, online, setOnline } = useSession();
  const till = backend.lab.replica;
  const [, force] = useState(0);
  const tillOnline = backend.lab.transport.online;
  const setTillOnline = (v: boolean) => { backend.setLabOnline(v); force((n) => n + 1); if (v) void till.sync(); };
  return (
    <section className="card lab" aria-labelledby="lab-title">
      <div className="card-head">
        <h2 id="lab-title">Sync lab: two devices, one stock</h2>
        <span className="badge pending">Demo only</span>
      </div>
      <p className="muted small">The second device is a simulated shop till, signed in as the clerk Yasmine Trabelsi and sharing the same server. Try it: take both devices offline, sell the same units on each, then bring them back online one after the other. The server accepts the first sale it receives and refuses the one that would take stock below zero; both devices then show the server's figure.</p>
      <div className="lab-grid">
        <LabDevice title="This device" icon="user" replica={mine} online={online} setOnline={setOnline} />
        <LabDevice title="Shop till" icon="store" replica={till} online={tillOnline} setOnline={setTillOnline} />
      </div>
    </section>
  );
}

function LabDevice({ title, icon, replica, online, setOnline }: {
  title: string; icon: "user" | "store"; replica: Replica; online: boolean; setOnline: (v: boolean) => void;
}) {
  const view = useReplica(replica);
  const { run, busy } = useAction();
  const products = view.products.filter((p) => p.active);
  const shops = view.warehouses.filter((w) => w.active && w.kind === "shop");
  const [productId, setProduct] = useState("prod-009");
  const [place, setPlace] = useState("wh-city");
  const [amount, setAmount] = useState("30");
  const p = view.products.find((x) => x.id === productId);
  const id = title === "This device" ? "me" : "till";
  return (
    <div className="device">
      <h3><Icon name={icon} />{title} <span className="mono small muted">{replica.deviceId}</span></h3>
      <button className={`switch ${online ? "on" : ""}`} role="switch" aria-checked={online} aria-label={`${title} network`} onClick={() => setOnline(!online)}>
        <span className="knob" aria-hidden="true" />{online ? "Online" : "Offline"}
      </button>
      {!replica.hasData ? (
        <button className="btn" disabled={busy || !online} onClick={() => run(() => replica.syncOrThrow(), `${title}: data downloaded.`)}>Download data to this device</button>
      ) : (
        <form className="grid" onSubmit={(e) => { e.preventDefault(); void run(() => replica.record({ productId, warehouseId: place, type: "issue", qty: Number(amount), note: "Sync lab" }), `${title}: sale saved${online ? "" : " offline"}.`); }}>
          <Select label="Product" name={`lab-${id}-product`} value={productId} onChange={setProduct} options={products.map((x) => ({ value: x.id, label: x.name }))} />
          <div className="two">
            <Select label="Shop" name={`lab-${id}-place`} value={place} onChange={setPlace} options={shops.map((w) => ({ value: w.id, label: w.name }))} />
            <div className="field"><label htmlFor={`lab-${id}-qty`}>Qty</label><input id={`lab-${id}-qty`} type="number" min={1} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          </div>
          {p && <p className="small">{title} shows <strong className="num" data-testid={`lab-${id}-stock`}>{qty(view.stock(p.id, place))}</strong> {p.unit} here</p>}
          <div className="row-actions">
            <button className="btn primary" disabled={busy}>Sell</button>
            <button type="button" className="btn" disabled={busy || !online} onClick={() => run(() => replica.syncOrThrow(), `${title} synced.`)}>Sync</button>
          </div>
        </form>
      )}
      <h4>Waiting to sync</h4>
      <Outbox replica={replica} />
      <h4>Refused by the server</h4>
      <Conflicts replica={replica} />
    </div>
  );
}
