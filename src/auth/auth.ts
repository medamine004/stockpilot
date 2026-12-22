// User accounts and sessions. The same rules run on the server (SQLite, scrypt) and in the browser demo
// (memory, a clearly marked demo hasher). Tokens are stored only as digests.
import { RuleError } from "../domain/inventory.ts";
import { ROLES } from "../domain/permissions.ts";
import type { Actor, Role } from "../domain/permissions.ts";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  createdAt: string;
}
export interface StoredUser extends User { passwordHash: string }

export interface AuthStore {
  findUserByEmail(email: string): StoredUser | undefined;
  getUser(id: string): StoredUser | undefined;
  listUsers(): StoredUser[];
  putUser(user: StoredUser): void;
  createSession(digest: string, userId: string, expiresAt: string): void;
  getSession(digest: string): { userId: string; expiresAt: string } | undefined;
  deleteSession(digest: string): void;
  deleteSessionsOf(userId: string): void;
}

export interface Crypto {
  hashPassword(password: string): string;
  verifyPassword(password: string, hash: string): boolean;
  newToken(): string;
  newId(): string;
  digest(token: string): string;
}

export interface UserInput { email: string; name: string; role: Role; password: string }
export interface UserPatch { name?: string; role?: Role; active?: boolean; password?: string }

const SESSION_HOURS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const publicUser = ({ passwordHash: _h, ...u }: StoredUser): User => u;

export class AuthService {
  private readonly store: AuthStore;
  private readonly crypto: Crypto;
  private readonly now: () => Date;
  constructor(store: AuthStore, crypto: Crypto, now: () => Date = () => new Date()) {
    this.store = store;
    this.crypto = crypto;
    this.now = now;
  }

  login(email: string, password: string): { token: string; user: User } {
    const user = this.store.findUserByEmail(String(email ?? "").trim().toLowerCase());
    // Same message for unknown e-mail, wrong password and deactivated account: no account discovery.
    if (!user || !user.active || !this.crypto.verifyPassword(String(password ?? ""), user.passwordHash)) {
      throw new RuleError("invalid_credentials", "E-mail or password is incorrect.");
    }
    const token = this.crypto.newToken();
    const expires = new Date(this.now().getTime() + SESSION_HOURS * 3600_000).toISOString();
    this.store.createSession(this.crypto.digest(token), user.id, expires);
    return { token, user: publicUser(user) };
  }

  /** The user behind a session token, or an error when the session is unknown, expired or the user deactivated. */
  me(token: string): User {
    const digest = this.crypto.digest(String(token ?? ""));
    const s = this.store.getSession(digest);
    const user = s && this.store.getUser(s.userId);
    if (!s || !user || !user.active || s.expiresAt <= this.now().toISOString()) {
      if (s) this.store.deleteSession(digest);
      throw new RuleError("unauthorized", "Your session has ended. Sign in again.");
    }
    return publicUser(user);
  }

  actor(token: string): Actor {
    const u = this.me(token);
    return { userId: u.id, role: u.role };
  }

  logout(token: string): void {
    this.store.deleteSession(this.crypto.digest(String(token ?? "")));
  }

  listUsers(actor: Actor): User[] {
    this.admin(actor);
    return this.store.listUsers().map(publicUser).sort((a, b) => a.name.localeCompare(b.name));
  }

  createUser(actor: Actor | "bootstrap", input: UserInput): User {
    if (actor !== "bootstrap") this.admin(actor);
    const email = String(input.email ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 120) throw new RuleError("invalid_email", "Enter a valid e-mail address.", "email");
    if (this.store.findUserByEmail(email)) throw new RuleError("duplicate_email", "A user with this e-mail already exists.", "email");
    const user: StoredUser = {
      id: this.crypto.newId(), email, name: this.name(input.name), role: this.role(input.role), active: true,
      createdAt: this.now().toISOString(), passwordHash: this.crypto.hashPassword(this.password(input.password)),
    };
    this.store.putUser(user);
    return publicUser(user);
  }

  updateUser(actor: Actor, id: string, patch: UserPatch): User {
    this.admin(actor);
    const user = this.store.getUser(id);
    if (!user) throw new RuleError("not_found", "User not found.");
    const next: StoredUser = { ...user };
    if (patch.name !== undefined) next.name = this.name(patch.name);
    if (patch.role !== undefined) next.role = this.role(patch.role);
    if (patch.active !== undefined) next.active = !!patch.active;
    if (patch.password) next.passwordHash = this.crypto.hashPassword(this.password(patch.password));
    if (id === actor.userId && (next.role !== "admin" || !next.active)) {
      throw new RuleError("self_lockout", "You cannot remove your own administrator access.");
    }
    const admins = this.store.listUsers().filter((u) => u.active && u.role === "admin" && u.id !== id).length;
    if (user.role === "admin" && user.active && (next.role !== "admin" || !next.active) && admins === 0) {
      throw new RuleError("last_admin", "Keep at least one active administrator.");
    }
    this.store.putUser(next);
    if (!next.active || patch.password || next.role !== user.role) this.store.deleteSessionsOf(id);
    return publicUser(next);
  }

  private admin(actor: Actor) {
    if (actor.role !== "admin") throw new RuleError("forbidden", "Only administrators can manage users.");
  }
  private name(v: unknown): string {
    const n = String(v ?? "").trim().replace(/\s+/g, " ");
    if (n.length < 2 || n.length > 60) throw new RuleError("invalid_name", "Name: 2–60 characters.", "name");
    return n;
  }
  private role(v: unknown): Role {
    if (!ROLES.includes(v as Role)) throw new RuleError("invalid_role", "Choose a role.", "role");
    return v as Role;
  }
  private password(v: unknown): string {
    const p = String(v ?? "");
    if (p.length < 10 || p.length > 200) throw new RuleError("weak_password", "Password: at least 10 characters.", "password");
    return p;
  }
}

/** In-memory AuthStore for the browser demo and tests. */
export class MemoryAuthStore implements AuthStore {
  users = new Map<string, StoredUser>();
  sessions = new Map<string, { userId: string; expiresAt: string }>();
  findUserByEmail(email: string) { return [...this.users.values()].find((u) => u.email === email); }
  getUser(id: string) { return this.users.get(id); }
  listUsers() { return [...this.users.values()]; }
  putUser(user: StoredUser) { this.users.set(user.id, { ...user }); }
  createSession(digest: string, userId: string, expiresAt: string) { this.sessions.set(digest, { userId, expiresAt }); }
  getSession(digest: string) { return this.sessions.get(digest); }
  deleteSession(digest: string) { this.sessions.delete(digest); }
  deleteSessionsOf(userId: string) { for (const [k, s] of this.sessions) if (s.userId === userId) this.sessions.delete(k); }
}

/**
 * Browser demo only: passwords are kept with a "demo:" prefix, not hashed. The demo runs entirely in the
 * visitor's browser with fictional accounts, so there is nothing to protect; the real server uses scrypt.
 */
export const demoCrypto: Crypto = {
  hashPassword: (p) => `demo:${p}`,
  verifyPassword: (p, h) => h === `demo:${p}`,
  newToken: () => crypto.randomUUID(),
  newId: () => `u-${crypto.randomUUID().slice(0, 8)}`,
  digest: (t) => t,
};
