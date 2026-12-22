import { describe, expect, it } from "vitest";
import { MemoryServerStore, SyncEngine } from "../sync/engine.ts";
import { DEMO_USERS, demoBarcode, seedDemo } from "../sync/demoData.ts";
import { dailySales, lastDays, localDay, onOrder, reorderPlan, salesByWarehouse, stockValueByCategory, topSellers, openingStockAvailable } from "./analytics.ts";
import { forecast, smooth } from "./forecast.ts";
import { isValidGtin } from "./inventory.ts";
import type { Product } from "./inventory.ts";

const sale = (day: string, productId: string, qty: number, warehouseId = "w1", type: "issue" | "transfer_out" | "adjust" = "issue") =>
  ({ productId, warehouseId, type, qty, createdAt: new Date(`${day}T12:00:00`).toISOString() });

const prod = (id: string, name: string, extra: Partial<Product & { stock: number }> = {}): Product & { stock: number } => ({
  id, name, sku: id.toUpperCase(), unit: "pcs", category: "Pantry", barcode: "", supplierId: "s1", priceMinor: 2000, costMinor: 1000,
  reorderLevel: 5, active: true, version: 1, updatedAt: "", stock: 10, ...extra,
});

describe("forecast (exponential smoothing)", () => {
  it("returns the steady rate for steady demand, with no safety stock needed", () => {
    const f = forecast({ daily: Array(28).fill(4), stock: 20, onOrder: 0, leadTimeDays: 3 });
    expect(f).toMatchObject({ perDay: 4, mae: 0, sd: 0, daysOfCover: 5, safetyStock: 0, target: 40, suggestedQty: 20, lowData: false });
  });

  it("reacts to recent change, counts stock already on order, and adds safety stock for noisy demand", () => {
    const rising = smooth([...Array(20).fill(2), ...Array(8).fill(8)]).level;
    expect(rising).toBeGreaterThan(6);
    const noisy = forecast({ daily: [0, 8, 1, 7, 0, 9, 2, 6, 1, 8, 0, 7, 3, 5, 0, 9], stock: 5, onOrder: 30, leadTimeDays: 5 });
    expect(noisy.safetyStock).toBeGreaterThan(0);
    expect(noisy.suggestedQty).toBe(Math.max(0, noisy.target - 5 - 30));
  });

  it("flags short histories and suggests nothing for a product that does not sell", () => {
    expect(forecast({ daily: [1, 2, 3], stock: 0, onOrder: 0, leadTimeDays: 2 }).lowData).toBe(true);
    expect(forecast({ daily: Array(20).fill(0), stock: 4, onOrder: 0, leadTimeDays: 2 })).toMatchObject({ perDay: 0, daysOfCover: null, suggestedQty: 0 });
  });
});

