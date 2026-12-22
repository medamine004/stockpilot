// Fictional demo company "Atlas Pantry (demo)": three locations, three suppliers, sixteen products and
// eight weeks of generated history (daily sales totals, transfers, purchase orders), so the dashboards,
// alerts and forecasts have something real to compute from. Every name, address and code here is invented:
// barcodes use the GS1 "200" prefix, which is reserved for in-store use and never identifies a real product.
import { lastDays, localDay } from "../domain/analytics.ts";
import type { Movement, Product, PurchaseOrder, Supplier, Warehouse } from "../domain/inventory.ts";
import type { Role } from "../domain/permissions.ts";
import type { MemoryServerStore } from "./engine.ts";

export const DEMO_USERS: { id: string; email: string; name: string; role: Role; password: string }[] = [
  { id: "u-admin", email: "admin@stockpilot.demo", name: "Nadia Ben Salem", role: "admin", password: "demo-admin-2026" },
  { id: "u-manager", email: "manager@stockpilot.demo", name: "Karim Jaziri", role: "manager", password: "demo-manager-2026" },
  { id: "u-clerk", email: "clerk@stockpilot.demo", name: "Yasmine Trabelsi", role: "clerk", password: "demo-clerk-2026" },
];

const WAREHOUSES: [string, string, string, Warehouse["kind"]][] = [
  ["wh-central", "WH-CEN", "Central warehouse", "warehouse"],
  ["wh-city", "SH-CITY", "City shop", "shop"],
  ["wh-mall", "SH-MALL", "Mall kiosk", "shop"],
];

const SUPPLIERS: [string, string, string, number][] = [
  ["sup-oasis", "Oasis Foods Trading (demo)", "orders@oasis-foods.example", 5],
  ["sup-coast", "Blue Coast Beverages (demo)", "sales@bluecoast.example", 3],
  ["sup-clean", "CleanHome Supplies (demo)", "trade@cleanhome.example", 7],
];

// sku, name, unit, category, supplier, price, cost (millimes), reorder level, daily demand city, mall
const PRODUCTS: [string, string, string, string, string, number, number, number, number, number][] = [
  ["OLV-1L", "Olive oil 1 L", "bottle", "Pantry", "sup-oasis", 18500, 14200, 40, 5, 2],
  ["CSC-1KG", "Couscous medium 1 kg", "bag", "Pantry", "sup-oasis", 3200, 2400, 60, 8, 4],
  ["HAR-200", "Harissa 200 g", "jar", "Pantry", "sup-oasis", 2900, 1900, 40, 5, 3],
  ["TMT-400", "Tomato paste 400 g", "can", "Pantry", "sup-oasis", 2600, 1800, 50, 7, 3],
  ["PST-500", "Spaghetti 500 g", "pack", "Pantry", "sup-oasis", 1900, 1300, 60, 9, 5],
  ["RCE-1KG", "Long-grain rice 1 kg", "bag", "Pantry", "sup-oasis", 3900, 2900, 40, 4, 2],
  ["DAT-500", "Deglet Nour dates 500 g", "box", "Snacks", "sup-oasis", 9500, 6800, 30, 4, 4],
  ["ALM-200", "Roasted almonds 200 g", "bag", "Snacks", "sup-oasis", 8900, 6200, 20, 2, 3],
  ["BIS-300", "Butter biscuits 300 g", "pack", "Snacks", "sup-oasis", 2400, 1500, 40, 6, 6],
  ["MNT-TEA", "Green tea with mint", "box", "Beverages", "sup-coast", 4800, 3300, 25, 3, 3],
  ["WTR-6X15", "Mineral water 6 × 1.5 L", "pack", "Beverages", "sup-coast", 4500, 3200, 60, 10, 6],
  ["ORJ-1L", "Orange juice 1 L", "carton", "Beverages", "sup-coast", 4200, 3000, 30, 5, 4],
  ["COF-250", "Ground coffee 250 g", "pack", "Beverages", "sup-coast", 11500, 8200, 20, 3, 2],
  ["DSH-750", "Dish soap 750 ml", "bottle", "Household", "sup-clean", 3600, 2300, 55, 2, 1],
  ["LND-3KG", "Laundry powder 3 kg", "bag", "Household", "sup-clean", 21900, 16500, 25, 1, 0.4],
  ["PPT-2R", "Paper towels, 2 rolls", "pack", "Household", "sup-clean", 3300, 2100, 25, 3, 1],
];

