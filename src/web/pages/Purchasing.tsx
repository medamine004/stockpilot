import { useState } from "react";
import type { FormEvent } from "react";
import { poTotal } from "../../domain/inventory.ts";
import type { InputOf, PoLine, PoStatus, Supplier } from "../../domain/inventory.ts";
import type { PoAction } from "../../sync/protocol.ts";
import { PO_LABEL, money, moneyInput, parseMoney, qty, stamp } from "../format.ts";
import { useNames, useSession } from "../session.tsx";
import { Empty, Field, FormError, Icon, Modal, Select, navigate, useAction } from "../ui.tsx";
import { PendingTag } from "./Products.tsx";

export const PREFILL_KEY = "stockpilot-po-prefill";

export function PoBadge({ status }: { status: PoStatus }) {
  const icon = status === "received" ? "check" : status === "cancelled" ? "close" : status === "ordered" ? "truck" : "list";
  return <span className={`badge po-${status}`}><Icon name={icon} />{PO_LABEL[status]}</span>;
}

function PurchasingTabs({ current }: { current: "orders" | "suppliers" }) {
  return (
    <nav className="subtabs" aria-label="Purchasing">
      <a href="#/app/purchasing" aria-current={current === "orders" ? "page" : undefined}>Purchase orders</a>
      <a href="#/app/suppliers" aria-current={current === "suppliers" ? "page" : undefined}>Suppliers</a>
    </nav>
  );
}

const STATUSES: (PoStatus | "")[] = ["", "draft", "ordered", "received", "cancelled"];

