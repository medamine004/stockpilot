import { useEffect, useReducer, useState } from "react";
import type { FormEvent } from "react";
import { RuleError, stockStatus } from "../../domain/inventory.ts";
import type { MovementType } from "../../domain/inventory.ts";
import type { Replica } from "../../sync/replica.ts";

interface Props {
  title: string;
  replica: Replica;
  /** Demo only: lets the visitor cut this device's connection. */
  connection?: { online: boolean; setOnline(v: boolean): void };
  autoSyncMs?: number;
}

function useReplica(replica: Replica) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => replica.subscribe(force), [replica]);
}

const LABEL: Record<MovementType, string> = { receive: "Received", issue: "Sold / used", adjust: "Count correction" };

export function DevicePanel({ title, replica, connection, autoSyncMs = 4000 }: Props) {
  useReplica(replica);
  const online = connection?.online ?? true;
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const pending = replica.outbox.length;

  // Sync soon after local changes, and poll for other devices' changes while online.
  useEffect(() => {
    if (!online) return;
    const t = setTimeout(() => void replica.sync(), 300);
    return () => clearTimeout(t);
  }, [replica, online, pending]);
  useEffect(() => {
    if (!online || !autoSyncMs) return;
    const t = setInterval(() => void replica.sync(), autoSyncMs);
    return () => clearInterval(t);
  }, [replica, online, autoSyncMs]);

  const products = replica.products();
  const statusText = !online ? "Offline" : replica.status === "syncing" ? "Syncing…" : replica.status === "error" ? "Sync error" : "Online";

  return (
    <section className="device" aria-label={title}>
      <header className="device-head">
        <div>
          <h2>{title}</h2>
          <p className={`pill ${online ? (replica.status === "error" ? "err" : "on") : "off"}`} aria-live="polite">
            <span className="dot" aria-hidden="true" /> {statusText}
            {pending > 0 && <> · <strong>{pending}</strong> waiting to sync</>}
          </p>
        </div>
        <div className="device-actions">
          {connection && (
            <label className="switch">
              <input type="checkbox" role="switch" checked={online} onChange={(e) => connection.setOnline(e.target.checked)} />
              <span>{online ? "Connected" : "No signal"}</span>
            </label>
          )}
          <button className="ghost" onClick={() => void replica.sync()} disabled={!online}>Sync now</button>
        </div>
      </header>
      {replica.lastError && online && <p className="error">{replica.lastError}</p>}

      {replica.conflicts.length > 0 && (
        <div className="conflicts" role="alert">
          <h3>Not accepted by the server</h3>
          {replica.conflicts.map((c, i) => {
            const op = c.op;
            const what = op.kind === "movement"
              ? `${LABEL[op.movement.type]} ${Math.abs(op.movement.qty)} × ${products.find((p) => p.id === op.movement.productId)?.name ?? "product"}`
              : `Edit of "${op.product.name}"`;
            return (
              <div key={c.op.opId} className="conflict">
                <div><strong>{what}</strong><small>{c.message}</small></div>
                <button className="link" onClick={() => replica.dismissConflict(i)}>Dismiss</button>
              </div>
            );
          })}
        </div>
      )}

      <table className="stock">
        <thead><tr><th scope="col">Product</th><th scope="col" className="num">In stock</th><th scope="col"><span className="sr">Actions</span></th></tr></thead>
        <tbody>
          {products.length === 0 && <tr><td colSpan={3} className="muted">No products yet. {online ? "Syncing…" : "Connect to download the catalogue."}</td></tr>}
          {products.map((p) => {
            const st = stockStatus(p.stock, p.reorderLevel);
            return (
              <tr key={p.id} className={selected === p.id ? "sel" : ""}>
                <td>
                  <span className="pname">{p.name}{p.pending && <em className="tag">not synced</em>}</span>
                  <small>{p.sku} · reorder at {p.reorderLevel}</small>
                </td>
                <td className="num">
                  <strong>{p.stock}</strong> <small>{p.unit}</small>
                  {st !== "ok" && <span className={`badge ${st}`}>{st === "out" ? "Out" : "Low"}</span>}
                </td>
                <td><button className="ghost sm" aria-expanded={selected === p.id} onClick={() => setSelected(selected === p.id ? null : p.id)}>Record</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {selected && <MovementForm replica={replica} productId={selected} onDone={() => setSelected(null)} />}

      {adding
        ? <ProductForm replica={replica} onDone={() => setAdding(false)} />
        : <button className="link" onClick={() => setAdding(true)}>+ Add a product</button>}
      {replica.lastSyncAt && <p className="muted small">Last synced {new Date(replica.lastSyncAt).toLocaleTimeString()}</p>}
    </section>
  );
}

function MovementForm({ replica, productId, onDone }: { replica: Replica; productId: string; onDone: () => void }) {
  const product = replica.products().find((p) => p.id === productId);
  const [type, setType] = useState<MovementType>("issue");
  const [qty, setQty] = useState("1");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  if (!product) return null;

  function submit(e: FormEvent) {
    e.preventDefault();
    try {
      replica.record({ productId, type, qty: Number(qty), note });
      onDone();
    } catch (err) {
      setError(err instanceof RuleError ? err.message : "Could not record this movement.");
    }
  }

  return (
    <form className="mini-form" onSubmit={submit} aria-label={`Record a movement for ${product.name}`}>
      <strong>{product.name}</strong>
      <div className="row">
        <label>Type
          <select value={type} onChange={(e) => setType(e.target.value as MovementType)}>
            <option value="issue">Sold / used</option>
            <option value="receive">Received</option>
            <option value="adjust">Count correction (±)</option>
          </select>
        </label>
        <label>Quantity<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
      </div>
      <label>Note{type === "adjust" ? " (required)" : " (optional)"}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="link" onClick={onDone}>Cancel</button>
        <button className="primary">Save</button>
      </div>
    </form>
  );
}

function ProductForm({ replica, onDone }: { replica: Replica; onDone: () => void }) {
  const [f, setF] = useState({ sku: "", name: "", unit: "pcs", reorderLevel: "5" });
  const [error, setError] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    try {
      replica.addProduct({ ...f, reorderLevel: Number(f.reorderLevel) });
      onDone();
    } catch (err) {
      setError(err instanceof RuleError ? err.message : "Could not add the product.");
    }
  }
  const field = (k: keyof typeof f, label: string) => (
    <label>{label}<input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  return (
    <form className="mini-form" onSubmit={submit} aria-label="Add a product">
      <div className="row">{field("sku", "SKU")}{field("name", "Name")}</div>
      <div className="row">{field("unit", "Unit")}{field("reorderLevel", "Reorder level")}</div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="link" onClick={onDone}>Cancel</button>
        <button className="primary">Add product</button>
      </div>
    </form>
  );
}
