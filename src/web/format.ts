// Display formatting. Money is stored in minor units (millimes: 1 TND = 1000).
import type { MovementType, PoStatus } from "../domain/inventory.ts";

export const CURRENCY = "TND";

export function money(minor: number, opts: { short?: boolean } = {}): string {
  const v = minor / 1000;
  if (opts.short && Math.abs(v) >= 10_000) return `${(v / 1000).toLocaleString("en-GB", { maximumFractionDigits: 1 })}k ${CURRENCY}`;
  return `${v.toLocaleString("en-GB", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ${CURRENCY}`;
}

/** Parses "18.5" or "18,500" style input into millimes; NaN when it is not a number. */
export function parseMoney(input: string): number {
  const t = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{0,3})?$/.test(t)) return Number.NaN;
  return Math.round(Number(t) * 1000);
}
export const moneyInput = (minor: number) => (minor / 1000).toFixed(3);

export const qty = (n: number) => n.toLocaleString("en-GB");

export function shortDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
export function longDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}
export function stamp(iso: string): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return stamp(iso);
}

export const MOVEMENT_LABEL: Record<MovementType, string> = {
  receive: "Receipt", issue: "Sale", adjust: "Correction", transfer_out: "Transfer out", transfer_in: "Transfer in",
};
export const PO_LABEL: Record<PoStatus, string> = { draft: "Draft", ordered: "Ordered", received: "Received", cancelled: "Cancelled" };
export const STOCK_LABEL = { ok: "In stock", low: "Low", out: "Out of stock" } as const;

export function signed(type: MovementType, n: number): string {
  const d = type === "issue" || type === "transfer_out" ? -n : n;
  return `${d > 0 ? "+" : d < 0 ? "−" : ""}${qty(Math.abs(d))}`;
}
