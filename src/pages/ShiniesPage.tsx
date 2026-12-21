import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { spriteUrls } from '../components/Sprite';
import { gameTime, type Period } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies, formatCount } from '../lib/stats';
import { useStore } from '../lib/store';
import type { Season } from '../lib/types';

/**
 * Shinies: your kept shinies living in a small habitat that follows the in-game season and
 * time of day. Walkers roam the meadow, flyers drift in the sky, water types swim in the pond,
 * ghosts float. One animation loop moves them by writing transforms directly (no re-renders).
 * Loaded only when you open this tab.
 */

type Kind = 'ground' | 'cave' | 'sky' | 'water' | 'ghost';

interface Resident {
  key: string;
  id: number;
  name: string;
  kind: Kind;
  encounters: number;
  caughtAt: string;
  location: string;
}

interface Walker {
  x: number; y: number; tx: number; ty: number;
  speed: number; pauseUntil: number; facing: 1 | -1; phase: number; moving: boolean;
}

// Zones as fractions of the scene. The pond is an ellipse in the meadow.
const POND = { cx: 0.76, cy: 0.79, rx: 0.15, ry: 0.085 };
const inPond = (x: number, y: number, pad = 1) => ((x - POND.cx) / (POND.rx * pad)) ** 2 + ((y - POND.cy) / (POND.ry * pad)) ** 2 <= 1;

/** mulberry32: small, well-mixed seeded random numbers (so similar ids don't land in the same spot). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** FNV-1a. */
const hash = (str: string) => { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
/** True if walking straight from a to b would cross the pond. */
const crossesPond = (ax: number, ay: number, bx: number, by: number) => {
  for (let i = 0; i <= 8; i++) { const f = i / 8; if (inPond(ax + (bx - ax) * f, ay + (by - ay) * f, 1.18)) return true; }
  return false;
};

function pick(kind: Kind, r: () => number): [number, number] {
  switch (kind) {
    case 'sky': return [0.07 + r() * 0.86, 0.1 + r() * 0.22];
    case 'ghost': return [0.06 + r() * 0.88, 0.34 + r() * 0.42];
    case 'water': {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.62;
      return [POND.cx + Math.cos(a) * POND.rx * d, POND.cy + Math.sin(a) * POND.ry * d + 0.01];
    }
    case 'cave': return [0.05 + r() * 0.3, 0.62 + r() * 0.28];
    default: {
      for (let i = 0; i < 20; i++) {
        const x = 0.22 + r() * 0.73, y = 0.6 + r() * 0.33;
        if (!inPond(x, y, 1.25)) return [x, y];
      }
      return [0.3, 0.8];
    }
  }
}

/** Ghosts float, flyers fly, water types swim, rock / ground / steel types hang around the cave, the rest roam the meadow. */
const kindOf = (types: string[]): Kind =>
  types.includes('Ghost') ? 'ghost' : types.includes('Flying') ? 'sky' : types.includes('Water') ? 'water'
    : types.some((t) => t === 'Rock' || t === 'Ground' || t === 'Steel') ? 'cave' : 'ground';

const SPEED: Record<Kind, [number, number]> = { ground: [0.022, 0.036], cave: [0.016, 0.026], sky: [0.03, 0.045], water: [0.012, 0.02], ghost: [0.01, 0.017] };

export function ShiniesPage() {
  const d = useDerived()!;
  const { rows } = useStore();
  const [now, setNow] = useState(() => gameTime(new Date()));
  useEffect(() => {
    const t = setInterval(() => setNow(gameTime(new Date())), 60_000);
    return () => clearInterval(t);
  }, []);

  const residents = useMemo<Resident[]>(() => rows.caught
    .filter((c) => c.status === 'kept')
    .flatMap((c) => {
      const name = currentSpecies(c);
      const sp = d.game.byName.get(name);
      if (!sp) return [];
      return [{ key: c.id, id: sp.id, name, kind: kindOf(sp.types), encounters: Number(c.encounters) || 0, caughtAt: String(c.caught_at ?? '').slice(0, 10), location: String(c.location ?? '') }];
    }), [rows.caught, d.game]);

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="row row--between" style={{ alignItems: 'flex-end' }}>
        <div className="stack" style={{ gap: 2 }}>
          <h1 className="h2">Shinies</h1>
          <span className="small muted">{residents.length} living here · {now.season}, {now.period.toLowerCase()} in game · hover one to say hi, click to open it</span>
        </div>
      </div>
      {residents.length === 0
        ? <div className="panel"><p className="muted" style={{ margin: 0 }}>Nobody lives here yet. Your first shiny moves in when you log it.</p></div>
        : <Habitat residents={residents} season={now.season} period={now.period} />}
    </div>
  );
}

