import { useState } from "react";
import type { MovementType } from "../../domain/inventory.ts";
import { MOVEMENT_LABEL, signed, stamp } from "../format.ts";
import { useNames, useSession } from "../session.tsx";
import { Empty, Icon, Select } from "../ui.tsx";
import { PendingTag } from "./Products.tsx";
import { RecordDialog, useAllowedKinds } from "./Record.tsx";

const PAGE = 50;

export function Movements() {
  const { view } = useSession();
  const names = useNames();
  const kinds = useAllowedKinds();
  const [type, setType] = useState("");
  const [place, setPlace] = useState("");
  const [q, setQ] = useState("");
  const [onlyPending, setOnlyPending] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [recording, setRecording] = useState(false);
  const needle = q.trim().toLowerCase();
  const rows = view.movements.filter((m) =>
    (!type || m.type === type) && (!place || m.warehouseId === place) && (!onlyPending || m.pending) &&
    (!needle || names.product(m.productId).toLowerCase().includes(needle) || m.note.toLowerCase().includes(needle) || m.ref.toLowerCase().includes(needle)));
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Stock movements</h1><p className="muted">Every sale, receipt, transfer and correction, newest first. Stock is always the sum of these lines.</p></div>
        {kinds.length > 0 && <button className="btn primary" onClick={() => setRecording(true)}><Icon name="plus" />Record stock</button>}
      </div>
      <div className="filters" role="search">
        <div className="field grow"><label htmlFor="mq">Search</label><input id="mq" type="search" placeholder="Product, note or reference" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} /></div>
        <Select label="Type" name="f-type" value={type} onChange={(v) => { setType(v); setLimit(PAGE); }} placeholder="All types" options={(Object.keys(MOVEMENT_LABEL) as MovementType[]).map((t) => ({ value: t, label: MOVEMENT_LABEL[t] }))} />
        <Select label="Location" name="f-mplace" value={place} onChange={(v) => { setPlace(v); setLimit(PAGE); }} placeholder="All locations" options={view.warehouses.map((w) => ({ value: w.id, label: w.name }))} />
        <label className="check"><input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />Not yet synced</label>
      </div>
      <p className="muted small" aria-live="polite">{rows.length.toLocaleString("en-GB")} movements</p>
      {rows.length === 0 ? <Empty icon="list" title="No movements match these filters" /> : (
        <>
          <div className="table-wrap" tabIndex={0}>
            <table className="data">
              <thead><tr><th scope="col">When</th><th scope="col">Type</th><th scope="col">Product</th><th scope="col">Location</th><th scope="col" className="right">Qty</th><th scope="col" className="hide-sm">Note</th></tr></thead>
              <tbody>{rows.slice(0, limit).map((m) => (
                <tr key={m.id}>
                  <td className="num">{stamp(m.createdAt)}</td>
                  <td>{MOVEMENT_LABEL[m.type]}{m.pending && <PendingTag />}</td>
                  <td><a href={`#/app/products/${encodeURIComponent(m.productId)}`}>{names.product(m.productId)}</a></td>
                  <td>{names.place(m.warehouseId)}</td>
                  <td className="right num">{signed(m.type, m.qty)}</td>
                  <td className="hide-sm">{m.note}{m.ref && <small className="mono">{m.ref}</small>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {rows.length > limit && <button className="btn" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more</button>}
        </>
      )}
      <RecordDialog open={recording} onClose={() => setRecording(false)} />
    </div>
  );
}
