import { useState } from "react";
import { dailySales, lastDays, localDay, salesByWarehouse, stockValueByCategory, topSellers } from "../../domain/analytics.ts";
import { HBars, StackedColumns } from "../charts.tsx";
import { money, qty, shortDay } from "../format.ts";
import { useNames, useSession } from "../session.tsx";
import { SERIES_COLORS } from "./Products.tsx";

const RANGES = [14, 30, 56];

export function Analytics() {
  const { view, today } = useSession();
  const names = useNames();
  const [range, setRange] = useState(30);
  const days = lastDays(today, range);
  const from = days[0]!;
  const shops = view.warehouses.filter((w) => w.kind === "shop");
  const byShop = salesByWarehouse(view.movements, days, shops.map((w) => w.id));
  const sales = view.movements.filter((m) => m.type === "issue" && localDay(m.createdAt) >= from);
  const units = sales.reduce((s, m) => s + m.qty, 0);
  const revenue = sales.reduce((s, m) => s + m.qty * (names.productById.get(m.productId)?.priceMinor ?? 0), 0);
  const cost = sales.reduce((s, m) => s + m.qty * (names.productById.get(m.productId)?.costMinor ?? 0), 0);
  const daily = dailySales(view.movements, days);
  const categories = new Map<string, number>();
  for (const m of sales) {
    const c = names.productById.get(m.productId)?.category ?? "Unknown";
    categories.set(c, (categories.get(c) ?? 0) + m.qty);
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Analytics</h1><p className="muted">Sales and stock, computed on this device from the synced movement history.</p></div>
        <div className="segmented" role="radiogroup" aria-label="Period">
          {RANGES.map((r) => <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}>{r} days</button>)}
        </div>
      </div>
      <div className="kpis">
        <div className="kpi"><span>Units sold</span><strong className="num">{qty(units)}</strong><small>{(units / range).toFixed(1)} per day on average</small></div>
        <div className="kpi"><span>Sales value</span><strong className="num">{money(revenue, { short: true })}</strong><small>At current list prices</small></div>
        <div className="kpi"><span>Gross margin</span><strong className="num">{revenue ? Math.round(((revenue - cost) / revenue) * 100) : 0} %</strong><small>{money(revenue - cost, { short: true })}, using current unit costs</small></div>
        <div className="kpi"><span>Best day</span><strong className="num">{qty(Math.max(0, ...daily))} units</strong><small>{daily.length ? shortDay(days[daily.indexOf(Math.max(...daily))]!) : "–"}</small></div>
      </div>
      <section className="card">
        <StackedColumns title={`Units sold per day by shop, last ${range} days`} format={qty}
          series={shops.map((w, i) => ({ name: w.name, color: SERIES_COLORS[i % 3]! }))}
          data={days.map((d, i) => ({ label: shortDay(d), full: shortDay(d), values: byShop[i]! }))} />
      </section>
      <div className="grid cols-3">
        <section className="card"><HBars title="Top sellers (units)" rows={topSellers(view.movements, view.products, days, 6)} format={qty} valueLabel="Units" /></section>
        <section className="card"><HBars title="Units sold by category" rows={[...categories.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)} format={qty} valueLabel="Units" /></section>
        <section className="card"><HBars title="Stock value at cost, by category" rows={stockValueByCategory(view.products)} format={(v) => money(v, { short: true })} valueLabel="Value" /></section>
      </div>
      <p className="muted small">Sales value and margin use today's prices and costs for every sale; the app does not yet store the price at the moment of sale.</p>
    </div>
  );
}