export function Orders() {
  const { view, can } = useSession();
  const names = useNames();
  const [status, setStatus] = useState<PoStatus | "">("");
  const rows = view.orders.filter((o) => !status || o.status === status);
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Purchasing</h1><p className="muted">Orders to suppliers. Receiving an order adds its lines to stock at the chosen location.</p></div>
        {can("po.write") && <button className="btn primary" onClick={() => { sessionStorage.removeItem(PREFILL_KEY); navigate("/app/purchasing/new"); }}><Icon name="plus" />New order</button>}
      </div>
      <PurchasingTabs current="orders" />
      <div className="segmented" role="radiogroup" aria-label="Order status">
        {STATUSES.map((s) => (
          <button key={s || "all"} type="button" role="radio" aria-checked={status === s} onClick={() => setStatus(s)}>
            {s ? PO_LABEL[s] : "All"} <span className="muted">{view.orders.filter((o) => !s || o.status === s).length}</span>
          </button>
        ))}
      </div>
      {rows.length === 0 ? <Empty icon="truck" title="No orders with this status" /> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="data">
            <thead><tr><th scope="col">Order</th><th scope="col">Supplier</th><th scope="col" className="hide-sm">Deliver to</th><th scope="col" className="right">Total</th><th scope="col">Status</th><th scope="col" className="hide-sm">Date</th></tr></thead>
            <tbody>{rows.map((o) => (
              <tr key={o.id}>
                <td><a className="strong mono" href={`#/app/purchasing/${encodeURIComponent(o.id)}`}>{o.number || "New order"}</a><small>{o.lines.length} line{o.lines.length > 1 ? "s" : ""}</small>{o.pending && <PendingTag />}</td>
                <td>{names.supplier(o.supplierId)}</td>
                <td className="hide-sm">{names.place(o.warehouseId)}</td>
                <td className="right num">{money(poTotal(o))}</td>
                <td><PoBadge status={o.status} /></td>
                <td className="num hide-sm">{o.status === "received" ? stamp(o.receivedAt) : o.status === "ordered" ? (o.expectedOn ? `Due ${o.expectedOn}` : stamp(o.orderedAt)) : "–"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface LineDraft { productId: string; qty: string; cost: string }

export function OrderForm({ orderId, onDone }: { orderId?: string; onDone: (id?: string) => void }) {
  const { view, replica } = useSession();
  const existing = orderId ? view.orders.find((o) => o.id === orderId) : undefined;
  const prefill = !existing ? JSON.parse(sessionStorage.getItem(PREFILL_KEY) ?? "null") as { supplierId: string; lines: PoLine[] } | null : null;
  const source = existing ?? prefill;
  const [supplierId, setSupplier] = useState(source?.supplierId ?? "");
  const [warehouseId, setWarehouse] = useState(existing?.warehouseId ?? view.warehouses.find((w) => w.kind === "warehouse" && w.active)?.id ?? "");
  const [expectedOn, setExpected] = useState(existing?.expectedOn ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [lines, setLines] = useState<LineDraft[]>(source?.lines.map((l) => ({ productId: l.productId, qty: String(l.qty), cost: moneyInput(l.unitCostMinor) })) ?? [{ productId: "", qty: "1", cost: "" }]);
  const { busy, error, run } = useAction();
  const products = view.products.filter((p) => p.active);
  const ordered = [...products].sort((a, b) => Number(b.supplierId === supplierId) - Number(a.supplierId === supplierId) || a.name.localeCompare(b.name));
  const setLine = (i: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (parseMoney(l.cost) || 0), 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input: InputOf<"purchaseOrder"> = {
      supplierId, warehouseId, expectedOn, note,
      lines: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty), unitCostMinor: l.cost.trim() ? parseMoney(l.cost) : 0 })),
    };
    const id = await run(() => replica.save("purchaseOrder", input, existing?.id), existing ? "Draft updated." : "Draft order created.");
    if (id) { sessionStorage.removeItem(PREFILL_KEY); onDone(id); }
  };
  return (
    <form onSubmit={submit} noValidate className="grid">
      <FormError error={error} fields={["supplierId", "warehouseId", "expectedOn", "note"]} />
      <div className="two">
        <Select label="Supplier" name="supplierId" value={supplierId} onChange={setSupplier} error={error} placeholder="Choose a supplier" options={view.suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))} />
        <Select label="Deliver to" name="warehouseId" value={warehouseId} onChange={setWarehouse} error={error} options={view.warehouses.filter((w) => w.active).map((w) => ({ value: w.id, label: w.name }))} />
      </div>
      <fieldset className="lines">
        <legend>Lines</legend>
        {error?.field === "lines" && <p className="error" role="alert">{error.message}</p>}
        {lines.map((l, i) => (
          <div className="line" key={i}>
            <div className="field grow">
              <label htmlFor={`line-p-${i}`}>Product {i + 1}</label>
              <select id={`line-p-${i}`} value={l.productId} onChange={(e) => {
                const p = products.find((x) => x.id === e.target.value);
                setLine(i, { productId: e.target.value, ...(p && !l.cost ? { cost: moneyInput(p.costMinor) } : {}) });
              }}>
                <option value="">Choose a product</option>
                {ordered.map((p) => <option key={p.id} value={p.id}>{p.name}{p.supplierId === supplierId ? "" : " (other supplier)"}</option>)}
              </select>
            </div>
            <div className="field qty"><label htmlFor={`line-q-${i}`}>Qty</label><input id={`line-q-${i}`} type="number" inputMode="numeric" min={1} value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></div>
            <div className="field cost"><label htmlFor={`line-c-${i}`}>Unit cost (TND)</label><input id={`line-c-${i}`} inputMode="decimal" value={l.cost} onChange={(e) => setLine(i, { cost: e.target.value })} /></div>
            <button type="button" className="btn ghost icon-only" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={lines.length === 1}><Icon name="close" /></button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setLines((ls) => [...ls, { productId: "", qty: "1", cost: "" }])}><Icon name="plus" />Add line</button>
      </fieldset>
      <div className="two">
        <Field label="Expected delivery (optional)" name="expectedOn" type="date" value={expectedOn} onChange={setExpected} error={error} />
        <Field label="Note (optional)" name="note" value={note} onChange={setNote} error={error} />
      </div>
      <p className="total">Total <strong className="num">{money(total)}</strong></p>
      <div className="row-actions">
        <button className="btn primary" disabled={busy}>{existing ? "Save draft" : "Create draft"}</button>
        <button type="button" className="btn ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  );
}

export function OrderPage({ id }: { id: string }) {
  const { view, replica, can } = useSession();
  const names = useNames();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<PoAction | null>(null);
  const { run, busy } = useAction();
  if (id === "new") {
    return (
      <div className="page narrow">
        <a className="back" href="#/app/purchasing"><Icon name="left" />Purchasing</a>
        <h1>New purchase order</h1>
        <section className="card"><OrderForm onDone={(newId) => navigate(newId ? `/app/purchasing/${newId}` : "/app/purchasing")} /></section>
      </div>
    );
  }
  const o = view.orders.find((x) => x.id === id);
  if (!o) return <Empty icon="search" title="Order not found"><a href="#/app/purchasing">Back to purchasing</a></Empty>;
  const act = async (action: PoAction) => {
    const msg = { order: "Order placed.", cancel: "Order cancelled.", receive: `Received into ${names.place(o.warehouseId)}.` }[action];
    await run(() => replica.poAction(o.id, action), msg);
    setConfirm(null);
  };
  return (
    <div className="page">
      <a className="back" href="#/app/purchasing"><Icon name="left" />Purchasing</a>
      <div className="page-head">
        <div>
          <h1 className="mono">{o.number || "New order"}</h1>
          <p className="muted">{names.supplier(o.supplierId)} · deliver to {names.place(o.warehouseId)}</p>
          <div className="row-tags"><PoBadge status={o.status} />{o.pending && <PendingTag />}</div>
        </div>
        <div className="row-actions wrap">
          {o.status === "draft" && can("po.write") && <button className="btn" onClick={() => setEditing(true)}>Edit draft</button>}
          {o.status === "draft" && can("po.order") && <button className="btn primary" onClick={() => setConfirm("order")}>Place order</button>}
          {o.status === "ordered" && can("po.receive") && <button className="btn primary" onClick={() => setConfirm("receive")}>Receive goods</button>}
          {(o.status === "draft" || o.status === "ordered") && can("po.cancel") && <button className="btn ghost" onClick={() => setConfirm("cancel")}>Cancel order</button>}
        </div>
      </div>
      <div className="grid cols-2-1">
        <section className="card">
          <h2>Lines</h2>
          <div className="table-wrap" tabIndex={0}>
            <table className="data">
              <thead><tr><th scope="col">Product</th><th scope="col" className="right">Qty</th><th scope="col" className="right">Unit cost</th><th scope="col" className="right">Line total</th></tr></thead>
              <tbody>{o.lines.map((l) => (
                <tr key={l.productId}><td><a href={`#/app/products/${encodeURIComponent(l.productId)}`}>{names.product(l.productId)}</a></td><td className="right num">{qty(l.qty)}</td><td className="right num">{money(l.unitCostMinor)}</td><td className="right num">{money(l.qty * l.unitCostMinor)}</td></tr>
              ))}</tbody>
              <tfoot><tr><th scope="row" colSpan={3} className="right">Total</th><td className="right num"><strong>{money(poTotal(o))}</strong></td></tr></tfoot>
            </table>
          </div>
        </section>
        <section className="card">
          <h2>Details</h2>
          <dl className="kv">
            <div><dt>Status</dt><dd>{PO_LABEL[o.status]}</dd></div>
            <div><dt>Ordered</dt><dd className="num">{stamp(o.orderedAt)}</dd></div>
            <div><dt>Expected</dt><dd className="num">{o.expectedOn || "–"}</dd></div>
            <div><dt>Received</dt><dd className="num">{stamp(o.receivedAt)}</dd></div>
          </dl>
          {o.note && <p>{o.note}</p>}
          {!o.number && <p className="muted small">The order number is assigned by the server at the next sync.</p>}
        </section>
      </div>
      <Modal title="Edit draft" open={editing} onClose={() => setEditing(false)}>{editing && <OrderForm orderId={o.id} onDone={() => setEditing(false)} />}</Modal>
      <Modal title={confirm === "receive" ? "Receive these goods?" : confirm === "order" ? "Place this order?" : "Cancel this order?"} open={confirm !== null} onClose={() => setConfirm(null)}>
        {confirm === "receive" && <p>This adds {o.lines.reduce((s, l) => s + l.qty, 0)} units on {o.lines.length} lines to stock at <strong>{names.place(o.warehouseId)}</strong>. Partial deliveries are not supported yet.</p>}
        {confirm === "order" && <p>The draft is locked and marked as ordered from {names.supplier(o.supplierId)}. StockPilot does not send the order to the supplier: send it by your usual channel.</p>}
        {confirm === "cancel" && <p>The order stays in the list as cancelled. No stock changes.</p>}
        <div className="row-actions">
          <button className={`btn ${confirm === "cancel" ? "danger" : "primary"}`} disabled={busy} onClick={() => confirm && act(confirm)}>
            {confirm === "receive" ? "Receive goods" : confirm === "order" ? "Place order" : "Cancel order"}
          </button>
          <button className="btn ghost" onClick={() => setConfirm(null)}>Back</button>
        </div>
      </Modal>
    </div>
  );
}

export function Suppliers() {
  const { view, can } = useSession();
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  const count = (id: string) => view.products.filter((p) => p.supplierId === id && p.active).length;
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Purchasing</h1><p className="muted">Suppliers and their lead times. Lead times drive the reorder suggestions.</p></div>
        {can("supplier.write") && <button className="btn primary" onClick={() => setEditing("new")}><Icon name="plus" />New supplier</button>}
      </div>
      <PurchasingTabs current="suppliers" />
      {view.suppliers.length === 0 ? <Empty icon="truck" title="No suppliers yet" /> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="data">
            <thead><tr><th scope="col">Supplier</th><th scope="col" className="hide-sm">E-mail</th><th scope="col" className="right">Lead time</th><th scope="col" className="right">Products</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{view.suppliers.map((s) => (
              <tr key={s.id}>
                <td><strong>{s.name}</strong><small>{s.contact}{!s.active ? " · inactive" : ""}</small>{s.pending && <PendingTag />}</td>
                <td className="hide-sm">{s.email ? <a href={`mailto:${s.email}`}>{s.email}</a> : "–"}</td>
                <td className="right num">{s.leadTimeDays} days</td>
                <td className="right num">{count(s.id)}</td>
                <td className="right">{can("supplier.write") && <button className="btn ghost sm" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <Modal title={editing === "new" ? "New supplier" : "Edit supplier"} open={editing !== null} onClose={() => setEditing(null)}>
        {editing && <SupplierForm supplier={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}

function SupplierForm({ supplier, onDone }: { supplier: Supplier | undefined; onDone: () => void }) {
  const { replica } = useSession();
  const [f, setF] = useState({ name: supplier?.name ?? "", contact: supplier?.contact ?? "", email: supplier?.email ?? "", phone: supplier?.phone ?? "", leadTimeDays: String(supplier?.leadTimeDays ?? 7), active: supplier?.active ?? true });
  const set = (k: "name" | "contact" | "email" | "phone" | "leadTimeDays") => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => replica.save("supplier", { ...f, leadTimeDays: Number(f.leadTimeDays) }, supplier?.id), supplier ? "Supplier updated." : "Supplier added.");
    if (ok) onDone();
  };
  return (
    <form onSubmit={submit} noValidate className="grid">
      <FormError error={error} fields={["name", "contact", "email", "phone", "leadTimeDays"]} />
      <Field label="Name" name="name" value={f.name} onChange={set("name")} error={error} required />
      <div className="two">
        <Field label="Contact person" name="contact" value={f.contact} onChange={set("contact")} error={error} />
        <Field label="Lead time (days)" name="leadTimeDays" type="number" inputMode="numeric" min={0} value={f.leadTimeDays} onChange={set("leadTimeDays")} error={error} />
      </div>
      <div className="two">
        <Field label="E-mail" name="email" type="email" value={f.email} onChange={set("email")} error={error} />
        <Field label="Phone" name="phone" type="tel" value={f.phone} onChange={set("phone")} error={error} />
      </div>
      {supplier && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF((x) => ({ ...x, active: e.target.checked }))} />Active supplier</label>}
      <div className="row-actions"><button className="btn primary" disabled={busy}>Save</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}
