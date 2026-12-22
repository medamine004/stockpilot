// Shared building blocks: routing, icons, async state, toasts, dialogs, empty/loading/error states.
// (Adapted from ClinicFlow's UI kit; StockPilot has its own icon set, brand mark and styles.)
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

// ---------- hash router (works on static hosting) ----------
function subscribe(fn: () => void) {
  addEventListener("hashchange", fn);
  return () => removeEventListener("hashchange", fn);
}
export function useRoute(): string {
  return useSyncExternalStore(subscribe, () => location.hash.replace(/^#/, "") || "/", () => "/");
}
export function navigate(path: string): void {
  if (location.hash !== "#" + path) location.hash = path;
}

// ---------- icons (one stroke set, 24px grid) ----------
const PATHS = {
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  box: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  scan: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 8v8M10 8v8M13 8v8M17 8v8",
  swap: "M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7",
  truck: "M2 6h12v10H2zM14 10h4l3 3v3h-7zM6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  sync: "M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5",
  wifiOff: "M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4.2-2.4M19 12.9a10 10 0 0 0-2.8-1.9M1.4 9a15 15 0 0 1 4.4-2.8M22.6 9A15 15 0 0 0 10.7 5M12 20h.01",
  chart: "M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  left: "M15 18l-6-6 6-6",
  right: "M9 18l6-6-6-6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  check: "M5 12l5 5L20 7",
  alert: "M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7z",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  users: "M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 20v-1a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  store: "M3 9l1.5-5h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6",
  table: "M3 5h18v14H3zM3 10h18M9 10v9",
  camera: "M3 8h4l2-3h6l2 3h4v12H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
} as const;
export type IconName = keyof typeof PATHS;
export function Icon({ name, label }: { name: IconName; label?: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>
      <path d={PATHS[name]} />
    </svg>
  );
}

export function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <rect className="mark-bg" width="32" height="32" rx="5" />
      <path className="mark-fg" d="M7 17h8v8H7zM17 17h8v8h-8zM12 7h8v8h-8z" />
      <path className="mark-ac" d="M22 5l5 5-5 5z" />
    </svg>
  );
}

// ---------- async data ----------
export interface Async<T> {
  data: T | undefined;
  error: string;
  loading: boolean;
  reload: () => void;
}

/** Loads data and re-runs when deps change. Stale responses are ignored. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [tick, setTick] = useState(0);
  const all = [...deps, tick];
  const [state, setState] = useState<{ for: unknown[] | null; data?: T; error: string }>({ for: null, error: "" });
  useEffect(() => {
    let live = true;
    fn().then(
      (data) => { if (live) setState({ for: all, data, error: "" }); },
      (e: unknown) => { if (live) setState({ for: all, error: messageOf(e) }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are passed by the caller
  }, all);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const loading = !state.for || state.for.length !== all.length || state.for.some((v, i) => !Object.is(v, all[i]));
  return { data: state.data, error: state.error, loading, reload };
}

export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

// ---------- toasts ----------
interface ToastItem { id: number; text: string; kind: "ok" | "err" }
const ToastCtx = createContext<(text: string, kind?: "ok" | "err") => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, kind: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, text, kind }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-zone" role="status" aria-live="polite">
        {items.map((t) => <div key={t.id} className={`toast ${t.kind}`}><Icon name={t.kind === "ok" ? "check" : "alert"} />{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/** Runs an action with busy state; reports success as a toast and returns field errors. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const run = useCallback(async <T,>(fn: () => T | Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (success) toast(success);
      return r;
    } catch (e) {
      const field = (e as { field?: unknown })?.field;
      setError({ message: messageOf(e), ...(typeof field === "string" ? { field } : {}) });
      if (!field) toast(messageOf(e), "err");
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, error, run, clear: () => setError(null) };
}

// ---------- dialog ----------
export function Modal({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // jsdom has no showModal; fall back to the open attribute there.
    if (open && !d.open) { if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", ""); }
    if (!open && d.open) { if (typeof d.close === "function") d.close(); else d.removeAttribute("open"); }
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} aria-labelledby="modal-title">
      {open && (
        <>
          <div className="modal-head">
            <h2 id="modal-title">{title}</h2>
            <button className="btn ghost sm" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
          </div>
          <div className="modal-body">{children}</div>
        </>
      )}
    </dialog>
  );
}

// ---------- states ----------
export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="grid" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 18, width: `${90 - i * 12}%` }} />)}
    </div>
  );
}
export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="alert err" role="alert">
      <Icon name="alert" />
      <div style={{ flex: 1 }}>{message}</div>
      {onRetry && <button className="btn sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export function Empty({ icon = "inbox", title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon name={icon} /><strong>{title}</strong>{children && <div>{children}</div>}</div>;
}

/** Wraps an Async<T>: loading skeleton, error with retry, or the content. */
export function Load<T>({ state, children, rows }: { state: Async<T>; children: (data: T) => ReactNode; rows?: number }) {
  if (state.error) return <ErrorBox message={state.error} onRetry={state.reload} />;
  if (state.data === undefined) return <Loading {...(rows ? { rows } : {})} />;
  return <>{children(state.data)}</>;
}

