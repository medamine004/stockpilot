import { useState } from "react";
import { reorderPlan } from "../../domain/analytics.ts";
import type { ReorderRow } from "../../domain/analytics.ts";
import { qty } from "../format.ts";
import { useSession } from "../session.tsx";
import { Empty, Icon, navigate, useAction } from "../ui.tsx";
import { StockBadge } from "./Products.tsx";

export function Reorder() {
  const { view, today, can, replica } = useSession();
  const [onlySuggested, setOnlySuggested] = useState(true);
  const { run, busy } = useAction();
  const plan = reorderPlan({ products: view.products, suppliers: view.suppliers, orders: view.orders, movements: view.movements, today });
  const rows = plan.filter((r) => !onlySuggested || r.forecast.suggestedQty > 0 || r.status !== "ok");
  const bySupplier = new Map<string, ReorderRow[]>();
  for (const r of plan) if (r.forecast.suggestedQty > 0 && r.supplier) bySupplier.set(r.supplier.id, [...(bySupplier.get(r.supplier.id) ?? []), r]);
  const central = view.warehouses.find((w) => w.kind === "warehouse" && w.active) ?? view.warehouses[0];

  const draft = async (supplierId: string, lines: ReorderRow[]) => {
    const id = await run(() => replica.save("purchaseOrder", {
      supplierId, warehouseId: central?.id ?? "", note: "Created from reorder suggestions", expectedOn: "",
      lines: lines.map((r) => ({ productId: r.product.id, qty: r.forecast.suggestedQty, unitCostMinor: r.product.costMinor })),
    }), "Draft order created. Review it before placing it.");
    if (id) navigate(`/app/purchasing/${id}`);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Reorder plan</h1><p className="muted">What to buy, ranked by urgency. Based on each product's sales over the last 8 weeks and its supplier's lead time.</p></div>
      </div>
      <details className="card method">
        <summary><Icon name="trend" />How the suggestions are calculated</summary>
        <p>This is a statistical forecast, not machine learning. For each product, StockPilot smooths daily sales (exponential smoothing, α = 0.3) to estimate the sales rate. It then aims to hold enough stock for the supplier's lead time plus one week, plus safety stock sized from how wrong past one-day forecasts were (1.65 standard deviations, about 95 % of cycles without running out if demand behaves normally). The suggested order is that target minus stock on hand and stock already on order. Days when the product had no stock are left out, so a stock-out is not mistaken for low demand.</p>
        <p>It does not know about promotions, holidays or seasons. Check suggestions before ordering.</p>
      </details>

      {can("po.write") && bySupplier.size > 0 && (
        <section className="card">
          <h2>Draft orders from these suggestions</h2>
          <ul className="list">
            {[...bySupplier.entries()].map(([sid, lines]) => (
              <li key={sid}>
                <div><strong>{lines[0]!.supplier!.name}</strong><small>{lines.length} product{lines.length > 1 ? "s" : ""} · {qty(lines.reduce((s, r) => s + r.forecast.suggestedQty, 0))} units · lead time {lines[0]!.supplier!.leadTimeDays} days</small></div>
                <button className="btn sm" disabled={busy} onClick={() => draft(sid, lines)}>Create draft</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <label className="check"><input type="checkbox" checked={onlySuggested} onChange={(e) => setOnlySuggested(e.target.checked)} />Only products to act on</label>
      {rows.length === 0 ? <Empty icon="check" title="Nothing to reorder right now" /> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="data">
            <thead><tr>
              <th scope="col">Product</th><th scope="col">Status</th><th scope="col" className="right">Stock</th><th scope="col" className="right">On order</th>
              <th scope="col" className="right">Sales / day</th><th scope="col" className="right">Lasts</th><th scope="col" className="right">Suggested</th><th scope="col" className="hide-sm">Supplier</th>
            </tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.product.id}>
                <td><a href={`#/app/products/${encodeURIComponent(r.product.id)}`} className="strong">{r.product.name}</a>{r.forecast.lowData && <small>Short history: rough estimate</small>}</td>
                <td><StockBadge status={r.status} /></td>
                <td className="right num">{qty(r.product.stock)}</td>
                <td className="right num">{qty(r.onOrder)}</td>
                <td className="right num">{r.forecast.perDay}</td>
                <td className="right num">{r.forecast.daysOfCover === null ? "–" : `${r.forecast.daysOfCover} d`}</td>
                <td className="right num"><strong>{qty(r.forecast.suggestedQty)}</strong></td>
                <td className="hide-sm">{r.supplier?.name ?? "No supplier"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
