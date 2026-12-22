import type { SyncEngine } from "./engine.ts";
import type { Op } from "./protocol.ts";

// Fictional shop catalogue for the demo.
const CATALOGUE: [string, string, string, number, number][] = [
  ["OLV-1L", "Olive oil 1 L", "bottle", 10, 42],
  ["CSC-1KG", "Couscous medium 1 kg", "bag", 20, 65],
  ["HAR-200", "Harissa 200 g", "jar", 15, 18],
  ["TMT-400", "Tomato paste 400 g", "can", 25, 30],
  ["DAT-500", "Deglet Nour dates 500 g", "box", 12, 9],
  ["MNT-TEA", "Green tea with mint", "box", 8, 0],
];

/** Fills an empty server with products and opening stock, as the "office" device. */
export function seedDemo(engine: SyncEngine): void {
  const ops: Op[] = [];
  CATALOGUE.forEach(([sku, name, unit, reorderLevel, opening], i) => {
    const id = `prod-${String(i + 1).padStart(3, "0")}`;
    ops.push({ opId: `seed-p-${i}`, kind: "product", product: { id, sku, name, unit, reorderLevel }, baseVersion: 0 });
    if (opening > 0) {
      ops.push({
        opId: `seed-m-${i}`, kind: "movement",
        movement: { id: `seed-mv-${i}`, productId: id, type: "receive", qty: opening, note: "Opening stock", deviceId: "office", createdAt: "2026-12-01T08:00:00.000Z" },
      });
    }
  });
  engine.push({ deviceId: "office", ops });
}
