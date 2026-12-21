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

type Kind = 'ground' | 'sky' | 'water' | 'ghost';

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
    default: {
      for (let i = 0; i < 20; i++) {
        const x = 0.05 + r() * 0.9, y = 0.6 + r() * 0.33;
        if (!inPond(x, y, 1.25)) return [x, y];
      }
      return [0.3, 0.8];
    }
  }
}

const kindOf = (types: string[]): Kind =>
  types.includes('Ghost') ? 'ghost' : types.includes('Flying') ? 'sky' : types.includes('Water') ? 'water' : 'ground';

const SPEED: Record<Kind, [number, number]> = { ground: [0.022, 0.036], sky: [0.03, 0.045], water: [0.012, 0.02], ghost: [0.01, 0.017] };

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
    if (r.kind === 'ground' || r.kind === 'sky' || r.kind === 'ghost') {
      const n = counts.get(r.kind)!, i = columns.get(r.key)!;
      const lo = r.kind === 'ground' ? 0.06 : 0.08, span = r.kind === 'ground' ? 0.88 : 0.84;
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
        if (kind === 'ground') bob = wk.moving ? Math.abs(Math.sin(t * 9 + wk.phase)) * 4 : Math.sin(t * 2 + wk.phase) * 0.8;
        else if (kind === 'sky') bob = Math.sin(t * 1.6 + wk.phase) * 7;
        else if (kind === 'ghost') bob = Math.sin(t * 1.1 + wk.phase) * 9;
        else bob = Math.sin(t * 2.2 + wk.phase) * 1.5;
        const depth = kind === 'ground' || kind === 'water' ? 0.78 + (wk.y - 0.55) * 1.0 : kind === 'sky' ? 0.8 : 0.9;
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
          wk.pauseUntil = t + 1.2 + rand() * (kind === 'ground' ? 4.5 : 2.5);
          // Short hops, not cross-map sprints: stay near where you are. Walkers go around the pond.
          let tx = wk.x, ty = wk.y;
          for (let k = 0; k < 10; k++) {
            const [nx, ny] = pick(kind, rand);
            const cx = wk.x + (nx - wk.x) * 0.4, cy = wk.y + (ny - wk.y) * 0.4;
            if (kind === 'ground' && crossesPond(wk.x, wk.y, cx, cy)) continue;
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
          {(r.kind === 'ground') && <span className="resident-shadow" />}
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

/** Sky, sun or moon, hills, trees, pond and a few drifting particles. All shapes, no image files. */
function Scenery({ season, period, reduced }: { season: Season; period: Period; reduced: boolean }) {
  const particles = useMemo(() => {
    const r = rng(hash(season + period));
    return Array.from({ length: 22 }, () => ({ left: r() * 100, top: r() * 100, delay: -r() * 14, dur: 9 + r() * 9, size: 3 + r() * 4, drift: (r() - 0.5) * 60 }));
  }, [season, period]);
  const particle = period === 'Night' && season !== 'Winter' ? 'firefly' : season === 'Winter' ? 'snow' : season === 'Autumn' ? 'leaf' : season === 'Spring' ? 'petal' : period === 'Night' ? 'firefly' : null;
  const trees: [number, number, number][] = [[4, 49, 1.1], [11, 46, 0.9], [19, 48, 0.75], [33, 45, 0.6], [56, 45, 0.65], [86, 46, 0.95], [94, 49, 1.15]];
  return (
    <div className="scenery" aria-hidden="true">
      <div className="sky" />
      {period === 'Night' && <div className="stars" />}
      <div className={period === 'Night' ? 'moon' : 'sun'} />
      <svg className="hills hills--far" viewBox="0 0 1000 300" preserveAspectRatio="none">
        <path d="M0 140 C 120 80 240 70 360 115 C 470 155 560 90 680 80 C 800 70 900 120 1000 100 L1000 300 L0 300 Z" />
      </svg>
      <svg className="hills hills--near" viewBox="0 0 1000 300" preserveAspectRatio="none">
        <path d="M0 95 C 150 60 300 85 450 70 C 600 55 760 80 1000 62 L1000 300 L0 300 Z" />
      </svg>
      {trees.map(([x, y, s], i) => (
        <svg key={i} className="tree" viewBox="0 0 60 90" style={{ left: `${x}%`, top: `${y}%`, '--s': s } as CSSProperties}>
          {season === 'Winter'
            ? <><rect x="27" y="62" width="6" height="22" className="trunk" /><path d="M30 4 L52 48 L8 48 Z M30 20 L56 66 L4 66 Z" className="leaves" /><path d="M30 4 L40 24 L20 24 Z M30 22 L44 44 L16 44 Z" className="snowcap" /></>
            : <><rect x="26" y="52" width="8" height="34" rx="2" className="trunk" /><circle cx="30" cy="34" r="22" className="leaves" /><circle cx="18" cy="44" r="14" className="leaves" /><circle cx="43" cy="44" r="14" className="leaves" />{season === 'Spring' && <><circle cx="22" cy="28" r="3" className="blossom" /><circle cx="38" cy="22" r="3" className="blossom" /><circle cx="44" cy="40" r="3" className="blossom" /><circle cx="15" cy="44" r="3" className="blossom" /></>}</>}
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
