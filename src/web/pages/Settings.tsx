import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { User } from "../../auth/auth.ts";
import type { Role } from "../../domain/permissions.ts";
import { ROLE_LABEL, ROLE_SUMMARY } from "../../domain/permissions.ts";
import type { Warehouse } from "../../domain/inventory.ts";
import { qty } from "../format.ts";
import { useSession } from "../session.tsx";
import { Empty, ErrorBox, Field, FormError, Icon, Loading, Modal, Select, useAction } from "../ui.tsx";
import { PendingTag } from "./Products.tsx";
import { SignOutButton } from "./Shell.tsx";

const ROLES: Role[] = ["clerk", "manager", "admin"];

export function Settings() {
  const { can } = useSession();
  return (
    <div className="page">
      <div className="page-head"><div><h1>Settings</h1></div></div>
      <Profile />
      <Locations />
      {can("users.manage") && <Users />}
    </div>
  );
}

function Profile() {
  const { user, backend } = useSession();
  return (
    <section className="card">
      <h2>Your account</h2>
      <dl className="kv">
        <div><dt>Name</dt><dd>{user.name}</dd></div>
        <div><dt>E-mail</dt><dd>{user.email}</dd></div>
        <div><dt>Role</dt><dd>{ROLE_LABEL[user.role]}</dd></div>
      </dl>
      <p className="muted small">{ROLE_SUMMARY[user.role]}</p>
      {backend.mode === "demo" && <p className="muted small">Demo accounts and passwords are stored unencrypted in this browser only. They are not real security; the server version hashes passwords with scrypt.</p>}
      <SignOutButton className="btn" />
    </section>
  );
}

function Locations() {
  const { view, can } = useSession();
  const [editing, setEditing] = useState<Warehouse | "new" | null>(null);
  const units = (id: string) => view.products.reduce((s, p) => s + (p.byWarehouse[id] ?? 0), 0);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Locations</h2>
        {can("warehouse.write") && <button className="btn sm" onClick={() => setEditing("new")}><Icon name="plus" />New location</button>}
      </div>
      <div className="table-wrap" tabIndex={0}>
        <table className="data">
          <thead><tr><th scope="col">Location</th><th scope="col">Type</th><th scope="col" className="right">Units held</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{view.warehouses.map((w) => (
            <tr key={w.id}>
              <td><strong>{w.name}</strong><small className="mono">{w.code}{w.active ? "" : " · closed"}</small>{w.pending && <PendingTag />}</td>
              <td>{w.kind === "shop" ? "Shop" : "Warehouse"}</td>
              <td className="right num">{qty(units(w.id))}</td>
              <td className="right">{can("warehouse.write") && <button className="btn ghost sm" onClick={() => setEditing(w)} aria-label={`Edit ${w.name}`}>Edit</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!can("warehouse.write") && <p className="muted small">Only administrators can add or close locations.</p>}
      <Modal title={editing === "new" ? "New location" : "Edit location"} open={editing !== null} onClose={() => setEditing(null)}>
        {editing && <LocationForm place={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </section>
  );
}

function LocationForm({ place, onDone }: { place: Warehouse | undefined; onDone: () => void }) {
  const { replica } = useSession();
  const [code, setCode] = useState(place?.code ?? "");
  const [name, setName] = useState(place?.name ?? "");
  const [kind, setKind] = useState<string>(place?.kind ?? "shop");
  const [active, setActive] = useState(place?.active ?? true);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => replica.save("warehouse", { code, name, kind: kind as Warehouse["kind"], active }, place?.id), place ? "Location updated." : "Location added.");
    if (ok) onDone();
  };
  return (
    <form onSubmit={submit} noValidate className="grid">
      <FormError error={error} fields={["code", "name", "kind"]} />
      <div className="two">
        <Field label="Name" name="name" value={name} onChange={setName} error={error} required />
        <Field label="Code" name="code" value={code} onChange={setCode} error={error} hint="Short, e.g. SH-PORT" required />
      </div>
      <Select label="Type" name="kind" value={kind} onChange={setKind} error={error} options={[{ value: "shop", label: "Shop" }, { value: "warehouse", label: "Warehouse" }]} />
      {place && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Open (a location can only be closed when it holds no stock)</label>}
      <div className="row-actions"><button className="btn primary" disabled={busy}>Save</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function Users() {
  const { backend, token, user: me } = useSession();
  const [users, setUsers] = useState<User[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<User | "new" | null>(null);
  useEffect(() => {
    let live = true;
    backend.listUsers(token).then((u) => { if (live) { setUsers(u); setLoadError(""); } }, (e: Error) => { if (live) setLoadError(e.message); });
    return () => { live = false; };
  }, [backend, token, version]);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Users</h2>
        <button className="btn sm" onClick={() => setEditing("new")}><Icon name="plus" />New user</button>
      </div>
      {loadError ? <ErrorBox message={loadError} onRetry={() => setVersion((v) => v + 1)} /> : !users ? <Loading /> : users.length === 0 ? <Empty title="No users" /> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="data">
            <thead><tr><th scope="col">Name</th><th scope="col" className="hide-sm">E-mail</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{users.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.name}</strong>{u.id === me.id && <small>You</small>}</td>
                <td className="hide-sm">{u.email}</td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.active ? "Active" : "Deactivated"}</td>
                <td className="right"><button className="btn ghost sm" onClick={() => setEditing(u)} aria-label={`Edit ${u.name}`}>Edit</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <Modal title={editing === "new" ? "New user" : "Edit user"} open={editing !== null} onClose={() => setEditing(null)}>
        {editing && <UserForm target={editing === "new" ? undefined : editing} onDone={() => { setEditing(null); setVersion((v) => v + 1); }} />}
      </Modal>
    </section>
  );
}

function UserForm({ target, onDone }: { target: User | undefined; onDone: () => void }) {
  const { backend, token } = useSession();
  const [name, setName] = useState(target?.name ?? "");
  const [email, setEmail] = useState(target?.email ?? "");
  const [role, setRole] = useState<string>(target?.role ?? "clerk");
  const [password, setPassword] = useState("");
  const [active, setActive] = useState(target?.active ?? true);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => target
      ? backend.updateUser(token, target.id, { name, role: role as Role, active, ...(password ? { password } : {}) })
      : backend.createUser(token, { name, email, role: role as Role, password }), target ? "User updated." : "User created.");
    if (ok) onDone();
  };
  return (
    <form onSubmit={submit} noValidate className="grid">
      <FormError error={error} fields={["name", "email", "role", "password"]} />
      <Field label="Name" name="name" value={name} onChange={setName} error={error} required />
      {!target && <Field label="E-mail" name="email" type="email" value={email} onChange={setEmail} error={error} required />}
      <Select label="Role" name="role" value={role} onChange={setRole} error={error} hint={ROLE_SUMMARY[role as Role]} options={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))} />
      <Field label={target ? "New password (optional)" : "Password"} name="password" type="password" autoComplete="new-password" value={password} onChange={setPassword} error={error} hint="At least 10 characters" />
      {target && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Active (deactivating signs the user out everywhere)</label>}
      <div className="row-actions"><button className="btn primary" disabled={busy}>Save</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}