export function Field(props: {
  label: string; name: string; value: string; onChange: (v: string) => void; error?: { message: string; field?: string } | null;
  type?: string; hint?: string; required?: boolean; autoComplete?: string; placeholder?: string; textarea?: boolean; inputMode?: "numeric" | "decimal" | "email" | "text"; min?: number; step?: string;
}) {
  const id = `fld-${props.name}`;
  const err = props.error?.field === props.name ? props.error.message : "";
  const common = {
    id, value: props.value, "aria-invalid": !!err, "aria-describedby": err ? `${id}-err` : props.hint ? `${id}-hint` : undefined,
    required: props.required, placeholder: props.placeholder,
  };
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      {props.textarea
        ? <textarea {...common} rows={4} onChange={(e) => props.onChange(e.target.value)} />
        : <input {...common} type={props.type ?? "text"} autoComplete={props.autoComplete} inputMode={props.inputMode} min={props.min} step={props.step} onChange={(e) => props.onChange(e.target.value)} />}
      {props.hint && !err && <span className="hint" id={`${id}-hint`}>{props.hint}</span>}
      {err && <span className="error" id={`${id}-err`}>{err}</span>}
    </div>
  );
}

export function initials(name: string): string {
  return name.split(/\s+/).map((p) => p[0] ?? "").join("").slice(0, 2).toUpperCase();
}

/** A <select> with label and field error, matching Field. */
export function Select(props: {
  label: string; name: string; value: string; onChange: (v: string) => void; error?: { message: string; field?: string } | null;
  options: { value: string; label: string; disabled?: boolean }[]; hint?: string; placeholder?: string;
}) {
  const id = `fld-${props.name}`;
  const err = props.error?.field === props.name ? props.error.message : "";
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <select id={id} value={props.value} aria-invalid={!!err} aria-describedby={err ? `${id}-err` : props.hint ? `${id}-hint` : undefined} onChange={(e) => props.onChange(e.target.value)}>
        {props.placeholder !== undefined && <option value="">{props.placeholder}</option>}
        {props.options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      {props.hint && !err && <span className="hint" id={`${id}-hint`}>{props.hint}</span>}
      {err && <span className="error" id={`${id}-err`}>{err}</span>}
    </div>
  );
}

/** Error summary for a form: the field error if it has no matching field, otherwise nothing. */
export function FormError({ error, fields }: { error: { message: string; field?: string } | null; fields: string[] }) {
  if (!error || (error.field && fields.includes(error.field))) return null;
  return <div className="alert err" role="alert"><Icon name="alert" /><div>{error.message}</div></div>;
}
