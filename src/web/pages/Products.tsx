import { useState } from "react";
import type { FormEvent } from "react";
import { dailySales, lastDays, reorderPlan } from "../../domain/analytics.ts";
import { stockStatus } from "../../domain/inventory.ts";
import type { InputOf, StockStatus } from "../../domain/inventory.ts";
import type { ProductView } from "../../sync/replica.ts";
import { StackedColumns } from "../charts.tsx";
import { MOVEMENT_LABEL, STOCK_LABEL, money, moneyInput, parseMoney, qty, shortDay, signed, stamp } from "../format.ts";
import { useNames, useSession } from "../session.tsx";
import { Empty, Field, FormError, Icon, Modal, Select, navigate, useAction } from "../ui.tsx";
import { RecordDialog, useAllowedKinds } from "./Record.tsx";
import type { RecordKind } from "./Record.tsx";

export const SERIES_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

export function StockBadge({ status }: { status: StockStatus | "archived" }) {
  const label = status === "archived" ? "Archived" : STOCK_LABEL[status];
  const icon = status === "ok" ? "check" : status === "archived" ? "lock" : "alert";
  return <span className={`badge ${status}`}><Icon name={icon} />{label}</span>;
}

export function PendingTag() {
  return <span className="badge pending" title="Saved on this device, not yet confirmed by the server"><Icon name="sync" />Not synced</span>;
}

type Sort = "name" | "stock-asc" | "stock-desc";

export function Products() {
  const { view, can } = useSession();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [place, setPlace] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [creating, setCreating] = useState(false);
  const categories = [...new Set(view.products.map((p) => p.category))].sort();
  const stockAt = (p: ProductView) => (place ? p.byWarehouse[place] ?? 0 : p.stock);
  const statusOf = (p: ProductView): StockStatus | "archived" => (!p.active ? "archived" : stockStatus(stockAt(p), place ? 0 : p.reorderLevel));

  const needle = q.trim().toLowerCase();
  const rows = [...view.products.filter((p) =>
    (!needle || p.name.toLowerCase().includes(needle) || p.sku.toLowerCase().includes(needle) || p.barcode.includes(needle)) &&
    (!category || p.category === category) &&
    (status === "archived" ? !p.active : p.active && (!status || statusOf(p) === status)))]
    .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "stock-asc" ? stockAt(a) - stockAt(b) : stockAt(b) - stockAt(a));

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Products</h1><p className="muted">{view.products.filter((p) => p.active).length} active products in {categories.length} categories</p></div>
        {can("product.write") && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New product</button>}
      </div>
      <div className="filters" role="search">
        <div className="field grow"><label htmlFor="pq">Search</label><input id="pq" type="search" placeholder="Name, SKU or barcode" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Select label="Category" name="f-category" value={category} onChange={setCategory} placeholder="All categories" options={categories.map((c) => ({ value: c, label: c }))} />
        <Select label="Stock" name="f-status" value={status} onChange={setStatus} placeholder="Any" options={[{ value: "out", label: "Out of stock" }, { value: "low", label: "Low" }, { value: "ok", label: "In stock" }, { value: "archived", label: "Archived" }]} />
        <Select label="Location" name="f-place" value={place} onChange={setPlace} placeholder="All locations" options={view.warehouses.map((w) => ({ value: w.id, label: w.name }))} />
      </div>
      {rows.length === 0 ? <Empty icon="search" title="No products match these filters" /> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="data">
            <caption className="sr-only">Products{place ? ` at ${view.warehouses.find((w) => w.id === place)?.name}` : ""}</caption>
            <thead><tr>
              <th scope="col" aria-sort={sort === "name" ? "ascending" : "none"}><button className="sort" onClick={() => setSort("name")}>Product</button></th>
              <th scope="col">Category</th>
              <th scope="col" className="right" aria-sort={sort === "stock-asc" ? "ascending" : sort === "stock-desc" ? "descending" : "none"}>
                <button className="sort" onClick={() => setSort(sort === "stock-asc" ? "stock-desc" : "stock-asc")}>{place ? "Stock here" : "Stock"}</button>
              </th>
              <th scope="col">Status</th>
              <th scope="col" className="right hide-sm">Reorder at</th>
              <th scope="col" className="right hide-sm">Price</th>
            </tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td><a href={`#/app/products/${encodeURIComponent(p.id)}`} className="strong">{p.name}</a><small className="mono">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""}</small>{p.pending && <PendingTag />}</td>
                <td>{p.category}</td>
                <td className="right num"><strong>{qty(stockAt(p))}</strong> <small className="inline">{p.unit}</small></td>
                <td><StockBadge status={statusOf(p)} /></td>
                <td className="right num hide-sm">{qty(p.reorderLevel)}</td>
                <td className="right num hide-sm">{money(p.priceMinor)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <Modal title="New product" open={creating} onClose={() => setCreating(false)}>
        {creating && <ProductForm onDone={(id) => { setCreating(false); if (id) navigate(`/app/products/${id}`); }} />}
      </Modal>
    </div>
  );
}

