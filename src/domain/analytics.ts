// Reports computed from the movement history. Pure functions: the same code runs on any device.
import { forecast } from "./forecast.ts";
import type { Forecast } from "./forecast.ts";
import { stockStatus, delta } from "./inventory.ts";
import type { Movement, Product, PurchaseOrder, StockStatus, Supplier } from "./inventory.ts";

/** Local calendar day (YYYY-MM-DD) of an ISO timestamp. */
export function localDay(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The `count` days ending with `end` (inclusive), oldest first. */
export function lastDays(end: string, count: number): string[] {
  const [y, m, d] = end.split("-").map(Number) as [number, number, number];
  return Array.from({ length: count }, (_, i) => localDay(new Date(y, m - 1, d - (count - 1 - i), 12)));
}

type Sale = Pick<Movement, "productId" | "warehouseId" | "type" | "qty" | "createdAt">;

/** Units sold per day (issues only: transfers and corrections are not sales). */
export function dailySales(movements: Iterable<Sale>, days: string[], filter: (m: Sale) => boolean = () => true): number[] {
  const index = new Map(days.map((d, i) => [d, i]));
  const out = days.map(() => 0);
  for (const m of movements) {
    if (m.type !== "issue" || !filter(m)) continue;
    const i = index.get(localDay(m.createdAt));
    if (i !== undefined) out[i]! += m.qty;
  }
  return out;
}

/** Units sold per day, one value per warehouse (in the order given). */
export function salesByWarehouse(movements: Sale[], days: string[], warehouseIds: string[]): number[][] {
  const series = warehouseIds.map((w) => dailySales(movements, days, (m) => m.warehouseId === w));
  return days.map((_, i) => series.map((s) => s[i]!));
}

export interface StockedProduct extends Product { stock: number }

export function stockValueByCategory(products: StockedProduct[]): { label: string; value: number }[] {
  const by = new Map<string, number>();
  for (const p of products) if (p.stock > 0) by.set(p.category, (by.get(p.category) ?? 0) + p.stock * p.costMinor);
  return [...by.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

export function topSellers(movements: Sale[], products: Product[], days: string[], n = 5): { label: string; value: number; id: string }[] {
  const from = days[0] ?? "";
  const totals = new Map<string, number>();
  for (const m of movements) {
    if (m.type === "issue" && localDay(m.createdAt) >= from) totals.set(m.productId, (totals.get(m.productId) ?? 0) + m.qty);
  }
  const name = new Map(products.map((p) => [p.id, p.name]));
  return [...totals.entries()]
    .map(([id, value]) => ({ id, label: name.get(id) ?? "Unknown product", value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, n);
}

/** Units on open (ordered, not yet received) purchase orders, per product. */
export function onOrder(orders: Pick<PurchaseOrder, "status" | "lines">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const o of orders) if (o.status === "ordered") for (const l of o.lines) out.set(l.productId, (out.get(l.productId) ?? 0) + l.qty);
  return out;
}

export interface ReorderRow {
  product: StockedProduct;
  status: StockStatus;
  onOrder: number;
  supplier: Supplier | undefined;
  forecast: Forecast;
}

/** Products ranked by urgency: out of stock first, then fewest days of cover. */
export function reorderPlan(input: {
  products: StockedProduct[];
  suppliers: Supplier[];
  orders: Pick<PurchaseOrder, "status" | "lines">[];
  movements: Sale[];
  today: string;
  historyDays?: number;
}): ReorderRow[] {
  const days = lastDays(input.today, input.historyDays ?? 56).slice(0, -1); // whole days only
  const pending = onOrder(input.orders);
  const supplier = new Map(input.suppliers.map((s) => [s.id, s]));
  const byProduct = new Map<string, Sale[]>();
  for (const m of input.movements) byProduct.set(m.productId, [...(byProduct.get(m.productId) ?? []), m]);
  return input.products
    .filter((p) => p.active)
    .map((p) => {
      const s = supplier.get(p.supplierId);
      const mine = byProduct.get(p.id) ?? [];
      const sold = dailySales(mine, days);
      const available = openingStockAvailable(p.stock, mine, days, sold);
      const firstSale = sold.findIndex((v) => v > 0);
      const from = firstSale < 0 ? 0 : firstSale;
      const f = forecast({
        daily: sold.slice(from),
        available: available.slice(from),
        stock: p.stock,
        onOrder: pending.get(p.id) ?? 0,
        leadTimeDays: s?.leadTimeDays ?? 7,
      });
      return { product: p, status: stockStatus(p.stock, p.reorderLevel), onOrder: pending.get(p.id) ?? 0, supplier: s, forecast: f };
    })
    .sort((a, b) => rank(a) - rank(b) || (a.forecast.daysOfCover ?? 1e9) - (b.forecast.daysOfCover ?? 1e9) || a.product.name.localeCompare(b.product.name));
}

/**
 * For each day, whether the product had stock that day (opening stock above zero, or it sold anyway).
 * Opening stock is worked backwards from today's stock through every movement, all locations together.
 */
export function openingStockAvailable(stockNow: number, movements: Sale[], days: string[], sold: number[]): boolean[] {
  const netByDay = new Map<string, number>();
  for (const m of movements) {
    const d = localDay(m.createdAt);
    netByDay.set(d, (netByDay.get(d) ?? 0) + delta(m));
  }
  const last = days[days.length - 1] ?? "";
  // Stock at the end of the last listed day = now minus anything that happened after it.
  let closing = stockNow;
  for (const [d, n] of netByDay) if (d > last) closing -= n;
  const out: boolean[] = new Array(days.length);
  for (let i = days.length - 1; i >= 0; i--) {
    const opening = closing - (netByDay.get(days[i]!) ?? 0);
    out[i] = opening > 0 || (sold[i] ?? 0) > 0;
    closing = opening;
  }
  return out;
}

const rank = (r: ReorderRow) => (r.status === "out" ? 0 : r.status === "low" ? 1 : r.forecast.suggestedQty > 0 ? 2 : 3);
