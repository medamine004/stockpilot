// One dialog for every stock movement a person records by hand: sale, receipt, transfer, correction.
import { useState } from "react";
import type { FormEvent } from "react";
import { RuleError } from "../../domain/inventory.ts";
import type { Action } from "../../domain/permissions.ts";
import { qty } from "../format.ts";
import { useSession } from "../session.tsx";
import { Field, FormError, Modal, Select, useAction } from "../ui.tsx";

export type RecordKind = "issue" | "receive" | "transfer" | "adjust";
const KINDS: { kind: RecordKind; label: string; needs: Action; verb: string }[] = [
  { kind: "issue", label: "Sale", needs: "stock.issue", verb: "Record sale" },
  { kind: "receive", label: "Receipt", needs: "stock.receive", verb: "Record receipt" },
  { kind: "transfer", label: "Transfer", needs: "stock.transfer", verb: "Move stock" },
  { kind: "adjust", label: "Correction", needs: "stock.adjust", verb: "Save correction" },
];
const LOCATION_KEY = "stockpilot-location";

export function useAllowedKinds() {
  const { can } = useSession();
  return KINDS.filter((k) => can(k.needs));
}

export function RecordDialog({ open, onClose, productId, kind: initial = "issue" }: {
  open: boolean; onClose: () => void; productId?: string; kind?: RecordKind;
}) {
  return (
    <Modal title="Record stock" open={open} onClose={onClose}>
      {open && <RecordForm productId={productId} initial={initial} onDone={onClose} />}
    </Modal>
  );
}

function RecordForm({ productId, initial, onDone }: { productId: string | undefined; initial: RecordKind; onDone: () => void }) {
  const { replica, view, online } = useSession();
  const kinds = useAllowedKinds();
  const places = view.warehouses.filter((w) => w.active);
  const [kind, setKind] = useState<RecordKind>(kinds.some((k) => k.kind === initial) ? initial : kinds[0]?.kind ?? "issue");
  const [product, setProduct] = useState(productId ?? "");
  const remembered = localStorage.getItem(LOCATION_KEY) ?? "";
  const [place, setPlace] = useState(places.some((w) => w.id === remembered) ? remembered : places[0]?.id ?? "");
  const [to, setTo] = useState(places.find((w) => w.id !== place)?.id ?? "");
  const [amount, setAmount] = useState("1");
  const [direction, setDirection] = useState<"-" | "+">("-");
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const p = view.products.find((x) => x.id === product);
  const here = p ? view.stock(p.id, place) : 0;
  const meta = KINDS.find((k) => k.kind === kind)!;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    const ok = await run(() => {
      if (!product) throw new RuleError("product_required", "Choose a product.", "productId");
      if (kind === "transfer") return replica.transfer({ productId: product, fromWarehouseId: place, toWarehouseId: to, qty: n, note });
      return replica.record({ productId: product, warehouseId: place, type: kind, qty: kind === "adjust" && direction === "-" ? -n : n, note });
    }, `${meta.label} saved${online ? "" : " on this device. It will sync when you are back online"}.`);
    if (ok) {
      localStorage.setItem(LOCATION_KEY, place);
      onDone();
    }
  };

  if (kinds.length === 0) return <p>Your role cannot record stock movements.</p>;
  return (
    <form onSubmit={submit} noValidate className="grid">
      <div className="segmented" role="radiogroup" aria-label="Movement type">
        {kinds.map((k) => (
          <button type="button" key={k.kind} role="radio" aria-checked={kind === k.kind} onClick={() => setKind(k.kind)}>{k.label}</button>
        ))}
      </div>
      <FormError error={error} fields={["productId", "warehouseId", "toWarehouseId", "qty", "note"]} />
      <Select label="Product" name="productId" value={product} onChange={setProduct} error={error} placeholder="Choose a product"
        options={view.products.filter((x) => x.active).map((x) => ({ value: x.id, label: `${x.name} · ${x.sku}` }))} />
      <div className="two">
        <Select label={kind === "transfer" ? "From" : "Location"} name="warehouseId" value={place} onChange={setPlace} error={error}
          options={places.map((w) => ({ value: w.id, label: w.name }))} />
        {kind === "transfer" && (
          <Select label="To" name="toWarehouseId" value={to} onChange={setTo} error={error}
            options={places.map((w) => ({ value: w.id, label: w.name, disabled: w.id === place }))} />
        )}
      </div>
      {p && <p className="muted small" aria-live="polite">In stock at this location: <strong className="num">{qty(here)}</strong> {p.unit}</p>}
      <div className="two">
        {kind === "adjust" && (
          <div className="segmented" role="radiogroup" aria-label="Correction direction">
            <button type="button" role="radio" aria-checked={direction === "-"} onClick={() => setDirection("-")}>Remove</button>
            <button type="button" role="radio" aria-checked={direction === "+"} onClick={() => setDirection("+")}>Add</button>
          </div>
        )}
        <Field label="Quantity" name="qty" type="number" inputMode="numeric" min={1} value={amount} onChange={setAmount} error={error} />
      </div>
      <Field label={kind === "adjust" ? "Reason (required)" : "Note (optional)"} name="note" value={note} onChange={setNote} error={error}
        placeholder={kind === "adjust" ? "e.g. Stock count: 2 damaged" : ""} />
      <div className="row-actions">
        <button className="btn primary" disabled={busy}>{meta.verb}</button>
        <button type="button" className="btn ghost" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}