export function ProductForm({ product, presetBarcode, onDone }: { product?: ProductView; presetBarcode?: string; onDone: (id?: string) => void }) {
  const { replica, view } = useSession();
  const [f, setF] = useState({
    sku: product?.sku ?? "", name: product?.name ?? "", category: product?.category ?? "", unit: product?.unit ?? "pcs",
    barcode: product?.barcode ?? presetBarcode ?? "", supplierId: product?.supplierId ?? "", price: product ? moneyInput(product.priceMinor) : "",
    cost: product ? moneyInput(product.costMinor) : "", reorderLevel: String(product?.reorderLevel ?? 0),
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const priceMinor = f.price.trim() ? parseMoney(f.price) : 0;
    const costMinor = f.cost.trim() ? parseMoney(f.cost) : 0;
    const input: InputOf<"product"> = {
      sku: f.sku, name: f.name, category: f.category, unit: f.unit, barcode: f.barcode, supplierId: f.supplierId,
      priceMinor: Number.isNaN(priceMinor) ? -1 : priceMinor, costMinor: Number.isNaN(costMinor) ? -1 : costMinor,
      reorderLevel: Number(f.reorderLevel), active: product?.active ?? true,
    };
    const id = await run(() => replica.save("product", input, product?.id), product ? "Product updated." : "Product created.");
    if (id) onDone(id);
  };
  const fields = ["sku", "name", "category", "unit", "barcode", "supplierId", "priceMinor", "costMinor", "reorderLevel"];
  return (
    <form onSubmit={submit} noValidate className="grid">
      <FormError error={error} fields={fields} />
      <div className="two">
        <Field label="Name" name="name" value={f.name} onChange={set("name")} error={error} required />
        <Field label="SKU" name="sku" value={f.sku} onChange={set("sku")} error={error} hint="Letters, digits and dashes" required />
      </div>
      <div className="two">
        <div className="field">
          <label htmlFor="fld-category">Category</label>
          <input id="fld-category" list="categories" value={f.category} onChange={(e) => set("category")(e.target.value)} />
          <datalist id="categories">{[...new Set(view.products.map((p) => p.category))].map((c) => <option key={c} value={c} />)}</datalist>
        </div>
        <Field label="Unit" name="unit" value={f.unit} onChange={set("unit")} error={error} hint="e.g. pcs, box, kg" />
      </div>
      <div className="two">
        <Field label="Barcode (optional)" name="barcode" value={f.barcode} onChange={set("barcode")} error={error} inputMode="numeric" hint="EAN/UPC is checked for a valid check digit" />
        <Select label="Default supplier" name="supplierId" value={f.supplierId} onChange={set("supplierId")} error={error} placeholder="None"
          options={view.suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))} />
      </div>
      <div className="three">
        <Field label="Sale price (TND)" name="priceMinor" value={f.price} onChange={set("price")} error={error} inputMode="decimal" />
        <Field label="Unit cost (TND)" name="costMinor" value={f.cost} onChange={set("cost")} error={error} inputMode="decimal" />
        <Field label="Reorder at" name="reorderLevel" type="number" inputMode="numeric" min={0} value={f.reorderLevel} onChange={set("reorderLevel")} error={error} hint="Total units" />
      </div>
      <div className="row-actions">
        <button className="btn primary" disabled={busy}>{product ? "Save changes" : "Create product"}</button>
        <button type="button" className="btn ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  );
}

