import { useState } from "react";
import { ROLE_LABEL } from "../../domain/permissions.ts";
import type { Action } from "../../domain/permissions.ts";
import { DemoBanner } from "../banner.tsx";
import { ago } from "../format.ts";
import { useSession } from "../session.tsx";
import { BrandMark, Empty, Icon, Modal, initials } from "../ui.tsx";
import type { IconName } from "../ui.tsx";
import { ThemeButton } from "../theme.tsx";
import { Analytics } from "./Analytics.tsx";
import { Dashboard } from "./Dashboard.tsx";
import { Movements } from "./Movements.tsx";
import { OrderPage, Orders, Suppliers } from "./Purchasing.tsx";
import { ProductPage, Products } from "./Products.tsx";
import { Reorder } from "./Reorder.tsx";
import { Scan } from "./Scan.tsx";
import { Settings } from "./Settings.tsx";
import { SyncPage } from "./Sync.tsx";

interface NavItem { path: string; label: string; icon: IconName; needs?: Action }
const NAV: NavItem[] = [
  { path: "/app", label: "Dashboard", icon: "home" },
  { path: "/app/products", label: "Products", icon: "box" },
  { path: "/app/scan", label: "Scan", icon: "scan" },
  { path: "/app/movements", label: "Movements", icon: "list" },
  { path: "/app/purchasing", label: "Purchasing", icon: "truck" },
  { path: "/app/reorder", label: "Reorder", icon: "trend" },
  { path: "/app/analytics", label: "Analytics", icon: "chart" },
  { path: "/app/sync", label: "Sync", icon: "sync" },
  { path: "/app/settings", label: "Settings", icon: "settings" },
];
const MOBILE = ["/app", "/app/products", "/app/scan", "/app/purchasing"];

function active(route: string, path: string) {
  if (path === "/app") return route === "/app" || route === "/app/";
  return route === path || route.startsWith(path + "/") || (path === "/app/purchasing" && route.startsWith("/app/suppliers"));
}

function SyncChip() {
  const { replica, online } = useSession();
  const waiting = replica.outbox.length;
  const conflicts = replica.conflicts.length;
  let text: string;
  let tone = "ok";
  if (replica.status === "signed_out") { text = waiting ? `Session ended · ${waiting} waiting` : "Session ended"; tone = "err"; }
  else if (replica.status === "syncing") text = "Syncing…";
  else if (!online || replica.status === "offline") { text = waiting ? `Offline · ${waiting} waiting` : "Offline"; tone = "warn"; }
  else if (replica.status === "error") { text = "Sync failed"; tone = "err"; }
  else if (waiting) { text = `${waiting} waiting`; tone = "warn"; }
  else text = `Synced ${ago(replica.lastSyncAt)}`;
  return (
    <a className={`sync-chip ${tone}`} href={replica.status === "signed_out" ? "#/login" : "#/app/sync"}>
      <Icon name={tone === "warn" && (!online || replica.status === "offline") ? "wifiOff" : "sync"} />
      <span>{text}</span>
      {conflicts > 0 && <b className="count" aria-label={`${conflicts} rejected changes`}>{conflicts}</b>}
    </a>
  );
}

function Connection() {
  const { online, setOnline, backend } = useSession();
  if (backend.mode !== "demo") return null;
  return (
    <button className={`switch ${online ? "on" : ""}`} role="switch" aria-checked={online} onClick={() => setOnline(!online)} title="Simulate losing the network on this device">
      <span className="knob" aria-hidden="true" />{online ? "Online" : "Offline"}
    </button>
  );
}

