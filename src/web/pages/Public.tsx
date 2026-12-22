import { useState } from "react";
import type { FormEvent } from "react";
import type { User } from "../../auth/auth.ts";
import { ROLE_LABEL, ROLE_SUMMARY } from "../../domain/permissions.ts";
import { DEMO_USERS } from "../../sync/demoData.ts";
import type { Backend } from "../backend.ts";
import { Field, FormError, Icon, useAction } from "../ui.tsx";
import type { IconName } from "../ui.tsx";

const FEATURES: [IconName, string, string][] = [
  ["wifiOff", "Keeps working offline", "Sales, receipts and transfers are saved on the device and sent when the connection returns. The server re-checks every one, so two tills cannot sell the same last box."],
  ["store", "Several locations", "A central warehouse and any number of shops, each with its own stock. Transfers move goods in one step that cannot be half-applied."],
  ["truck", "Suppliers and purchase orders", "Draft, place and receive orders. Receiving adds the stock to the right location with the order number on every line."],
  ["scan", "Barcode lookup", "Scan with the camera where the browser supports it, or with any USB or Bluetooth scanner that types the code."],
  ["trend", "Reorder suggestions", "A statistical forecast (exponential smoothing) from the sales history: daily rate, days of cover, and a suggested order with safety stock. Every number is explained."],
  ["users", "Roles", "Clerks record stock work, managers also run purchasing and corrections, administrators manage locations and accounts. Checked on the server, not only in the interface."],
];

export function Landing() {
  return (
    <main id="main" className="landing">
      <section className="hero">
        <div>
          <p className="eyebrow">Inventory · Offline-first · Multi-location</p>
          <h1>Stock you can trust, even when the network drops.</h1>
          <p className="lead">StockPilot tracks stock across a warehouse and shops, runs purchasing, and keeps every device usable without a connection. It syncs safely when the network returns.</p>
          <div className="actions">
            <a className="btn primary lg" href="#/login">Try the live demo</a>
            <a className="btn lg" href="https://github.com/medamine004/stockpilot">Read the code</a>
          </div>
          <p className="muted small">The demo runs entirely in your browser with a fictional company. No account is needed and nothing is sent anywhere.</p>
        </div>
        <figure className="hero-shot">
          <img src="screenshots/dashboard.jpg" alt="StockPilot dashboard with stock value, sales by location and reorder alerts" width="1280" height="800" />
        </figure>
      </section>

      <section className="features" aria-labelledby="f-title">
        <h2 id="f-title">What it does</h2>
        <ul>
          {FEATURES.map(([icon, title, text]) => (
            <li key={title}><Icon name={icon} /><h3>{title}</h3><p>{text}</p></li>
          ))}
        </ul>
      </section>

      <section className="limits" aria-labelledby="l-title">
        <h2 id="l-title">What it is not (yet)</h2>
        <ul>
          <li>A portfolio product with no real customers. The demo data is invented.</li>
          <li>The forecast is a transparent statistical method, not machine learning. It does not model promotions or seasons.</li>
          <li>No accounting, invoicing or point-of-sale integration. Shops record sales totals or individual sales by hand or by scanning.</li>
          <li>Purchase orders are received in full. Partial deliveries are not supported yet.</li>
        </ul>
      </section>
    </main>
  );
}

export function LoginPage({ backend, onSignedIn }: { backend: Backend; onSignedIn: (token: string, user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => backend.login(email, password));
    if (r) onSignedIn(r.token, r.user);
  };
  return (
    <main id="main" className="login">
      <form className="card login-card" onSubmit={submit} noValidate>
        <h1>Sign in</h1>
        <FormError error={error} fields={["email", "password"]} />
        <Field label="E-mail" name="email" type="email" autoComplete="username" value={email} onChange={setEmail} error={error} required />
        <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} error={error} required />
        <button className="btn primary block" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      {backend.mode === "demo" && (
        <section className="card demo-accounts" aria-labelledby="demo-acc">
          <h2 id="demo-acc">Demo accounts</h2>
          <p className="muted small">Fictional people. Each role sees and can do different things.</p>
          <ul>
            {DEMO_USERS.map((u) => (
              <li key={u.id}>
                <div><strong>{ROLE_LABEL[u.role]}</strong><span>{u.name}</span><small>{ROLE_SUMMARY[u.role]}</small></div>
                <button type="button" className="btn sm" aria-label={`Use the ${ROLE_LABEL[u.role]} account`} onClick={() => { setEmail(u.email); setPassword(u.password); }}>Use</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
