import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { formatValue } from '../lib/data';
import { currentSpecies, type WorthPoint } from '../lib/stats';

const H = 170;
const PAD = { top: 10, right: 10, bottom: 22, left: 44 };
const dateLabel = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Midnight on the 1st of every month after `t0` and before `t1`. */
function monthStarts(t0: number, t1: number): number[] {
  const out: number[] = [];
  const d = new Date(t0);
  d.setDate(1); d.setHours(0, 0, 0, 0);
  for (d.setMonth(d.getMonth() + 1); d.getTime() < t1; d.setMonth(d.getMonth() + 1)) out.push(d.getTime());
  return out;
}
/** "Oct", or "Jan '27" when the year changes. */
const monthLabel = (t: number) => {
  const d = new Date(t);
  const m = d.toLocaleDateString('en-US', { month: 'short' });
  return d.getMonth() === 0 ? `${m} '${String(d.getFullYear()).slice(2)}` : m;
};

/**
 * Step chart of shiny value over time (solid, filled) against what the same shinies would
 * cost at 27,000 encounters each (dashed). Hover (or drag on touch) to read any step.
 */
export function WorthChart({ points, now = Date.now() }: { points: WorthPoint[]; now?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(320);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const t0 = points[0].time;
    const t1 = Math.max(now, points[points.length - 1].time + 1);
    const last = points[points.length - 1];
    const hi = Math.max(last.total, last.theory) * 1.06 || 1;
    const x = (t: number) => PAD.left + ((t - t0) / (t1 - t0)) * (w - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + (1 - v / hi) * (H - PAD.top - PAD.bottom);
    const step = (key: 'total' | 'theory') => {
      let d = `M${x(t0)},${y(points[0][key])}`;
      for (const p of points.slice(1)) d += ` H${x(p.time)} V${y(p[key])}`;
      return `${d} H${x(t1)}`;
    };
    const d = step('total');
    const area = `${d} V${H - PAD.bottom} H${x(t0)} Z`;
    const top = Math.max(last.total, last.theory);
    const ticks = [0, top / 2, top].map((v) => Math.round(v));
    const months = monthStarts(t0, t1).filter((t) => x(t) < w - PAD.right - 44);
    return { x, y, d, area, theory: step('theory'), t0, t1, ticks, months, last };
  }, [points, now, w]);

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    // The step in effect at this x: the last point at or before it.
    let i = 0;
    for (let k = 0; k < points.length; k++) if (geo.x(points[k].time) <= px) i = k;
    setActive(i);
  }

  const a = active !== null ? points[active] : null;
  const summary = `Shiny value went from 0 on ${dateLabel(geo.t0)} to ${formatValue(geo.last.total)} today, over ${points.length - 1} shinies. In Leppas (27,000 encounters each) they would be worth ${formatValue(geo.last.theory)}.`;

  return (
    <div className="worth-chart" ref={box}>
      <div className="worth-chart-legend small" aria-hidden="true">
        <span><i className="worth-key worth-key--value" />Shiny value</span>
        <span><i className="worth-key worth-key--theory" />Leppa equivalent</span>
      </div>
      <div className="worth-chart-read small" aria-live="polite">
        {a?.catch ? (
          <>
            <span><strong>{currentSpecies(a.catch)}</strong> <span className="worth-chart-add">+{formatValue(a.added)}</span> <span className="muted">· {dateLabel(a.time)}</span></span>
            <span className="worth-read-val"><i className="worth-dot worth-dot--value" />Value <b className="mono">{formatValue(a.total)}</b></span>
            <span className="worth-read-val worth-read-val--theory"><i className="worth-dot worth-dot--theory" />Leppa equivalent <b className="mono">{formatValue(a.theory)}</b></span>
          </>
        ) : null}
      </div>
      <svg width={w} height={H} role="img" aria-label={summary}
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setActive(null)}>
        {geo.ticks.map((v) => (
          <g key={v}>
            <line className="worth-chart-grid" x1={PAD.left} x2={w - PAD.right} y1={geo.y(v)} y2={geo.y(v)} />
            <text className="worth-chart-tick" x={PAD.left - 6} y={geo.y(v)} dy="0.32em" textAnchor="end">{v === 0 ? '0' : formatValue(v)}</text>
          </g>
        ))}
        <line className="worth-chart-axis" x1={PAD.left} x2={w - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} />
        {geo.months.map((t) => (
          <g key={t}>
            <line className="worth-chart-axis" x1={geo.x(t)} x2={geo.x(t)} y1={H - PAD.bottom} y2={H - PAD.bottom + 4} />
            <text className="worth-chart-tick" x={geo.x(t)} y={H - 6} textAnchor="middle">{monthLabel(t)}</text>
          </g>
        ))}
        <text className="worth-chart-tick" x={w - PAD.right} y={H - 6} textAnchor="end">Today</text>
        <path className="worth-chart-area" d={geo.area} />
        <path className="worth-chart-theory" d={geo.theory} />
        <path className="worth-chart-line" d={geo.d} />
        {points.slice(1).map((p) => <circle key={p.catch!.id} className="worth-chart-dot" cx={geo.x(p.time)} cy={geo.y(p.total)} r={2.5} />)}
        {a && (
          <g pointerEvents="none">
            <line className="worth-chart-guide" x1={geo.x(a.time)} x2={geo.x(a.time)} y1={PAD.top} y2={H - PAD.bottom} />
            <circle className="worth-chart-hot" cx={geo.x(a.time)} cy={geo.y(a.total)} r={4.5} />
            <circle className="worth-chart-theory-hot" cx={geo.x(a.time)} cy={geo.y(a.theory)} r={3.5} />
          </g>
        )}
      </svg>
    </div>
  );
}