function SignOutButton({ className = "btn ghost" }: { className?: string }) {
  const { replica, signOut, syncNow } = useSession();
  const [ask, setAsk] = useState(false);
  const waiting = replica.outbox.length;
  return (
    <>
      <button className={className} onClick={() => (waiting ? setAsk(true) : signOut())}><Icon name="logout" />Sign out</button>
      <Modal title="Changes not yet synced" open={ask} onClose={() => setAsk(false)}>
        <p>{waiting} change{waiting === 1 ? " is" : "s are"} saved on this device but not yet on the server. If you sign out now, the next person to sign in here would send {waiting === 1 ? "it" : "them"} under their own name.</p>
        <div className="row-actions">
          <button className="btn primary" onClick={async () => { await syncNow(); if (!replica.outbox.length) signOut(); }}>Sync, then sign out</button>
          <button className="btn danger" onClick={() => { replica.discardOutbox(); signOut(); }}>Discard and sign out</button>
          <button className="btn ghost" onClick={() => setAsk(false)}>Cancel</button>
        </div>
      </Modal>
    </>
  );
}

function Page({ route }: { route: string }) {
  const { can } = useSession();
  const parts = route.split("/").filter(Boolean); // ["app", ...]
  const [section, id] = [parts[1] ?? "", parts[2]];
  switch (section) {
    case "": return <Dashboard />;
    case "products": return id ? <ProductPage id={decodeURIComponent(id)} /> : <Products />;
    case "scan": return <Scan />;
    case "movements": return <Movements />;
    case "purchasing": return id ? <OrderPage id={decodeURIComponent(id)} /> : <Orders />;
    case "suppliers": return <Suppliers />;
    case "reorder": return <Reorder />;
    case "analytics": return <Analytics />;
    case "sync": return <SyncPage />;
    case "settings": return <Settings />;
    default:
      void can;
      return <Empty icon="alert" title="Page not found"><a href="#/app">Back to the dashboard</a></Empty>;
  }
}

export function Shell({ route, theme, toggleTheme }: { route: string; theme: string; toggleTheme: () => void }) {
  const { user, backend } = useSession();
  const [more, setMore] = useState(false);
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      {backend.mode === "demo" && <DemoBanner />}
      <header className="topbar">
        <div className="topbar-row">
          <a className="brand" href="#/app"><BrandMark /><span><b>StockPilot</b><small>Atlas Pantry{backend.mode === "demo" ? " (demo)" : ""}</small></span></a>
          <div className="topbar-tools">
            <Connection />
            <SyncChip />
            <ThemeButton theme={theme} toggle={toggleTheme} />
            <a className="who" href="#/app/settings">
              <span className="sr-only">Account settings: </span>
              <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
              <span className="who-text"><b>{user.name}</b><small>{ROLE_LABEL[user.role]}</small></span>
            </a>
          </div>
        </div>
        <nav className="tabs" aria-label="Main navigation">
          {NAV.map((n) => (
            <a key={n.path} href={`#${n.path}`} aria-current={active(route, n.path) ? "page" : undefined}><Icon name={n.icon} />{n.label}</a>
          ))}
        </nav>
      </header>
      <main id="main" className="content" tabIndex={-1}>
        <Page route={route} />
      </main>
      <nav className="bottom-nav" aria-label="Quick navigation">
        {NAV.filter((n) => MOBILE.includes(n.path)).map((n) => (
          <a key={n.path} href={`#${n.path}`} aria-current={active(route, n.path) ? "page" : undefined}><Icon name={n.icon} /><span>{n.label}</span></a>
        ))}
        <button onClick={() => setMore(true)} aria-haspopup="dialog"><Icon name="more" /><span>More</span></button>
      </nav>
      <Modal title="All pages" open={more} onClose={() => setMore(false)}>
        <nav aria-label="All pages" className="more-list">
          {NAV.map((n) => <a key={n.path} href={`#${n.path}`} onClick={() => setMore(false)} aria-current={active(route, n.path) ? "page" : undefined}><Icon name={n.icon} />{n.label}</a>)}
        </nav>
        <div className="row-actions" style={{ marginTop: 12 }}><SignOutButton className="btn" /></div>
      </Modal>
    </div>
  );
}

export { SignOutButton };
