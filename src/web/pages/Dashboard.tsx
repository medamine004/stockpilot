import { dailySales, lastDays, localDay, onOrder, reorderPlan, salesByWarehouse } from "../../domain/analytics.ts";
import { poTotal } from "../../domain/inventory.ts";
import { StackedColumns } from "../charts.tsx";
import { MOVEMENT_LABEL, money, qty, shortDay, signed, stamp } from "../format.ts";
import { useNames, useSession } from "../session.tsx";
import { Empty, Icon } from "../ui.tsx";
import { PendingTag, SERIES_COLORS, StockBadge } from "./Products.tsx";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Dashboard() {
  const { view, today, user, replica } = useSession();
  const names = useNames();
  const shops = view.warehouses.filter((w) => w.kind === "shop" && w.active);
  const days = lastDays(today, 14);
  const byShop = salesByWarehouse(view.movements, days, shops.map((w) => w.id));
  const week = dailySales(view.movements, lastDays(today, 7));
  const prevWeek = dailySales(view.movements, lastDays(today, 14).slice(0, 7));
  const sold = week.reduce((a, b) => a + b, 0);
  const soldBefore = prevWeek.reduce((a, b) => a + b, 0);
  const revenue = view.movements.filter((m) => m.type === "issue" && lastDays(today, 7)[0]! <= localDay(m.createdAt))
    .reduce((s, m) => s + m.qty * (names.productById.get(m.productId)?.priceMinor ?? 0), 0);
  const value = view.products.reduce((s, p) => s + Math.max(0, p.stock) * p.costMinor, 0);
  const plan = reorderPlan({ products: view.products, suppliers: view.suppliers, orders: view.orders, movements: view.movements, today });
  const attention = plan.filter((r) => r.status !== "ok");
  const openOrders = view.orders.filter((o) => o.status === "ordered");
  const pendingUnits = [...onOrder(view.orders).values()].reduce((a, b) => a + b, 0);
  const change = soldBefore ? Math.round(((sold - soldBefore) / soldBefore) * 100) : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{greeting()}, {user.name.split(" ")[0]}</h1><p className="muted">Atlas Pantry · {view.warehouses.filter((w) => w.active).length} locations · {view.products.filter((p) => p.active).length} products</p></div>
        <a className="btn primary" href="#/app/scan"><Icon name="scan" />Scan a product</a>
      </div>

      {replica.conflicts.length > 0 && (
        <div className="alert warn" role="alert">
          <Icon name="alert" />
          <div><strong>{replica.conflicts.length} change{replica.conflicts.length > 1 ? "s were" : " was"} refused by the server.</strong> Another device changed the same stock or record first.</div>
          <a className="btn sm" href="#/app/sync">Review</a>
        </div>
      )}

      <div className="kpis">
        <div className="kpi"><span>Stock value at cost</span><strong className="num">{money(value, { short: true })}</strong><small>{qty(view.products.reduce((s, p) => s + Math.max(0, p.stock), 0))} units on hand</small></div>
        <div className="kpi"><span>Sold, last 7 days</span><strong className="num">{qty(sold)} units</strong><small>{soldBefore ? `${change >= 0 ? "+" : "−"}${Math.abs(change)} % on the week before` : "No sales the week before"} · {money(revenue, { short: true })}</small></div>
        <div className="kpi"><span>Need attention</span><strong className="num">{attention.length} product{attention.length === 1 ? "" : "s"}</strong><small>{attention.filter((r) => r.status === "out").length} out of stock, {attention.filter((r) => r.status === "low").length} low</small></div>
        <div className="kpi"><span>Open purchase orders</span><strong className="num">{openOrders.length}</strong><small>{qty(pendingUnits)} units · {money(openOrders.reduce((s, o) => s + poTotal(o), 0), { short: true })}</small></div>
      </div>

      <div className="grid cols-2-1">
        <section className="card">
          <StackedColumns title="Units sold per day by shop, last 14 days" format={qty}
            series={shops.map((w, i) => ({ name: w.name, color: SERIES_COLORS[i % 3]! }))}
            data={days.map((d, i) => ({ label: shortDay(d), full: shortDay(d), values: byShop[i]! }))} />
        </section>
        <section className="card">
          <div className="card-head"><h2>Needs attention</h2><a href="#/app/reorder" className="small">Reorder plan</a></div>
          {attention.length === 0 ? <Empty icon="check" title="Every product is above its reorder level" /> : (
            <ul className="list">
              {attention.slice(0, 7).map((r) => (
                <li key={r.product.id}>
                  <div><a href={`#/app/products/${encodeURIComponent(r.product.id)}`}>{r.product.name}</a><small>{qty(r.product.stock)} {r.product.unit} left{r.onOrder ? ` · ${qty(r.onOrder)} on order` : ""}</small></div>
                  <StockBadge status={r.status} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-head"><h2>Latest stock movements</h2><a href="#/app/movements" className="small">All movements</a></div>
        <ul className="list">
          {view.movements.slice(0, 8).map((m) => (
            <li key={m.id}>
              <div><span>{MOVEMENT_LABEL[m.type]} · <a href={`#/app/products/${encodeURIComponent(m.productId)}`}>{names.product(m.productId)}</a></span><small>{names.place(m.warehouseId)} · {stamp(m.createdAt)}{m.note ? ` · ${m.note}` : ""}</small></div>
              <span className="row-tags"><strong className="num">{signed(m.type, m.qty)}</strong>{m.pending && <PendingTag />}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