function Habitat({ residents, season, period }: { residents: Resident[]; season: Season; period: Period }) {
  const scene = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const walkers = useRef(new Map<string, Walker>());
  const size = useRef({ w: 1000, h: 600 });
  const [hover, setHover] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  hoverRef.current = hover;
  const [sparkle, setSparkle] = useState<string | null>(null);
  const reduced = useMemo(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, []);
  const mobile = useMemo(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 720px)').matches, []);

  // Place everyone (stable per catch) the first time they appear, spread across their zone:
  // each kind gets evenly spaced columns with a little jitter.
  const columns = new Map<string, number>();
  const counts = new Map<Kind, number>();
  for (const r of residents) { columns.set(r.key, counts.get(r.kind) ?? 0); counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1); }
  for (const r of residents) {
    if (walkers.current.has(r.key)) continue;
    const rand = rng(hash(r.key));
    let [x, y] = pick(r.kind, rand);
    if (r.kind === 'ground' || r.kind === 'cave' || r.kind === 'sky' || r.kind === 'ghost') {
      const n = counts.get(r.kind)!, i = columns.get(r.key)!;
      const [lo, span] = r.kind === 'ground' ? [0.24, 0.7] : r.kind === 'cave' ? [0.05, 0.3] : [0.08, 0.84];
      x = lo + span * ((i + 0.2 + rand() * 0.6) / n);
      for (let k = 0; r.kind === 'ground' && inPond(x, y, 1.25) && k < 12; k++) y = 0.6 + rand() * 0.33;
      if (r.kind === 'ground' && inPond(x, y, 1.25)) y = 0.62;
    }
    const [lo, hi] = SPEED[r.kind];
    walkers.current.set(r.key, { x, y, tx: x, ty: y, speed: (lo + rand() * (hi - lo)) * (mobile ? 0.8 : 1), pauseUntil: rand() * 3, facing: rand() < 0.5 ? 1 : -1, phase: rand() * 10, moving: false });
  }

  useEffect(() => {
    const el = scene.current;
    if (!el) return;
    const measure = () => { size.current = { w: el.clientWidth, h: el.clientHeight }; };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);

    const kinds = new Map(residents.map((r) => [r.key, r.kind]));
    const rand = rng(Date.now());
    let raf = 0;
    let last = performance.now();
    const draw = (t: number) => {
      const { w, h } = size.current;
      for (const [key, wk] of walkers.current) {
        const node = nodes.current.get(key);
        const kind = kinds.get(key);
        if (!node || !kind) continue;
        let bob = 0;
        if (kind === 'ground' || kind === 'cave') bob = wk.moving ? Math.abs(Math.sin(t * 9 + wk.phase)) * 4 : Math.sin(t * 2 + wk.phase) * 0.8;
        else if (kind === 'sky') bob = Math.sin(t * 1.6 + wk.phase) * 7;
        else if (kind === 'ghost') bob = Math.sin(t * 1.1 + wk.phase) * 9;
        else bob = Math.sin(t * 2.2 + wk.phase) * 1.5;
        const depth = kind === 'ground' || kind === 'cave' || kind === 'water' ? 0.78 + (wk.y - 0.55) * 1.0 : kind === 'sky' ? 0.8 : 0.9;
        const scale = depth * (mobile ? 0.66 : 1);
        node.style.transform = `translate(${wk.x * w}px, ${wk.y * h - bob}px) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
        node.style.zIndex = String(kind === 'sky' ? 2000 + Math.round(wk.y * 1000) : Math.round(wk.y * 1000));
        node.dataset.facing = wk.facing === 1 ? 'right' : 'left';
        if (kind === 'ghost') node.style.opacity = (0.72 + Math.sin(t * 0.9 + wk.phase) * 0.14).toFixed(2);
      }
    };
    const step = (ms: number) => {
      const t = ms / 1000;
      const dt = Math.min(0.05, (ms - last) / 1000);
      last = ms;
      const { w } = size.current;
      for (const [key, wk] of walkers.current) {
        const kind = kinds.get(key);
        if (!kind) continue;
        if (hoverRef.current === key) { wk.moving = false; continue; }
        if (t < wk.pauseUntil) { wk.moving = false; continue; }
        const dx = (wk.tx - wk.x) * w, dy = (wk.ty - wk.y) * size.current.h;
        const dist = Math.hypot(dx, dy);
        const move = wk.speed * w * dt;
        if (dist <= move || dist < 0.5) {
          wk.x = wk.tx; wk.y = wk.ty; wk.moving = false;
          wk.pauseUntil = t + 1.2 + rand() * (kind === 'ground' || kind === 'cave' ? 4.5 : 2.5);
          // Short hops, not cross-map sprints: stay near where you are. Walkers go around the pond.
          let tx = wk.x, ty = wk.y;
          for (let k = 0; k < 10; k++) {
            const [nx, ny] = pick(kind, rand);
            const cx = wk.x + (nx - wk.x) * 0.4, cy = wk.y + (ny - wk.y) * 0.4;
            if ((kind === 'ground' || kind === 'cave') && crossesPond(wk.x, wk.y, cx, cy)) continue;
            if (kind === 'water' && !inPond(cx, cy, 0.7)) continue;
            tx = cx; ty = cy; break;
          }
          wk.tx = tx; wk.ty = ty;
        } else {
          wk.x += (dx / dist) * move / w;
          wk.y += (dy / dist) * move / size.current.h;
          wk.moving = true;
          if (Math.abs(dx) > 2) wk.facing = dx > 0 ? 1 : -1;
        }
      }
      draw(t);
      raf = requestAnimationFrame(step);
    };
    if (reduced) draw(0);
    else raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); };
  }, [residents, reduced, mobile]);

  // Now and then someone sparkles, like in the game.
  useEffect(() => {
    if (reduced || residents.length === 0) return;
    let t: ReturnType<typeof setTimeout>;
    const go = () => {
      setSparkle(residents[Math.floor(Math.random() * residents.length)].key);
      t = setTimeout(go, 2500 + Math.random() * 3000);
    };
    t = setTimeout(go, 1200);
    return () => clearTimeout(t);
  }, [residents, reduced]);

  const open = (r: Resident) => { window.location.hash = href.species(r.id); };

  return (
    <div ref={scene} className={`habitat habitat--${season.toLowerCase()} habitat--${period.toLowerCase()}`} onPointerLeave={() => setHover(null)}>
      <Scenery season={season} period={period} reduced={reduced} />
      {residents.map((r) => (
        <div
          key={r.key}
          ref={(n) => { if (n) nodes.current.set(r.key, n); else nodes.current.delete(r.key); }}
          className={`resident resident--${r.kind}${hover === r.key ? ' is-hover' : ''}`}
          onPointerEnter={(e) => { if (e.pointerType !== 'touch') setHover(r.key); }}
          onPointerLeave={(e) => { if (e.pointerType !== 'touch') setHover((h) => (h === r.key ? null : h)); }}
          onClick={(e) => {
            // Touch: first tap says hi, second opens it.
            if ((e.nativeEvent as PointerEvent).pointerType === 'touch' && hover !== r.key) { setHover(r.key); return; }
            open(r);
          }}
          role="link"
          tabIndex={0}
          aria-label={`${r.name}, ${formatCount(r.encounters)} encounters`}
          onKeyDown={(e) => { if (e.key === 'Enter') open(r); }}
          onFocus={() => setHover(r.key)}
          onBlur={() => setHover((h) => (h === r.key ? null : h))}
        >
          {(r.kind === 'ground' || r.kind === 'cave') && <span className="resident-shadow" />}
          {r.kind === 'water' && <span className="resident-ripple" />}
          <ResidentSprite id={r.id} name={r.name} />
          {sparkle === r.key && <span key={Date.now()} className="resident-sparkle" aria-hidden="true"><i /><i /><i /></span>}
          {hover === r.key && (
            <span className="resident-plate">
              <b>{r.name}</b>
              <span>{formatCount(r.encounters)} enc.{r.caughtAt && ` · ${r.caughtAt}`}</span>
              {r.location && <span className="muted">{r.location}</span>}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ResidentSprite({ id, name }: { id: number; name: string }) {
  const urls = spriteUrls(id, true);
  const [i, setI] = useState(0);
  if (i >= urls.length) return null;
  return <img className="resident-img" src={urls[i]} alt={`Shiny ${name}`} draggable={false} onError={() => setI((n) => n + 1)} />;
}

/** Sky, sun or moon, hills, a forest treeline, a cliff with a cave, boulders, the pond and a few drifting particles. All shapes, no image files. */
function Scenery({ season, period, reduced }: { season: Season; period: Period; reduced: boolean }) {
  const particles = useMemo(() => {
    const r = rng(hash(season + period));
    return Array.from({ length: 22 }, () => ({ left: r() * 100, top: r() * 100, delay: -r() * 14, dur: 9 + r() * 9, size: 3 + r() * 4, drift: (r() - 0.5) * 60 }));
  }, [season, period]);
  const particle = period === 'Night' && season !== 'Winter' ? 'firefly' : season === 'Winter' ? 'snow' : season === 'Autumn' ? 'leaf' : season === 'Spring' ? 'petal' : period === 'Night' ? 'firefly' : null;
  // Boulders and grass tufts: [x%, y%, size].
  const rocks: [number, number, number][] = [[31, 71, 1], [47, 90, 0.8], [95, 68, 1.1], [60, 63, 0.7]];
  const tufts: [number, number][] = [[27, 82], [38, 64], [52, 76], [66, 92], [90, 88], [57, 69], [44, 84], [97, 78]];
  return (
    <div className="scenery" aria-hidden="true">
      <div className="sky" />
      {period === 'Night' && <div className="stars" />}
      <div className={period === 'Night' ? 'moon' : 'sun'} />
      <svg className="hills hills--far" viewBox="0 0 1000 300" preserveAspectRatio="none">
        <path d="M0 140 C 120 80 240 70 360 115 C 470 155 560 90 680 80 C 800 70 900 120 1000 100 L1000 300 L0 300 Z" />
      </svg>
      <svg className="forest" viewBox="0 0 1000 200" preserveAspectRatio="none">
        <path className="forest-back" d="M0 70 Q20 30 40 60 Q55 20 75 55 Q92 25 110 58 Q130 18 150 52 Q170 28 190 60 Q210 22 232 55 Q250 30 270 62 Q292 20 315 56 Q335 32 352 60 Q372 24 395 55 Q415 30 435 62 Q458 18 480 56 Q500 34 520 60 Q542 22 565 55 Q585 30 605 62 Q628 20 650 56 Q670 30 690 60 Q712 24 735 55 Q755 32 775 62 Q798 20 820 56 Q840 30 860 60 Q882 22 905 55 Q925 30 945 62 Q968 24 1000 56 L1000 200 L0 200 Z" />
        <path className="forest-front" d="M0 88 Q25 55 50 82 Q72 50 98 80 Q122 52 146 84 Q170 56 196 82 Q220 50 246 84 Q270 58 296 82 Q322 52 348 84 Q372 56 398 80 Q424 50 450 84 Q474 58 500 82 Q526 52 552 84 Q576 56 602 80 Q628 50 654 84 Q678 58 704 82 Q730 52 756 84 Q780 56 806 80 Q832 50 858 84 Q882 58 908 82 Q934 52 960 84 Q980 62 1000 80 L1000 200 L0 200 Z" />
      </svg>
      <svg className="hills hills--near" viewBox="0 0 1000 300" preserveAspectRatio="none">
        <path d="M0 95 C 150 60 300 85 450 70 C 600 55 760 80 1000 62 L1000 300 L0 300 Z" />
      </svg>
      <svg className="cliff" viewBox="0 0 300 260" preserveAspectRatio="xMinYMax meet">
        <path className="cliff-rock" d="M0 260 L0 40 Q20 10 60 22 Q90 0 130 30 Q170 20 196 60 Q230 70 240 120 Q270 150 262 200 Q290 230 300 260 Z" />
        <path className="cliff-shade" d="M0 260 L0 120 Q40 110 80 140 Q130 120 170 160 Q220 170 262 200 Q290 230 300 260 Z" />
        <path className="cave-mouth" d="M70 260 L70 200 Q72 150 120 146 Q168 150 172 200 L172 260 Z" />
        <path className="cave-rim" d="M64 260 L64 198 Q66 140 120 138 Q176 140 178 198 L178 260" fill="none" />
        {season === 'Winter' && <path className="cliff-snow" d="M0 46 Q20 16 60 28 Q90 6 130 36 Q170 26 196 64 Q178 62 160 52 Q130 46 110 52 Q80 40 50 50 Q20 54 0 62 Z" />}
        {season !== 'Winter' && <path className="cliff-moss" d="M0 52 Q30 34 62 40 Q96 24 128 44 Q160 38 186 66 Q160 60 130 58 Q98 50 66 58 Q30 54 0 66 Z" />}
      </svg>
      {rocks.map(([x, y, k], i) => (
        <svg key={`r${i}`} className="boulder" viewBox="0 0 60 36" style={{ left: `${x}%`, top: `${y}%`, '--s': k } as CSSProperties}>
          <path d="M4 34 Q2 16 18 10 Q30 2 44 10 Q58 16 56 34 Z" className="boulder-rock" />
          <path d="M14 14 Q24 8 34 12" className="boulder-hi" fill="none" />
        </svg>
      ))}
      {season !== 'Winter' && tufts.map(([x, y], i) => (
        <svg key={`t${i}`} className="tuft" viewBox="0 0 30 20" style={{ left: `${x}%`, top: `${y}%` }}>
          <path d="M2 20 Q6 8 9 20 Q12 4 15 20 Q18 6 21 20 Q24 10 28 20 Z" />
          {(season === 'Spring' || season === 'Summer') && i % 2 === 0 && <circle cx="15" cy="5" r="2.6" className="flower" />}
        </svg>
      ))}
      <div className="pond" style={{ left: `${(POND.cx - POND.rx) * 100}%`, top: `${(POND.cy - POND.ry) * 100}%`, width: `${POND.rx * 200}%`, height: `${POND.ry * 200}%` }}>
        <i /><i /><i />
      </div>
      {!reduced && particle && particles.map((p, i) => (
        <span key={i} className={`particle particle--${particle}`} style={{ left: `${p.left}%`, top: particle === 'firefly' ? `${45 + p.top * 0.5}%` : '-4%', width: p.size, height: p.size, animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s`, '--drift': `${p.drift}px` } as CSSProperties} />
      ))}
      <div className="tint" />
    </div>
  );
}
