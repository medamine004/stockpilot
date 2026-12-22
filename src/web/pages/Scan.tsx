// Barcode lookup. Uses the browser's BarcodeDetector with the camera where it exists (e.g. Chrome on Android);
// everywhere else, a USB/Bluetooth scanner (which types the code and presses Enter) or the keyboard.
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { qty } from "../format.ts";
import { useSession } from "../session.tsx";
import { Icon, Modal, Select, useAction } from "../ui.tsx";
import { ProductForm, StockBadge } from "./Products.tsx";
import { RecordDialog, useAllowedKinds } from "./Record.tsx";
import type { RecordKind } from "./Record.tsx";
import { stockStatus } from "../../domain/inventory.ts";

interface Detector { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
type DetectorCtor = new (opts?: { formats?: string[] }) => Detector;
const detectorClass = () => (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;

function Camera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"idle" | "starting" | "running" | "error">("idle");
  const [message, setMessage] = useState("");
  const stream = useRef<MediaStream | null>(null);
  const supported = !!detectorClass() && !!navigator.mediaDevices?.getUserMedia;

  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setState("idle");
  };
  useEffect(() => () => stream.current?.getTracks().forEach((t) => t.stop()), []);

  const start = async () => {
    const Ctor = detectorClass();
    if (!Ctor) return;
    setState("starting");
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      stream.current = s;
      const v = video.current!;
      v.srcObject = s;
      await v.play();
      setState("running");
      const detector = new Ctor({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code"] });
      const tick = async () => {
        if (!stream.current) return;
        try {
          const found = await detector.detect(v);
          if (found[0]?.rawValue) { stop(); onCode(found[0].rawValue); return; }
        } catch { /* frame not ready */ }
        setTimeout(tick, 250);
      };
      void tick();
    } catch (e) {
      setState("error");
      setMessage(e instanceof Error && e.name === "NotAllowedError" ? "Camera permission was refused." : "The camera could not be started.");
    }
  };

  if (!supported) {
    return <p className="muted small"><Icon name="camera" /> Camera scanning needs a browser with the Barcode Detection API (for example Chrome on Android). Here, use a barcode scanner or type the code.</p>;
  }
  return (
    <div className="camera">
      <video ref={video} muted playsInline hidden={state !== "running"} aria-label="Camera preview" />
      {state === "running"
        ? <button className="btn" onClick={stop}>Stop camera</button>
        : <button className="btn" onClick={start} disabled={state === "starting"}><Icon name="camera" />{state === "starting" ? "Starting…" : "Scan with camera"}</button>}
      {state === "error" && <p className="error" role="alert">{message}</p>}
    </div>
  );
}

export function Scan() {
  const { view, replica, can } = useSession();
  const kinds = useAllowedKinds();
  const [code, setCode] = useState("");
  const [result, setResult] = useState<{ code: string; id: string | null } | null>(null);
  const [place, setPlace] = useState(() => localStorage.getItem("stockpilot-location") ?? view.warehouses.find((w) => w.kind === "shop")?.id ?? "");
  const [record, setRecord] = useState<RecordKind | null>(null);
  const [creating, setCreating] = useState(false);
  const { run, busy } = useAction();

  const lookup = (raw: string) => {
    const c = raw.trim().toUpperCase().replace(/\s/g, "");
    if (!c) return;
    const p = view.products.find((x) => x.barcode === c || x.sku === c);
    setResult({ code: c, id: p?.id ?? null });
    setCode("");
  };
  const submit = (e: FormEvent) => { e.preventDefault(); lookup(code); };
  const p = result?.id ? view.products.find((x) => x.id === result.id) : undefined;
  const here = p ? view.stock(p.id, place) : 0;
  const examples = view.products.filter((x) => x.active && x.barcode).slice(0, 3);

  const sellOne = () => run(() => replica.record({ productId: p!.id, warehouseId: place, type: "issue", qty: 1 }), `Sold 1 × ${p!.name}.`);

  return (
    <div className="page narrow">
      <div className="page-head"><div><h1>Scan</h1><p className="muted">Find a product by barcode or SKU, then record a sale or receipt in one tap.</p></div></div>
      <section className="card grid">
        <form onSubmit={submit} className="scan-form">
          <div className="field grow">
            <label htmlFor="scan-code">Barcode or SKU</label>
            <input id="scan-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" inputMode="text" placeholder="Scan or type, then Enter" />
          </div>
          <button className="btn primary">Find</button>
        </form>
        <Camera onCode={lookup} />
        {examples.length > 0 && (
          <p className="muted small">No scanner at hand? Try a demo code:{" "}
            {examples.map((x) => <button key={x.id} type="button" className="linkish mono" onClick={() => lookup(x.barcode)}>{x.barcode}</button>)}
          </p>
        )}
      </section>

      {result && !p && (
        <section className="card" role="status">
          <h2>No product with code <span className="mono">{result.code}</span></h2>
          <p className="muted">Check the code, or add the product if it is new.</p>
          {can("product.write") && <button className="btn" onClick={() => setCreating(true)}><Icon name="plus" />New product with this barcode</button>}
        </section>
      )}

      {p && (
        <section className="card grid" aria-live="polite" aria-labelledby="scan-found">
          <div className="page-head">
            <div><h2 id="scan-found">{p.name}</h2><p className="muted mono">{p.sku} · {p.barcode || "no barcode"}</p></div>
            <StockBadge status={p.active ? stockStatus(p.stock, p.reorderLevel) : "archived"} />
          </div>
          <div className="two">
            <Select label="Location" name="scan-place" value={place} onChange={(v) => { setPlace(v); localStorage.setItem("stockpilot-location", v); }} options={view.warehouses.filter((w) => w.active).map((w) => ({ value: w.id, label: w.name }))} />
            <div className="field"><span className="label">In stock here</span><strong className="big num">{qty(here)} <small>{p.unit}</small></strong></div>
          </div>
          <div className="row-actions wrap">
            {can("stock.issue") && p.active && <button className="btn primary lg" onClick={sellOne} disabled={busy || here < 1}>Sell 1</button>}
            {p.active && kinds.map((k) => <button key={k.kind} className="btn" onClick={() => setRecord(k.kind)}>{k.label}…</button>)}
            <a className="btn ghost" href={`#/app/products/${encodeURIComponent(p.id)}`}>Open product</a>
          </div>
        </section>
      )}

      <RecordDialog open={record !== null} onClose={() => setRecord(null)} productId={p?.id} kind={record ?? "issue"} />
      <Modal title="New product" open={creating} onClose={() => setCreating(false)}>
        {creating && <ProductForm presetBarcode={result?.code} onDone={(id) => { setCreating(false); if (id) setResult({ code: result?.code ?? "", id }); }} />}
      </Modal>
    </div>
  );
}
