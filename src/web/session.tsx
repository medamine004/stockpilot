// App-wide state for a signed-in user: their session, this device's replica, the merged view, and sync control.
import { createContext, useContext } from "react";
import type { User } from "../auth/auth.ts";
import { can as canDo } from "../domain/permissions.ts";
import type { Action } from "../domain/permissions.ts";
import type { Replica, View } from "../sync/replica.ts";
import type { Backend } from "./backend.ts";

export interface Session {
  backend: Backend;
  user: User;
  token: string;
  replica: Replica;
  view: View;
  /** Local calendar day, refreshed every minute. */
  today: string;
  /** Demo only: whether this device can reach the (in-page) server. Real deployments follow the network. */
  online: boolean;
  setOnline(v: boolean): void;
  syncNow(): Promise<void>;
  signOut(): void;
}

export const SessionCtx = createContext<Session | null>(null);

export function useSession(): Session & { can: (a: Action) => boolean } {
  const s = useContext(SessionCtx);
  if (!s) throw new Error("useSession outside a signed-in page");
  return { ...s, can: (a: Action) => canDo(s.user.role, a) };
}

export function useNames() {
  const { view } = useSession();
  const product = new Map(view.products.map((p) => [p.id, p]));
  const place = new Map(view.warehouses.map((w) => [w.id, w]));
  const supplier = new Map(view.suppliers.map((s) => [s.id, s]));
  return {
    product: (id: string) => product.get(id)?.name ?? "Unknown product",
    place: (id: string) => place.get(id)?.name ?? "Unknown location",
    supplier: (id: string) => supplier.get(id)?.name ?? "No supplier",
    productById: product,
  };
}