describe("analytics", () => {
  const days = lastDays("2027-01-10", 3);

  it("builds calendar windows and counts only sales (not transfers or corrections)", () => {
    expect(days).toEqual(["2027-01-08", "2027-01-09", "2027-01-10"]);
    expect(lastDays("2027-03-01", 2)).toEqual(["2027-02-28", "2027-03-01"]);
    const moves = [sale("2027-01-08", "a", 3), sale("2027-01-10", "a", 2), sale("2027-01-10", "a", 9, "w1", "transfer_out"), sale("2027-01-07", "a", 50), sale("2027-01-10", "b", 1, "w2")];
    expect(dailySales(moves, days)).toEqual([3, 0, 3]);
    expect(salesByWarehouse(moves, days, ["w1", "w2"])).toEqual([[3, 0], [0, 0], [2, 1]]);
    expect(localDay(new Date(2027, 0, 5, 23, 59))).toBe("2027-01-05");
  });

  it("ranks top sellers, values stock at cost per category, and totals open orders", () => {
    const moves = [sale("2027-01-09", "a", 3), sale("2027-01-10", "b", 7), sale("2027-01-01", "c", 99)];
    expect(topSellers(moves, [prod("a", "Apples"), prod("b", "Bread")], days)).toEqual([{ id: "b", label: "Bread", value: 7 }, { id: "a", label: "Apples", value: 3 }]);
    expect(stockValueByCategory([prod("a", "A", { stock: 2 }), prod("b", "B", { category: "Snacks", stock: 5 }), prod("c", "C", { stock: -1 })]))
      .toEqual([{ label: "Snacks", value: 5000 }, { label: "Pantry", value: 2000 }]);
    expect(onOrder([{ status: "ordered", lines: [{ productId: "a", qty: 5, unitCostMinor: 1 }] }, { status: "draft", lines: [{ productId: "a", qty: 9, unitCostMinor: 1 }] }]).get("a")).toBe(5);
  });

  it("does not read days without stock as zero demand", () => {
    const daily = [...Array(14).fill(5), ...Array(7).fill(0)];
    const naive = forecast({ daily, stock: 0, onOrder: 0, leadTimeDays: 3 });
    const aware = forecast({ daily, available: [...Array(14).fill(true), ...Array(7).fill(false)], stock: 0, onOrder: 0, leadTimeDays: 3 });
    expect(naive.perDay).toBeLessThan(1.5);
    expect(aware).toMatchObject({ perDay: 5, skippedDays: 7, lowData: false });
    expect(aware.suggestedQty).toBeGreaterThanOrEqual(50);
  });

  it("works out which past days had stock from today's stock and the movements", () => {
    const d = ["2027-01-07", "2027-01-08", "2027-01-09"];
    const moves = [
      { productId: "a", warehouseId: "w1", type: "receive" as const, qty: 4, createdAt: "2027-01-07T08:00:00" },
      { productId: "a", warehouseId: "w1", type: "issue" as const, qty: 4, createdAt: "2027-01-07T17:00:00" },
      { productId: "a", warehouseId: "w1", type: "receive" as const, qty: 10, createdAt: "2027-01-10T08:00:00" },
    ];
    // Stock now 10: before the delivery on the 10th it was 0, so the 8th and 9th had nothing to sell.
    expect(openingStockAvailable(10, moves, d, [4, 0, 0])).toEqual([true, false, false]);
  });

  it("puts out-of-stock products first in the reorder plan", () => {
    const plan = reorderPlan({
      products: [prod("a", "Plenty", { stock: 500 }), prod("b", "Empty", { stock: 0 }), prod("c", "Low", { stock: 3 }), prod("d", "Archived", { stock: 0, active: false })],
      suppliers: [{ id: "s1", name: "S", contact: "", email: "", phone: "", leadTimeDays: 4, active: true, version: 1, updatedAt: "" }],
      orders: [], movements: [sale("2027-01-09", "a", 2), sale("2027-01-09", "b", 2)], today: "2027-01-10",
    });
    expect(plan.map((r) => r.product.name)).toEqual(["Empty", "Low", "Plenty"]);
    expect(plan[0]!.supplier?.leadTimeDays).toBe(4);
  });
});

describe("demo data", () => {
  it("is consistent: valid unique barcodes, no negative stock, open and draft orders, and a product to reorder", () => {
    const store = new MemoryServerStore();
    const now = new Date(2027, 0, 20, 10);
    seedDemo(store, now);
    const products = store.listRecords("product");
    expect(products).toHaveLength(16);
    expect(new Set(products.map((p) => p.barcode)).size).toBe(16);
    expect(products.every((p) => isValidGtin(p.barcode) && p.barcode.startsWith("200"))).toBe(true);
    expect(demoBarcode(1)).toBe("2000000000015");
    for (const v of store.stock.values()) expect(v).toBeGreaterThanOrEqual(0);
    const statuses = store.listRecords("purchaseOrder").map((o) => o.status);
    expect(statuses).toContain("received");
    expect(statuses).toContain("ordered");
    expect(statuses.at(-1)).toBe("draft");
    expect([...store.movements.values()].every((m) => m.createdAt < now.toISOString())).toBe(true);
    const tea = products.find((p) => p.sku === "MNT-TEA")!;
    expect(store.stockOf(tea.id, "wh-central") + store.stockOf(tea.id, "wh-city") + store.stockOf(tea.id, "wh-mall")).toBeLessThanOrEqual(tea.reorderLevel);
    expect(DEMO_USERS.map((u) => u.role)).toEqual(["admin", "manager", "clerk"]);

    // The engine keeps working on top of the generated history, and restores from the change log alone.
    const engine = new SyncEngine(store, () => now);
    const r = engine.push({ deviceId: "test-device", ops: [{ opId: "op-new-po", kind: "upsert", entity: "purchaseOrder", baseVersion: 0, record: { id: "po-new001", supplierId: "sup-coast", warehouseId: "wh-central", note: "", expectedOn: "", lines: [{ productId: tea.id, qty: 40, unitCostMinor: tea.costMinor }] } }] }, { userId: "u-manager", role: "manager" });
    expect(r.results[0]!.status).toBe("applied");
    expect(store.getRecord("purchaseOrder", "po-new001")!.number).toBe(`PO-${String(statuses.length + 1).padStart(4, "0")}`);
    const restored = MemoryServerStore.fromChanges(store.changes);
    expect(restored.stock).toEqual(store.stock);
    expect(restored.listRecords("purchaseOrder")).toHaveLength(statuses.length + 1);
  });
});