/** EAN-13 in the GS1 in-store range (prefix 200), with a valid check digit. */
export function demoBarcode(n: number): string {
  const body = `200${String(n).padStart(9, "0")}`;
  const sum = [...body].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

function prng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const at = (day: string, h: number, m = 0) => {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, mo - 1, d, h, m).toISOString();
};

/** Fills an empty store with the demo company and its history up to (not including) `now`'s day. */
export function seedDemo(store: MemoryServerStore, now = new Date()): void {
  const rand = prng(2026);
  const stamp = new Date(now.getTime() - 60 * 86400_000).toISOString();
  const meta = (id: string) => ({ id, version: 1, updatedAt: stamp });
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const days = lastDays(today, 57).slice(0, -1);

  const warehouses: Warehouse[] = WAREHOUSES.map(([id, code, name, kind]) => ({ ...meta(id), code, name, kind, active: true }));
  const suppliers: Supplier[] = SUPPLIERS.map(([id, name, email, leadTimeDays]) => ({ ...meta(id), name, contact: "Order desk", email, phone: "", leadTimeDays, active: true }));
  const products: Product[] = PRODUCTS.map(([sku, name, unit, category, supplierId, priceMinor, costMinor, reorderLevel], i) => ({
    ...meta(`prod-${String(i + 1).padStart(3, "0")}`), sku, name, unit, category, supplierId, priceMinor, costMinor, reorderLevel,
    barcode: demoBarcode(i + 1), active: true,
  }));
  const demand = (pi: number, wi: number) => (wi === 1 ? PRODUCTS[pi]![8] : wi === 2 ? PRODUCTS[pi]![9] : 0);

  const stock = new Map<string, number>();
  const key = (pi: number, wi: number) => `${pi}|${wi}`;
  const get = (pi: number, wi: number) => stock.get(key(pi, wi)) ?? 0;
  const movements: Movement[] = [];
  const move = (m: Omit<Movement, "productId" | "warehouseId" | "ref" | "deviceId"> & { pi: number; wi: number; ref?: string }) => {
    const { pi, wi, ...rest } = m;
    movements.push({ ...rest, productId: products[pi]!.id, warehouseId: warehouses[wi]!.id, ref: m.ref ?? "", deviceId: wi === 0 ? "warehouse-tablet" : `till-${warehouses[wi]!.code.toLowerCase()}` });
    const d = m.type === "issue" || m.type === "transfer_out" ? -m.qty : m.qty;
    stock.set(key(pi, wi), get(pi, wi) + d);
  };

  // Opening stock: about 3 weeks of demand in the warehouse, one week in each shop.
  products.forEach((_, pi) => {
    const total = demand(pi, 1) + demand(pi, 2);
    [Math.round(total * 21), Math.round(demand(pi, 1) * 7), Math.round(demand(pi, 2) * 7)].forEach((qty, wi) => {
      if (qty > 0) move({ id: `h-open-${pi}-${wi}`, pi, wi, type: "receive", qty, note: "Opening stock", userId: "u-manager", createdAt: at(days[0]!, 7) });
    });
  });

  const orders: PurchaseOrder[] = [];
  const open = new Map<string, PurchaseOrder & { arrive: number }>();
  const TEA = products.findIndex((p) => p.sku === "MNT-TEA");

  days.forEach((day, d) => {
    const weekday = new Date(at(day, 12)).getDay();
    const factor = weekday === 5 || weekday === 6 ? 1.3 : weekday === 0 ? 0.8 : 1;

    // Purchase orders due today arrive at the central warehouse.
    for (const [sid, po] of open) {
      if (po.arrive !== d) continue;
      po.lines.forEach((l, i) => move({ id: `${po.id}-r${i}`, pi: products.findIndex((p) => p.id === l.productId), wi: 0, type: "receive", qty: l.qty, note: `Received on ${po.number}`, ref: po.number, userId: "u-clerk", createdAt: at(day, 9) }));
      Object.assign(po, { status: "received", receivedAt: at(day, 9), version: 3 });
      open.delete(sid);
    }

    // Twice a week the shops are restocked from the warehouse.
    if (weekday === 1 || weekday === 4) {
      products.forEach((_, pi) => [1, 2].forEach((wi) => {
        const base = demand(pi, wi);
        if (base === 0 || get(pi, wi) >= base * 3) return;
        const qty = Math.min(Math.round(base * 8) - get(pi, wi), get(pi, 0));
        if (qty <= 0) return;
        const id = `h-tr-${d}-${pi}-${wi}`;
        move({ id: `${id}-out`, pi, wi: 0, type: "transfer_out", qty, note: "Shop restock", ref: id, userId: "u-clerk", createdAt: at(day, 8) });
        move({ id: `${id}-in`, pi, wi, type: "transfer_in", qty, note: "Shop restock", ref: id, userId: "u-clerk", createdAt: at(day, 8) });
      }));
    }

    // Shops record one sales total per product per day.
    products.forEach((_, pi) => [1, 2].forEach((wi) => {
      const base = demand(pi, wi);
      const qty = Math.min(get(pi, wi), Math.round(base * factor * (0.5 + rand())));
      if (qty > 0) move({ id: `h-s-${d}-${pi}-${wi}`, pi, wi, type: "issue", qty, note: "Daily sales total", userId: "u-clerk", createdAt: at(day, 19, 30) });
    }));

    // A manager reorders from a supplier when warehouse stock will not cover the lead time plus a week.
    for (const s of suppliers) {
      if (open.has(s.id)) continue;
      const lines = products.flatMap((p, pi) => {
        if (p.supplierId !== s.id || (pi === TEA && d > 26)) return [];
        const daily = demand(pi, 1) + demand(pi, 2);
        if (get(pi, 0) > daily * (s.leadTimeDays + 7)) return [];
        return [{ productId: p.id, qty: Math.max(10, Math.ceil((daily * 21) / 10) * 10), unitCostMinor: p.costMinor }];
      });
      if (!lines.length) continue;
      const po: PurchaseOrder & { arrive: number } = {
        ...meta(`po-h${orders.length + 1}`), version: 2, number: `PO-${String(orders.length + 1).padStart(4, "0")}`,
        supplierId: s.id, warehouseId: "wh-central", status: "ordered", lines, note: "", expectedOn: localDay(new Date(new Date(at(day, 12)).getTime() + s.leadTimeDays * 86400_000)),
        createdBy: "u-manager", orderedAt: at(day, 10), receivedAt: "", arrive: d + s.leadTimeDays,
      };
      orders.push(po);
      open.set(s.id, po);
    }

    if (d === 20) move({ id: "h-adj-1", pi: 2, wi: 1, type: "adjust", qty: -2, note: "Stock count: 2 broken jars", userId: "u-manager", createdAt: at(day, 18) });
    if (d === 41) move({ id: "h-adj-2", pi: 8, wi: 2, type: "adjust", qty: 3, note: "Stock count: 3 packs found in the back room", userId: "u-manager", createdAt: at(day, 18) });
  });

  // Leave one order as a draft for the visitor to place.
  orders.push({
    ...meta(`po-h${orders.length + 1}`), number: `PO-${String(orders.length + 1).padStart(4, "0")}`, supplierId: "sup-clean", warehouseId: "wh-central",
    status: "draft", lines: [{ productId: products[13]!.id, qty: 24, unitCostMinor: products[13]!.costMinor }, { productId: products[15]!.id, qty: 30, unitCostMinor: products[15]!.costMinor }],
    note: "Monthly household top-up", expectedOn: "", createdBy: "u-manager", orderedAt: "", receivedAt: "",
  });

  for (const w of warehouses) { store.putRecord("warehouse", w); store.log({ kind: "warehouse", record: w }); }
  for (const s of suppliers) { store.putRecord("supplier", s); store.log({ kind: "supplier", record: s }); }
  for (const p of products) { store.putRecord("product", p); store.log({ kind: "product", record: p }); }
  for (const o of orders) {
    const { arrive: _a, ...po } = o as PurchaseOrder & { arrive?: number };
    store.putRecord("purchaseOrder", po);
    store.log({ kind: "purchaseOrder", record: po });
  }
  movements.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const m of movements) { store.addMovement(m); store.log({ kind: "movement", movement: m }); }
}
