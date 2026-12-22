import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { User } from "../auth/auth.ts";
import { localDay } from "../domain/analytics.ts";
import { DemoBackend, createBackend } from "./backend.ts";
import type { Backend } from "./backend.ts";
import { DemoBanner } from "./banner.tsx";
import { Device } from "./device.ts";
import { Landing, LoginPage } from "./pages/Public.tsx";
import { Shell } from "./pages/Shell.tsx";
import { SessionCtx } from "./session.tsx";
import type { Session } from "./session.tsx";
import { ThemeButton, useTheme } from "./theme.tsx";
import { BrandMark, Loading, ToastProvider, navigate, useRoute } from "./ui.tsx";

const TOKEN_KEY = "stockpilot-session";
export function App({ backend: given }: { backend?: Backend }) {
  const [backend] = useState(() => given ?? createBackend(localStorage));
  const [theme, toggleTheme] = useTheme();
  const route = useRoute();
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState<User | null>(null);
  const [checked, setChecked] = useState(!token);

  const [device] = useState(() => new Device(backend, localStorage));
  const replica = device.replica;
  const view = useSyncExternalStore(useCallback((fn) => replica.subscribe(fn), [replica]), () => replica.view());

  useEffect(() => {
    if (!token) return;
    let live = true;
    backend.me(token).then(
      (u) => { if (live) { device.signIn(token, u); setUser(u); setChecked(true); } },
      () => { if (live) { sessionStorage.removeItem(TOKEN_KEY); device.signIn(null, null); setToken(null); setChecked(true); } },
    );
    return () => { live = false; };
  }, [backend, token, device]);

  const [online, setOnlineState] = useState(true);
  const syncNow = useCallback(() => replica.sync(), [replica]);
  const setOnline = useCallback((v: boolean) => {
    device.setOnline(v);
    setOnlineState(v);
    if (v) void replica.sync();
  }, [device, replica]);

  // Sync on sign-in, every 20 s, shortly after each local change, and when the network comes back.
  useEffect(() => {
    if (!user) return;
    const r = replica;
    void r.sync();
    const every = setInterval(() => void r.sync(), 20_000);
    let pending: ReturnType<typeof setTimeout> | undefined;
    let last = r.outbox.length;
    const off = r.subscribe(() => {
      // New local change, or changes made while the last sync was running (that sync did not send them).
      const grew = r.outbox.length > last && r.status !== "syncing";
      const leftOver = r.status === "idle" && r.outbox.length > 0;
      if (grew || leftOver) { clearTimeout(pending); pending = setTimeout(() => void r.sync(), 400); }
      last = r.outbox.length;
    });
    const back = () => void r.sync();
    addEventListener("online", back);
    return () => { clearInterval(every); clearTimeout(pending); off(); removeEventListener("online", back); };
  }, [user, replica]);

  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    const t = setInterval(() => setToday(localDay(new Date())), 60_000);
    return () => clearInterval(t);
  }, []);

  const signIn = useCallback((t: string, u: User) => {
    sessionStorage.setItem(TOKEN_KEY, t);
    device.signIn(t, u);
    setToken(t);
    setUser(u);
    navigate("/app");
  }, [device]);

  const signOut = useCallback(() => {
    if (token) void backend.logout(token).catch(() => undefined);
    sessionStorage.removeItem(TOKEN_KEY);
    device.signIn(null, null);
    setToken(null);
    setUser(null);
    navigate("/login");
  }, [backend, token, device]);

  const session = useMemo<Session | null>(() => (user && token ? {
    backend, user, token, replica, view, today, online, setOnline, syncNow, signOut,
  } : null), [backend, user, token, replica, view, today, online, setOnline, syncNow, signOut]);

  const isApp = route.startsWith("/app");
  useEffect(() => {
    if (isApp && checked && !user) navigate("/login");
  }, [isApp, checked, user]);

  let page;
  if (isApp) {
    page = session ? <SessionCtx.Provider value={session}><Shell route={route} theme={theme} toggleTheme={toggleTheme} /></SessionCtx.Provider> : <main className="center-page"><Loading /></main>;
  } else {
    const demo = backend instanceof DemoBackend;
    page = (
      <div className="site">
        {demo && <DemoBanner />}
        <header className="site-head">
          <a className="brand" href="#/"><BrandMark /><span><b>StockPilot</b><small>Inventory that works offline</small></span></a>
          <nav aria-label="Site">
            <ThemeButton theme={theme} toggle={toggleTheme} />
            {user ? <a className="btn primary" href="#/app">Open the app</a> : route !== "/login" && <a className="btn primary" href="#/login">Sign in</a>}
          </nav>
        </header>
        {route === "/login" ? <LoginPage backend={backend} onSignedIn={signIn} /> : <Landing />}
        <footer className="site-foot">
          <span>StockPilot is a portfolio project by Med Amine Labaoui, built with AI coding assistance. <a href="https://github.com/medamine004/stockpilot">Source on GitHub</a></span>
        </footer>
      </div>
    );
  }
  return <ToastProvider>{page}</ToastProvider>;
}
