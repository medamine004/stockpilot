// Small, fixed catalogue for automated tests (the browser demo uses demoData.ts instead).
import type { InputOf } from "../domain/inventory.ts";
import type { Actor } from "../domain/permissions.ts";
import type { SyncEngine } from "./engine.ts";
import type { Op } from "./protocol.ts";

export const ADMIN: Actor = { userId: "u-admin", role: "admin" };
export const MANAGER: Actor = { userId: "u-manager", role: "manager" };
export const CLERK: Actor = { userId: "u-clerk", role: "clerk" };

export const product = (sku: string, name: string, unit: string, reorderLevel: number, extra: Partial<InputOf<"product">> = {}): InputOf<"product"> => ({
  sku, name, unit, reorderLevel, category: "Pantry", barcode: "", supplierId: "sup-test01", priceMinor: 1000, costMinor: 600, active: true, ...extra,
});

const CATALOGUE: [string, string, string, number, number][] = [
  ["OLV-1L", "Olive oil 1 L", "bottle", 10, 42],
  ["CSC-1KG", "Couscous medium 1 kg", "bag", 20, 65],
  ["HAR-200", "Harissa 200 g", "jar", 15, 18],
  ["TMT-400", "Tomato paste 400 g", "can", 25, 30],
  ["DAT-500", "Deglet Nour dates 500 g", "box", 12, 9],
  ["MNT-TEA", "Green tea with mint", "box", 8, 0],
];

/** Two locations (wh-main, wh-shop), one supplier, six products with opening stock in wh-main. */
export function seedFixture(engine: SyncEngine): void {
  // A new SQLite database already contains the default "Main warehouse" (id wh-main).
  const hasMain = engine.pull(0).changes.some((c) => c.kind === "warehouse" && c.record.id === "wh-main");
  const ops: Op[] = [
    ...(hasMain ? [] : [{ opId: "seed-w-main", kind: "upsert", entity: "warehouse", baseVersion: 0, record: { id: "wh-main", code: "MAIN", name: "Main warehouse", kind: "warehouse", active: true } } as Op]),
    { opId: "seed-w-shop", kind: "upsert", entity: "warehouse", baseVersion: 0, record: { id: "wh-shop", code: "SHOP", name: "Shop", kind: "shop", active: true } },
    { opId: "seed-s-test", kind: "upsert", entity: "supplier", baseVersion: 0, record: { id: "sup-test01", name: "Test Supplier", contact: "", email: "", phone: "", leadTimeDays: 5, active: true } },
  ];
  CATALOGUE.forEach(([sku, name, unit, reorderLevel, opening], i) => {
    const id = `prod-${String(i + 1).padStart(3, "0")}`;
    ops.push({ opId: `seed-p-${i}0`, kind: "upsert", entity: "product", baseVersion: 0, record: { id, ...product(sku, name, unit, reorderLevel) } });
    if (opening > 0) {
      ops.push({
        opId: `seed-m-${i}0`, kind: "movement",
        movement: { id: `seed-mv-${i}`, productId: id, warehouseId: "wh-main", type: "receive", qty: opening, note: "Opening stock", createdAt: "2027-01-01T08:00:00.000Z" },
      });
    }
  });
  const bad = engine.push({ deviceId: "office", ops }, ADMIN).results.filter((r) => r.status !== "applied");
  if (bad.length) throw new Error(`Fixture seeding failed: ${JSON.stringify(bad)}`);
}