export function ProductPage({ id }: { id: string }) {
  const { view, today, can, replica } = useSession();
  const names = useNames();
  const kinds = useAllowedKinds();
  const [record, setRecord] = useState<RecordKind | null>(null);
  const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { run } = useAction();
  const p = view.products.find((x) => x.id === id);
  if (!p) return <Empty icon="search" title="Product not found"><a href="#/app/products">Back to products</a></Empty>;

  const shops = view.warehouses.filter((w) => w.kind === "shop");
  const days = lastDays(today, 30);
  const mine = view.movements.filter((m) => m.productId === p.id);
  const series = shops.map((w) => dailySales(mine, days, (m) => m.warehouseId === w.id));
  const columns = days.map((d, i) => ({ label: shortDay(d), full: shortDay(d), values: series.map((s) => s[i]!) }));
  const plan = reorderPlan({ products: [p], suppliers: view.suppliers, orders: view.orders, movements: mine, today })[0];
  const f = plan?.forecast;
  const history = showAll ? mine : mine.slice(0, 15);
  const status = p.active ? stockStatus(p.stock, p.reorderLevel) : "archived";

  const toggleArchive = () => run(() => replica.save("product", { ...p, active: !p.active }, p.id), p.active ? "Product archived." : "Product restored.");

  return (
    <div className="page">
      <a className="back" href="#/app/products"><Icon name="left" />Products</a>
      <div className="page-head">
        <div>
          <h1>{p.name}</h1>
          <p className="muted mono">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""} · {p.category} · {names.supplier(p.supplierId)}</p>
          <div className="row-tags"><StockBadge status={status} />{p.pending && <PendingTag />}</div>
        </div>
        <div className="row-actions wrap">
          {p.active && kinds.map((k) => <button key={k.kind} className={`btn ${k.kind === "issue" ? "primary" : ""}`} onClick={() => setRecord(k.kind)}>{k.label}</button>)}
          {can("product.write") && <button className="btn ghost" onClick={() => setEditing(true)}>Edit</button>}
          {can("product.write") && <button className="btn ghost" onClick={toggleArchive}>{p.active ? "Archive" : "Restore"}</button>}
        </div>
      </div>

      <div className="grid cols-3">
        <section className="card">
          <h2>Stock by location</h2>
          <p className="big num">{qty(p.stock)} <small>{p.unit} in total</small></p>
          <ul className="bars">
            {view.warehouses.map((w) => {
              const n = p.byWarehouse[w.id] ?? 0;
              return (
                <li key={w.id}>
                  <span>{w.name}</span>
                  <span className="track" aria-hidden="true"><span className="fill" style={{ width: `${p.stock > 0 ? Math.max(0, (n / p.stock) * 100) : 0}%` }} /></span>
                  <span className="num">{qty(n)}</span>
                </li>
              );
            })}
          </ul>
          <p className="muted small">Reorder level: {qty(p.reorderLevel)} {p.unit} · Price {money(p.priceMinor)} · Cost {money(p.costMinor)}</p>
        </section>

        <section className="card" aria-labelledby="fc">
          <h2 id="fc">Demand forecast</h2>
          {!f || !p.active ? <p className="muted">No forecast for archived products.</p> : (
            <>
              <dl className="kv">
                <div><dt>Expected sales</dt><dd className="num">{f.perDay} / day</dd></div>
                <div><dt>Stock lasts</dt><dd className="num">{f.daysOfCover === null ? "No recent sales" : `${f.daysOfCover} days`}</dd></div>
                <div><dt>On order</dt><dd className="num">{qty(plan!.onOrder)}</dd></div>
                <div><dt>Suggested order</dt><dd className="num"><strong>{qty(f.suggestedQty)}</strong></dd></div>
              </dl>
              <details>
                <summary>How this is calculated</summary>
                <p className="small">Exponential smoothing (α = 0.3) of daily sales over the last 8 weeks. Target stock = expected sales over the supplier's lead time ({plan!.supplier?.leadTimeDays ?? 7} days) plus a 7-day review period, plus safety stock of {f.safetyStock} (1.65 × the forecast error's standard deviation {f.sd} × √days). Suggested order = target {f.target} − stock − on order. Typical error of past one-day forecasts: ±{f.mae}/day.</p>
                {f.skippedDays > 0 && <p className="small">{f.skippedDays} day{f.skippedDays > 1 ? "s" : ""} without stock {f.skippedDays > 1 ? "are" : "is"} left out, so a stock-out does not look like low demand.</p>}
                {f.lowData && <p className="small"><strong>Less than two weeks of history:</strong> treat these numbers as rough.</p>}
              </details>
            </>
          )}
        </section>

        <section className="card">
          <StackedColumns title="Sales per day, last 30 days" series={shops.map((w, i) => ({ name: w.name, color: SERIES_COLORS[i % 3]! }))} data={columns} />
        </section>
      </div>

      <section className="card">
        <h2>Movement history</h2>
        {mine.length === 0 ? <Empty title="No movements yet" /> : (
          <>
            <div className="table-wrap" tabIndex={0}>
              <table className="data">
                <thead><tr><th scope="col">When</th><th scope="col">Type</th><th scope="col">Location</th><th scope="col" className="right">Qty</th><th scope="col" className="hide-sm">Note</th></tr></thead>
                <tbody>{history.map((m) => (
                  <tr key={m.id}>
                    <td className="num">{stamp(m.createdAt)}</td>
                    <td>{MOVEMENT_LABEL[m.type]}{m.pending && <PendingTag />}</td>
                    <td>{names.place(m.warehouseId)}</td>
                    <td className="right num">{signed(m.type, m.qty)}</td>
                    <td className="hide-sm">{m.note}{m.ref && <small className="mono">{m.ref}</small>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {mine.length > history.length && <button className="btn ghost sm" onClick={() => setShowAll(true)}>Show all {mine.length}</button>}
          </>
        )}
      </section>

      <RecordDialog open={record !== null} onClose={() => setRecord(null)} productId={p.id} kind={record ?? "issue"} />
      <Modal title="Edit product" open={editing} onClose={() => setEditing(false)}>
        {editing && <ProductForm product={p} onDone={() => setEditing(false)} />}
      </Modal>
    </div>
  );
}
