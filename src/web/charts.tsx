// Small SVG charts, no library. Rules followed: one axis, thin columns (<= 24px) with a 4px rounded
// data end and square baseline, 2px surface gap between stacked segments, recessive hairline grid,
// legend for 2+ series, hover/focus tooltip on every column, and a table view for every chart.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./ui.tsx";

export interface Series { name: string; color: string }
export interface Column { label: string; full: string; values: number[] }

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 3, 4, 5, 6, 8, 10].find((m) => m * p >= v) ?? 10) * p;
}

/** A column path with a 4px rounded top and a square bottom. */
function colPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function ChartFrame(props: { title: string; table: ReactNode; legend?: Series[]; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <figcaption><h2>{props.title}</h2></figcaption>
        <button className="btn ghost sm" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          <Icon name={asTable ? "chart" : "table"} />{asTable ? "Chart" : "Table"}
        </button>
      </div>
      {props.legend && props.legend.length > 1 && !asTable && (
        <ul className="legend">{props.legend.map((s) => <li key={s.name}><i style={{ background: s.color }} />{s.name}</li>)}</ul>
      )}
      {asTable ? props.table : props.children}
    </figure>
  );
}

/** Tracks an element's width so charts draw at real pixel size (text stays 11px instead of scaling). */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => { if (e) setW(Math.max(260, Math.round(e.contentRect.width))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function StackedColumns({ title, series, data, format = String }: {
  title: string; series: Series[]; data: Column[]; format?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const tipId = useId();
  const [wrap, W] = useWidth<HTMLDivElement>(640);
  const H = 220, padL = 40, padB = 26, padT = 18;
  const totals = data.map((d) => d.values.reduce((a, b) => a + b, 0));
  const max = niceMax(Math.max(...totals, 0));
  const plotW = W - padL, plotH = H - padB - padT;
  const band = plotW / Math.max(1, data.length);
  const colW = Math.min(24, band * 0.6);
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = Number.isInteger(max / 2) ? [0, max / 2, max] : [0, max]; // no fractional ticks on count axes
  const labelEvery = Math.ceil(data.length / Math.max(3, Math.floor(plotW / 56)));
  const peak = totals.indexOf(Math.max(...totals));

  const table = (
    <div className="table-wrap" tabIndex={0}>
      <table className="data">
        <thead><tr><th scope="col">Day</th>{series.map((s) => <th key={s.name} scope="col" className="right">{s.name}</th>)}{series.length > 1 && <th scope="col" className="right">Total</th>}</tr></thead>
        <tbody>{data.map((d, i) => (
          <tr key={d.full}><th scope="row" style={{ textTransform: "none", letterSpacing: 0, fontSize: "0.88rem", background: "none" }}>{d.full}</th>
            {d.values.map((v, j) => <td key={j} className="right num">{format(v)}</td>)}
            {series.length > 1 && <td className="right num"><strong>{format(totals[i]!)}</strong></td>}</tr>
        ))}</tbody>
      </table>
    </div>
  );

  return (
    <ChartFrame title={title} table={table} legend={series}>
      <div className="chart-wrap" ref={wrap}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`${title}. Use the Table button for the values.`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className={t === 0 ? "baseline" : "gridline"} x1={padL} x2={W} y1={y(t)} y2={y(t)} />
              <text className="tick" x={padL - 8} y={y(t) + 4} textAnchor="end">{format(t)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = padL + band * i + band / 2;
            let acc = 0;
            const segs = d.values.map((v, j) => {
              if (v <= 0) return null;
              const top = y(acc + v);
              const bottom = y(acc);
              acc += v;
              const isTop = d.values.slice(j + 1).every((x) => x <= 0);
              const h = Math.max(0, bottom - top - (j > 0 ? 2 : 0)); // 2px surface gap between segments
              return isTop
                ? <path key={j} className="mark" d={colPath(cx - colW / 2, top, colW, h)} fill={series[j]!.color} />
                : <rect key={j} className="mark" x={cx - colW / 2} y={top} width={colW} height={h} fill={series[j]!.color} />;
            });
            return (
              <g key={d.full} className={hover === i ? "hover" : undefined}>
                {segs}
                {i % labelEvery === 0 && <text className="tick" x={cx} y={H - 8} textAnchor="middle">{d.label}</text>}
                {i === peak && totals[i]! > 0 && <text className="val" x={cx} y={y(totals[i]!) - 6} textAnchor="middle">{format(totals[i]!)}</text>}
                <rect
                  className="hit" x={cx - band / 2} y={padT} width={band} height={plotH} tabIndex={0} role="img"
                  aria-label={`${d.full}: ${series.map((s, j) => `${s.name} ${format(d.values[j] ?? 0)}`).join(", ")}`}
                  aria-describedby={hover === i ? tipId : undefined}
                  onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                />
              </g>
            );
          })}
        </svg>
        {hover !== null && data[hover] && (
          <div className="tip" id={tipId} role="tooltip" style={{ left: `clamp(0px, calc(${((padL + band * hover + band / 2) / W) * 100}% - 70px), calc(100% - 160px))`, top: 0 }}>
            <b>{data[hover].full}</b>
            {series.map((s, j) => <div key={s.name}><i style={{ background: s.color }} /><strong>{format(data[hover]!.values[j] ?? 0)}</strong><span>{s.name}</span></div>)}
          </div>
        )}
      </div>
    </ChartFrame>
  );
}

/** Horizontal bars for ranking or shares; value at the bar tip. */
export function HBars({ title, rows, max, format = String, valueLabel = "Value" }: {
  title: string; rows: { label: string; value: number; sub?: string }[]; max?: number; format?: (v: number) => string; valueLabel?: string;
}) {
  const top = max ?? niceMax(Math.max(...rows.map((r) => r.value), 0));
  const table = (
    <div className="table-wrap" tabIndex={0}>
      <table className="data">
        <thead><tr><th scope="col">Name</th><th scope="col" className="right">{valueLabel}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.label}><td>{r.label}{r.sub && <small>{r.sub}</small>}</td><td className="right num">{format(r.value)}</td></tr>)}</tbody>
      </table>
    </div>
  );
  return (
    <ChartFrame title={title} table={table}>
      <div role="list">
        {rows.map((r) => (
          <div key={r.label} className="hbar" role="listitem" title={r.sub}>
            <span>{r.label}{r.sub && <small className="muted" style={{ display: "block", fontSize: "0.76rem" }}>{r.sub}</small>}</span>
            <span className="track" aria-hidden="true"><span className="fill" style={{ width: `${top ? Math.max(0, Math.min(100, (r.value / top) * 100)) : 0}%` }} /></span>
            <span className="v">{format(r.value)}</span>
          </div>
        ))}
      </div>
    </ChartFrame>
  );
}
