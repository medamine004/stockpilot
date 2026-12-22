// Roles and what each may do. Enforced by the sync engine and the user API on the server;
// devices check the same table only to hide buttons the server would refuse anyway.

export type Role = "admin" | "manager" | "clerk";
export const ROLES: readonly Role[] = ["admin", "manager", "clerk"];

export type Action =
  | "stock.receive" | "stock.issue" | "stock.adjust" | "stock.transfer"
  | "product.write" | "supplier.write" | "warehouse.write"
  | "po.write" | "po.order" | "po.cancel" | "po.receive"
  | "users.manage";

const CLERK: Action[] = ["stock.receive", "stock.issue", "stock.transfer", "po.receive"];
const MANAGER: Action[] = [...CLERK, "stock.adjust", "product.write", "supplier.write", "po.write", "po.order", "po.cancel"];
const GRANTS: Record<Role, ReadonlySet<Action>> = {
  clerk: new Set(CLERK),
  manager: new Set(MANAGER),
  admin: new Set<Action>([...MANAGER, "warehouse.write", "users.manage"]),
};

export function can(role: Role | undefined, action: Action): boolean {
  return !!role && GRANTS[role].has(action);
}

export const ROLE_LABEL: Record<Role, string> = { admin: "Administrator", manager: "Stock manager", clerk: "Stock clerk" };
export const ROLE_SUMMARY: Record<Role, string> = {
  clerk: "Records sales, receipts and transfers; receives purchase orders.",
  manager: "Everything a clerk does, plus stock corrections, products, suppliers and purchase orders.",
  admin: "Everything, plus warehouses and user accounts.",
};

export interface Actor { userId: string; role: Role }
