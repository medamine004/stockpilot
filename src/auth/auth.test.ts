import { describe, expect, it } from "vitest";
import { RuleError } from "../domain/inventory.ts";
import { AuthService, MemoryAuthStore, demoCrypto } from "./auth.ts";

const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { if (e instanceof RuleError) return e.code; throw e; }
  return "ok";
};

function setup() {
  let now = new Date("2027-01-04T09:00:00Z");
  const store = new MemoryAuthStore();
  const auth = new AuthService(store, demoCrypto, () => now);
  const admin = auth.createUser("bootstrap", { email: "Admin@Example.com", name: "Ada Admin", role: "admin", password: "correct horse 1" });
  const asAdmin = { userId: admin.id, role: "admin" as const };
  return { auth, store, admin, asAdmin, tick: (hours: number) => { now = new Date(now.getTime() + hours * 3600_000); } };
}

describe("AuthService", () => {
  it("signs in with a normalised e-mail and returns the user without the password hash", () => {
    const { auth } = setup();
    const { token, user } = auth.login(" admin@example.com ", "correct horse 1");
    expect(user).toMatchObject({ email: "admin@example.com", role: "admin" });
    expect(user).not.toHaveProperty("passwordHash");
    expect(auth.me(token).name).toBe("Ada Admin");
  });

  it("gives the same answer for a wrong password, an unknown e-mail and a deactivated account", () => {
    const { auth, asAdmin } = setup();
    const clerk = auth.createUser(asAdmin, { email: "c@example.com", name: "Cleo Clerk", role: "clerk", password: "clerk password" });
    auth.updateUser(asAdmin, clerk.id, { active: false });
    const messages = [
      () => auth.login("admin@example.com", "wrong password"),
      () => auth.login("nobody@example.com", "whatever 123"),
      () => auth.login("c@example.com", "clerk password"),
    ].map((fn) => { try { fn(); return ""; } catch (e) { return (e as Error).message; } });
    expect(new Set(messages)).toEqual(new Set(["E-mail or password is incorrect."]));
  });

  it("ends sessions on sign-out, after 12 hours, and when an account is changed", () => {
    const { auth, asAdmin, tick } = setup();
    const a = auth.login("admin@example.com", "correct horse 1").token;
    auth.logout(a);
    expect(code(() => auth.me(a))).toBe("unauthorized");
    const b = auth.login("admin@example.com", "correct horse 1").token;
    tick(11);
    expect(auth.me(b).role).toBe("admin");
    tick(2);
    expect(code(() => auth.me(b))).toBe("unauthorized");
    const clerk = auth.createUser(asAdmin, { email: "c@example.com", name: "Cleo Clerk", role: "clerk", password: "clerk password" });
    const c = auth.login("c@example.com", "clerk password").token;
    auth.updateUser(asAdmin, clerk.id, { role: "manager" });
    expect(code(() => auth.me(c))).toBe("unauthorized");
    const d = auth.login("c@example.com", "clerk password").token;
    auth.updateUser(asAdmin, clerk.id, { password: "a brand new password" });
    expect(code(() => auth.me(d))).toBe("unauthorized");
    expect(auth.login("c@example.com", "a brand new password").user.role).toBe("manager");
  });

  it("validates new users and lets only administrators manage them", () => {
    const { auth, asAdmin } = setup();
    expect(code(() => auth.createUser(asAdmin, { email: "bad", name: "Bad", role: "clerk", password: "long enough pw" }))).toBe("invalid_email");
    expect(code(() => auth.createUser(asAdmin, { email: "admin@example.com", name: "Dup", role: "clerk", password: "long enough pw" }))).toBe("duplicate_email");
    expect(code(() => auth.createUser(asAdmin, { email: "x@example.com", name: "X Y", role: "clerk", password: "short" }))).toBe("weak_password");
    expect(code(() => auth.createUser(asAdmin, { email: "x@example.com", name: "X Y", role: "owner" as never, password: "long enough pw" }))).toBe("invalid_role");
    const m = auth.createUser(asAdmin, { email: "m@example.com", name: "Max Manager", role: "manager", password: "long enough pw" });
    const asManager = { userId: m.id, role: "manager" as const };
    expect(code(() => auth.listUsers(asManager))).toBe("forbidden");
    expect(code(() => auth.createUser(asManager, { email: "y@example.com", name: "Y Z", role: "admin", password: "long enough pw" }))).toBe("forbidden");
    expect(auth.listUsers(asAdmin).map((u) => u.name)).toEqual(["Ada Admin", "Max Manager"]);
  });

  it("never leaves the system without an active administrator", () => {
    const { auth, admin, asAdmin } = setup();
    expect(code(() => auth.updateUser(asAdmin, admin.id, { role: "manager" }))).toBe("self_lockout");
    const other = auth.createUser(asAdmin, { email: "b@example.com", name: "Bea Admin", role: "admin", password: "long enough pw" });
    const asOther = { userId: other.id, role: "admin" as const };
    expect(auth.updateUser(asOther, admin.id, { active: false }).active).toBe(false);
    auth.updateUser(asOther, admin.id, { active: true });
    auth.updateUser(asAdmin, other.id, { role: "clerk" });
    expect(code(() => auth.updateUser(asAdmin, admin.id, { active: false }))).toBe("self_lockout");
    expect(code(() => auth.updateUser(asAdmin, "u-missing", { name: "Ghost" }))).toBe("not_found");
  });
});
