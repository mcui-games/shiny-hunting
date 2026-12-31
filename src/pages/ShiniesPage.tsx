import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { spriteUrls } from '../components/Sprite';
import { gameTime, type Period } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies, formatCount } from '../lib/stats';
import { useStore } from '../lib/store';
import { GENDER_SYMBOL, type Season } from '../lib/types';

/**
 * Shinies: your kept shinies living on an Emerald-style route with four biomes: a lake, an icy
 * field, a rocky hill and a desert, around a grassy meadow with a small grove. Each one hangs
 * around its biome (water types stay in the lake), wandering a little outside it now and then
 * and keeping some room from the others. Colours follow the in-game season and time of day.
 * One animation loop moves everyone by writing transforms directly (no re-renders).
 * Loaded only when you open this tab.
 */

type Kind = 'water' | 'ice' | 'rock' | 'desert' | 'ghost' | 'sky' | 'grass';

interface Resident {
  key: string;
  id: number;
  name: string;
  kind: Kind;
  encounters: number;
  caughtAt: string;
  location: string;
  season: string;
  nickname: string;
  gender: string;
}

interface Walker {
  x: number; y: number; tx: number; ty: number;
  speed: number; pauseUntil: number; facing: 1 | -1; phase: number; moving: boolean;
}

/** The map is 48 × 28 tiles of 32 px; everything below is in map pixels. */
const W = 1536, H = 896;
type Rect = [number, number, number, number]; // x0, y0, x1, y1
/** Where each kind likes to be (feet positions). */
const HOME: Record<Kind, Rect> = {
  ice: [110, 196, 470, 408],
  rock: [1074, 204, 1430, 408],
  desert: [112, 588, 528, 792],
  water: [1028, 586, 1410, 780],
  ghost: [548, 548, 744, 806],
  grass: [500, 184, 1040, 506],
  sky: [140, 190, 1400, 760],
};
/** How far past its home a resident may wander. */
const ROAM = 110;
/** Inside the trees. */
const BOUNDS: Rect = [84, 156, 1452, 820];
/** The lake: water types stay inside, everyone else stays out. */
const LAKE: Rect = [992, 552, 1440, 808];
const inRect = (x: number, y: number, r: Rect, pad = 0) => x >= r[0] - pad && x <= r[2] + pad && y >= r[1] - pad && y <= r[3] + pad;
/** Height above the ground flyers and ghosts hover at. */
const LIFT: Record<Kind, number> = { water: 0, ice: 0, rock: 0, desert: 0, grass: 0, sky: 70, ghost: 14 };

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

/** Ghosts by the grove, water types in the lake (Gyarados too), ice types on the ice, flyers in the air,
 * rock and steel types on the rocky hill, ground and fire types in the desert, the rest in the meadow. */
export const kindOf = (types: string[]): Kind =>
  types.includes('Ghost') ? 'ghost' : types.includes('Water') ? 'water' : types.includes('Ice') ? 'ice'
    : types.includes('Flying') ? 'sky' : types.some((t) => t === 'Rock' || t === 'Steel') ? 'rock'
      : types.some((t) => t === 'Ground' || t === 'Fire') ? 'desert' : 'grass';

/** A random spot this kind may go to: its home, plus some room around it (except water, which stays in the lake). */
function spot(kind: Kind, r: () => number, roam: boolean): [number, number] {
  const h = HOME[kind];
  const pad = kind === 'water' || !roam ? 0 : ROAM;
  for (let i = 0; i < 12; i++) {
    const x = Math.min(BOUNDS[2], Math.max(BOUNDS[0], h[0] - pad + r() * (h[2] - h[0] + pad * 2)));
    const y = Math.min(BOUNDS[3], Math.max(BOUNDS[1], h[1] - pad + r() * (h[3] - h[1] + pad * 2)));
    if (kind === 'water' ? inRect(x, y, LAKE, -30) : !inRect(x, y, LAKE, 18)) return [x, y];
  }
  return [(h[0] + h[2]) / 2, (h[1] + h[3]) / 2];
}

/** Of a few candidate spots, the one farthest from everyone else, so nobody piles up. */
function roomiest(kind: Kind, r: () => number, roam: boolean, others: [number, number][]): [number, number] {
  let best: [number, number] = spot(kind, r, roam), bestD = -1;
  for (let i = 0; i < 8; i++) {
    const p = i === 0 ? best : spot(kind, r, roam);
    let d = Infinity;
    for (const [ox, oy] of others) d = Math.min(d, Math.hypot(p[0] - ox, (p[1] - oy) * 1.4));
    if (d > bestD) { bestD = d; best = p; }
  }
  return best;
}

const SPEED: Record<Kind, [number, number]> = { grass: [26, 44], desert: [22, 36], rock: [16, 28], ice: [22, 34], sky: [36, 54], water: [14, 24], ghost: [12, 20] };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso: string) => { const [, m, d] = iso.split('-').map(Number); return m && d ? `${MONTHS[m - 1]} ${d}` : ''; };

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
      return [{
        key: c.id, id: sp.id, name, kind: kindOf(sp.types), encounters: Number(c.encounters) || 0,
        caughtAt: String(c.caught_at ?? '').slice(0, 10), location: String(c.location ?? ''), season: String(c.season ?? ''),
        nickname: String(c.nickname ?? ''), gender: String(c.gender ?? ''),
      }];
    }), [rows.caught, d.game]);

  return (
    <div className="stack" style={{ gap: 14 }}>
      <h1 className="h2">Shinies</h1>
      {residents.length === 0
        ? <div className="panel"><p className="muted" style={{ margin: 0 }}>Nobody lives here yet. Your first shiny moves in when you log it.</p></div>
        : <Route residents={residents} season={now.season} period={now.period} />}
    </div>
  );
}

function Route({ residents, season, period }: { residents: Resident[]; season: Season; period: Period }) {
  const map = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const walkers = useRef(new Map<string, Walker>());
  const scale = useRef(1);
  const [hover, setHover] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  hoverRef.current = hover;
  const newest = useMemo(() => [...residents].sort((a, b) => b.caughtAt.localeCompare(a.caughtAt))[0]?.key ?? null, [residents]);
  const [selected, setSelected] = useState<string | null>(null);
  const sel = residents.find((r) => r.key === (selected ?? newest)) ?? residents[0];
  const [sparkle, setSparkle] = useState<{ key: string; n: number } | null>(null);
  const reduced = useMemo(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, []);

  // Place everyone (stable per catch) the first time they appear, with room between them.
  const placed: [number, number][] = [...walkers.current.values()].map((w) => [w.x, w.y]);
  for (const r of residents) {
    if (walkers.current.has(r.key)) continue;
    const rand = rng(hash(r.key));
    const [x, y] = roomiest(r.kind, rand, false, placed);
    placed.push([x, y]);
    const [lo, hi] = SPEED[r.kind];
    walkers.current.set(r.key, { x, y, tx: x, ty: y, speed: lo + rand() * (hi - lo), pauseUntil: rand() * 3, facing: rand() < 0.5 ? 1 : -1, phase: rand() * 10, moving: false });
  }

  // Start a phone-sized view in the middle of the map.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, []);

  useEffect(() => {
    const el = map.current;
    if (!el) return;
    const measure = () => { scale.current = el.clientWidth / W; };
    measure();
    const kinds = new Map(residents.map((r) => [r.key, r.kind]));
    const rand = rng(Date.now());
    let raf = 0;
    let last = performance.now();

    const draw = (t: number) => {
      const s = scale.current;
      for (const [key, wk] of walkers.current) {
        const node = nodes.current.get(key);
        const kind = kinds.get(key);
        if (!node || !kind) continue;
        let bob = 0;
        if (kind === 'sky') bob = Math.sin(t * 1.6 + wk.phase) * 6;
        else if (kind === 'ghost') bob = Math.sin(t * 1.1 + wk.phase) * 7;
        else if (kind === 'water') bob = Math.sin(t * 2.2 + wk.phase) * 1.2;
        else bob = wk.moving ? Math.abs(Math.sin(t * 9 + wk.phase)) * 3 : Math.sin(t * 2 + wk.phase) * 0.6;
        node.style.transform = `translate(${(wk.x * s).toFixed(1)}px, ${((wk.y - LIFT[kind] - bob) * s).toFixed(1)}px) translate(-50%, -100%) scale(${(s * 1.05).toFixed(3)})`;
        node.style.zIndex = String((kind === 'sky' ? 2000 : 0) + Math.round(wk.y));
        node.dataset.facing = wk.facing === 1 ? 'right' : 'left';
        if (kind === 'ghost') node.style.opacity = (0.74 + Math.sin(t * 0.9 + wk.phase) * 0.14).toFixed(2);
      }
    };
    const step = (ms: number) => {
      const t = ms / 1000;
      const dt = Math.min(0.05, (ms - last) / 1000);
      last = ms;
      for (const [key, wk] of walkers.current) {
        const kind = kinds.get(key);
        if (!kind) continue;
        if (hoverRef.current === key || t < wk.pauseUntil) { wk.moving = false; continue; }
        const dx = wk.tx - wk.x, dy = wk.ty - wk.y;
        const dist = Math.hypot(dx, dy);
        const move = wk.speed * dt;
        if (dist <= move || dist < 0.5) {
          wk.x = wk.tx; wk.y = wk.ty; wk.moving = false;
          wk.pauseUntil = t + 1.2 + rand() * (kind === 'water' || kind === 'ghost' || kind === 'sky' ? 2.5 : 4.5);
          // Mostly short hops around home; now and then a stroll a little outside it. Away from the crowd.
          const others: [number, number][] = [];
          for (const [k, o] of walkers.current) if (k !== key) others.push([o.tx, o.ty]);
          const [nx, ny] = roomiest(kind, rand, rand() < 0.3, others);
          wk.tx = wk.x + (nx - wk.x) * 0.55; wk.ty = wk.y + (ny - wk.y) * 0.55;
          if (kind !== 'water' && inRect(wk.tx, wk.ty, LAKE, 18)) { wk.tx = nx; wk.ty = ny; }
        } else {
          wk.x += (dx / dist) * move; wk.y += (dy / dist) * move;
          wk.moving = true;
          if (Math.abs(dx) > 1) wk.facing = dx > 0 ? 1 : -1;
        }
      }
      draw(t);
      raf = requestAnimationFrame(step);
    };
    if (reduced) draw(0);
    else raf = requestAnimationFrame(step);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { measure(); if (reduced) draw(0); }) : null;
    ro?.observe(el);
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); };
  }, [residents, reduced]);

  // Now and then someone sparkles, like in the game.
  useEffect(() => {
    if (reduced || residents.length === 0) return;
    let t: ReturnType<typeof setTimeout>;
    let n = 0;
    const go = () => {
      setSparkle({ key: residents[Math.floor(Math.random() * residents.length)].key, n: ++n });
      t = setTimeout(go, 2500 + Math.random() * 3000);
    };
    t = setTimeout(go, 1200);
    return () => clearTimeout(t);
  }, [residents, reduced]);

  const pick = (r: Resident) => { setSelected(r.key); setSparkle({ key: r.key, n: Date.now() }); };
  const open = (r: Resident) => { window.location.hash = href.species(r.id); };

  return (
    <div className="route-wrap">
      <div ref={scroller} className="route-scroll">
        <div ref={map} className={`route route--${season.toLowerCase()} route--${period.toLowerCase()}`} onPointerLeave={() => setHover(null)}>
          <RouteTiles />
          <Particles season={season} period={period} reduced={reduced} />
          {residents.map((r) => (
            <div
              key={r.key}
              ref={(n) => { if (n) nodes.current.set(r.key, n); else nodes.current.delete(r.key); }}
              className={`resident resident--${r.kind}${hover === r.key || sel?.key === r.key ? ' is-hover' : ''}`}
              onPointerEnter={(e) => { if (e.pointerType !== 'touch') setHover(r.key); }}
              onPointerLeave={(e) => { if (e.pointerType !== 'touch') setHover((h) => (h === r.key ? null : h)); }}
              onClick={() => pick(r)}
              onDoubleClick={() => open(r)}
              role="button"
              tabIndex={0}
              aria-pressed={sel?.key === r.key}
              aria-label={`${r.nickname ? `${r.nickname} the ` : ''}${r.name}, ${formatCount(r.encounters)} encounters`}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(r); } }}
            >
              {r.kind === 'water' ? <span className="resident-ripple" />
                : r.kind === 'sky' ? <span className="resident-shadow resident-shadow--far" />
                  : r.kind !== 'ghost' && <span className="resident-shadow" />}
              <ResidentSprite id={r.id} name={r.name} />
              {sparkle?.key === r.key && <span key={sparkle.n} className="resident-sparkle" aria-hidden="true"><i /><i /><i /></span>}
            </div>
          ))}
          <div className="route-tint" aria-hidden="true" />
        </div>
      </div>
      {sel && (
        <div className="route-box" aria-live="polite">
          <div className="route-box-text">
            <b>{(sel.nickname || sel.name).toUpperCase()}{GENDER_SYMBOL[sel.gender] ? <span className={`gender gender--${sel.gender}`}> {GENDER_SYMBOL[sel.gender]}</span> : null} <span className="route-star">★</span>{sel.nickname && <span className="route-species"> {sel.name}</span>}</b>
            <span>{[sel.location, sel.season, `${formatCount(sel.encounters)} encounters`, shortDate(sel.caughtAt)].filter(Boolean).join(' · ')}</span>
          </div>
          <a className="route-open" href={href.species(sel.id)}>Open</a>
        </div>
      )}
    </div>
  );
}

function ResidentSprite({ id, name }: { id: number; name: string }) {
  const urls = spriteUrls(id, true);
  const [i, setI] = useState(0);
  if (i >= urls.length) return null;
  return <img className="resident-img" src={urls[i]} alt={`Shiny ${name}`} draggable={false} onError={() => setI((n) => n + 1)} />;
}

/** Snow, petals, falling leaves or fireflies, by season and time. */
function Particles({ season, period, reduced }: { season: Season; period: Period; reduced: boolean }) {
  const particles = useMemo(() => {
    const r = rng(hash(season + period));
    return Array.from({ length: 26 }, () => ({ left: r() * 100, top: r() * 100, delay: -r() * 14, dur: 9 + r() * 9, size: 3 + r() * 4, drift: (r() - 0.5) * 60 }));
  }, [season, period]);
  const particle = period === 'Night' && season !== 'Winter' ? 'firefly' : season === 'Winter' ? 'snow' : season === 'Autumn' ? 'leaf' : season === 'Spring' ? 'petal' : null;
  if (reduced || !particle) return null;
  return (
    <div className="route-particles" aria-hidden="true">
      {particles.map((p, i) => (
        <span key={i} className={`particle particle--${particle}`} style={{ left: `${p.left}%`, top: particle === 'firefly' ? `${25 + p.top * 0.7}%` : '-4%', width: p.size, height: p.size, animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s`, '--drift': `${p.drift}px` } as CSSProperties} />
      ))}
    </div>
  );
}

// ---------- the map: original pixel tiles in the style of Pokémon Emerald ----------

const TREE_ROWS: [number, number[]][] = [[12, [26, 38]], [20, [18, 32, 46]], [28, [14, 26, 38, 50]], [36, [18, 32, 46]], [44, [24, 40]]];
const chev = (x: number, y: number) => {
  const X = (v: number) => +(32 + (v - 32) * 1.18).toFixed(1), Y = (v: number) => +(30 + (v - 29) * 1.18).toFixed(1);
  return `M${X(x - 7)} ${Y(y)}L${X(x)} ${Y(y + 5)}L${X(x + 7)} ${Y(y)}L${X(x + 5)} ${Y(y - 2)}L${X(x)} ${Y(y + 1)}L${X(x - 5)} ${Y(y - 2)}Z`;
};
const LEAF_DARK = TREE_ROWS.flatMap(([y, xs]) => xs.map((x) => chev(x, y + 3))).join('');
const LEAF_MID = TREE_ROWS.slice(2).flatMap(([y, xs]) => xs.map((x) => chev(x, y))).join('');
const LEAF_HI = TREE_ROWS.slice(0, 2).flatMap(([y, xs]) => xs.map((x) => chev(x, y))).join('');

const ROCKS: [number, number, number][] = [[1110, 236, 1.3], [1390, 250, 1.1], [1180, 372, 1.5], [1330, 392, 1.2], [1250, 300, 0.9], [1420, 360, 0.8], [1090, 330, 0.8]];
const DESERT_ROCKS: [number, number, number][] = [[176, 760, 0.9], [470, 612, 0.8]];
const CACTI: [number, number, number][] = [[150, 640, 1], [500, 770, 1.15], [330, 600, 0.85], [420, 700, 0.75]];
const MOUNDS: [number, number, number][] = [[140, 230, 1], [440, 380, 1.2], [150, 380, 0.8]];
const CRYSTALS: [number, number, number][] = [[440, 220, 1], [120, 310, 0.8], [300, 396, 0.9]];

/** One SVG, drawn once: forest, meadow, paths, an icy field, a rocky hill with a cave, a desert, a lake and a grove. */
function RouteTiles() {
  return (
    <svg className="route-tiles" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" shapeRendering="crispEdges">
      <defs>
        <pattern id="rt-grass" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-ground" width="32" height="32" />
          <g className="t-dot"><rect x="5" y="5" width="2" height="2" /><rect x="21" y="11" width="2" height="2" /><rect x="11" y="21" width="2" height="2" /><rect x="27" y="27" width="2" height="2" /></g>
        </pattern>
        <pattern id="rt-path" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-path" width="32" height="32" />
          <g className="t-path-dot"><rect x="5" y="5" width="2" height="2" /><rect x="21" y="13" width="2" height="2" /><rect x="13" y="23" width="2" height="2" /></g>
        </pattern>
        <pattern id="rt-snow" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-snow" width="32" height="32" />
          <g className="t-snow-dot"><rect x="6" y="6" width="2" height="2" /><rect x="22" y="14" width="2" height="2" /><rect x="12" y="24" width="2" height="2" /></g>
          <g className="t-snow-shade"><rect x="18" y="4" width="4" height="2" /><rect x="3" y="18" width="4" height="2" /><rect x="25" y="26" width="4" height="2" /></g>
        </pattern>
        <pattern id="rt-ice" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-ice" width="32" height="32" />
          <path className="t-ice-streak" d="M3 26 L13 16 M17 31 L29 19 M20 8 L25 3" strokeWidth="2" />
        </pattern>
        <pattern id="rt-stone" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-stone" width="32" height="32" />
          <g className="t-stone-dark"><rect x="4" y="10" width="6" height="2" /><rect x="20" y="22" width="7" height="2" /><rect x="14" y="2" width="2" height="4" /></g>
          <g className="t-stone-hi"><rect x="4" y="8" width="6" height="2" /><rect x="20" y="20" width="7" height="2" /></g>
        </pattern>
        <pattern id="rt-sand" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-sand" width="32" height="32" />
          <path className="t-sand-ripple" d="M2 10 Q8 6 14 10 M18 24 Q24 20 30 24" strokeWidth="2" fill="none" />
          <g className="t-sand-dot"><rect x="24" y="6" width="2" height="2" /><rect x="8" y="22" width="2" height="2" /></g>
        </pattern>
        <pattern id="rt-tall" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-ground" width="32" height="32" />
          <g className="t-tall-line" strokeWidth="1.5" strokeLinejoin="round">
            <path className="t-tall" d="M16 28 L3 15 L9 13 L16 21 Z M16 28 L29 15 L23 13 L16 21 Z M12 28 L16 5 L20 28 Z" />
            <path className="t-tall-dark" d="M9 29 L1 24 L8 22 L13 27 Z M23 29 L31 24 L24 22 L19 27 Z" />
          </g>
          <path className="t-tall-hi" d="M15 22 L16 9 L17 22 Z M8 16 L12 17 L14 21 Z M24 16 L20 17 L18 21 Z" />
        </pattern>
        <pattern id="rt-tree" width="64" height="64" patternUnits="userSpaceOnUse">
          <rect className="t-ground" width="64" height="64" />
          <ellipse className="t-tree-shadow" cx="32" cy="60" rx="26" ry="5" />
          <rect className="t-trunk" x="27" y="53" width="10" height="9" /><rect className="t-trunk-hi" x="29" y="53" width="4" height="9" />
          <circle className="t-tree-line" cx="32" cy="29" r="31.5" />
          <circle className="t-tree" cx="32" cy="29" r="28.5" />
          <path className="t-leaf-dark" d={LEAF_DARK} />
          <path className="t-leaf" d={LEAF_MID} />
          <path className="t-leaf-hi" d={LEAF_HI} />
        </pattern>
        <pattern id="rt-flowers" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-ground" width="32" height="32" />
          <g className="t-flower-a"><rect x="6" y="4" width="4" height="4" /><rect x="2" y="8" width="4" height="4" /><rect x="10" y="8" width="4" height="4" /><rect x="6" y="12" width="4" height="4" /></g>
          <g className="t-flower-b"><rect x="22" y="18" width="4" height="4" /><rect x="18" y="22" width="4" height="4" /><rect x="26" y="22" width="4" height="4" /><rect x="22" y="26" width="4" height="4" /></g>
          <g className="t-flower-mid"><rect x="6" y="8" width="4" height="4" /><rect x="22" y="22" width="4" height="4" /></g>
        </pattern>
        <pattern id="rt-ledge" width="32" height="24" patternUnits="userSpaceOnUse">
          <path className="t-ledge" d="M0 7 Q8 0 16 7 Q24 0 32 7 L32 18 Q24 24 16 18 Q8 24 0 18 Z" strokeWidth="2.5" />
          <path className="t-ledge-hi" d="M4 9 Q8 5 12 9 M20 9 Q24 5 28 9" strokeWidth="2.5" fill="none" />
        </pattern>
        <pattern id="rt-water" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-water" width="32" height="32" />
          <g className="t-ripple"><rect x="4" y="8" width="10" height="2" /><rect x="18" y="22" width="10" height="2" /></g>
        </pattern>
        <g id="rt-rock">
          <path className="t-rock-line" d="M-20 6 Q-22 -14 -6 -18 Q8 -24 18 -12 Q26 -2 20 8 Z" />
          <path className="t-rock" d="M-17 4 Q-18 -12 -5 -15 Q7 -20 15 -10 Q22 -2 17 5 Z" />
          <path className="t-rock-hi" d="M-10 -9 Q-3 -14 5 -12" fill="none" strokeWidth="3" />
        </g>
      </defs>
      <rect width={W} height={H} fill="url(#rt-grass)" />
      {/* paths */}
      <rect x="64" y="448" width="1408" height="64" fill="url(#rt-path)" />
      <rect x="736" y="128" width="64" height="704" fill="url(#rt-path)" />
      {/* meadow */}
      <rect x="512" y="160" width="192" height="160" fill="url(#rt-tall)" />
      <rect x="832" y="320" width="192" height="96" fill="url(#rt-tall)" />
      <rect x="832" y="576" width="128" height="160" fill="url(#rt-tall)" />
      <rect x="864" y="192" width="128" height="64" fill="url(#rt-flowers)" />
      <rect x="544" y="736" width="160" height="64" fill="url(#rt-flowers)" />
      <g className="t-sign"><rect x="676" y="388" width="40" height="28" className="t-sign-edge" /><rect x="680" y="392" width="32" height="20" className="t-sign-face" /><rect x="692" y="416" width="8" height="24" className="t-sign-edge" /></g>
      {/* ice field */}
      <rect className="t-snow-edge" x="88" y="148" width="408" height="284" rx="26" />
      <rect x="96" y="156" width="392" height="268" rx="22" fill="url(#rt-snow)" />
      <rect className="t-ice-edge" x="188" y="214" width="208" height="124" rx="22" />
      <rect x="194" y="220" width="196" height="112" rx="18" fill="url(#rt-ice)" />
      {MOUNDS.map(([x, y, k], i) => <g key={i} transform={`translate(${x} ${y}) scale(${k})`}><ellipse className="t-mound-shade" cx="0" cy="3" rx="26" ry="10" /><ellipse className="t-mound" cx="-2" cy="0" rx="24" ry="9" /></g>)}
      {CRYSTALS.map(([x, y, k], i) => <path key={i} className="t-crystal" transform={`translate(${x} ${y}) scale(${k})`} d="M0 -26 L9 -8 L4 6 L-4 6 L-9 -8 Z M-12 6 L-14 -8 L-8 -4 Z M12 6 L14 -10 L8 -4 Z" strokeWidth="2" />)}
      {/* rocky hill with a cave */}
      <rect className="t-stone-edge" x="1040" y="148" width="408" height="284" rx="26" />
      <rect x="1048" y="156" width="392" height="268" rx="22" fill="url(#rt-stone)" />
      <path className="t-cave-rim" d="M1196 196 L1196 170 Q1244 128 1292 170 L1292 196 Z" />
      <path className="t-cave" d="M1206 196 L1206 174 Q1244 140 1282 174 L1282 196 Z" />
      {ROCKS.map(([x, y, k], i) => <use key={i} href="#rt-rock" transform={`translate(${x} ${y}) scale(${k})`} />)}
      {/* desert */}
      <rect className="t-sand-edge" x="88" y="560" width="472" height="256" rx="26" />
      <rect x="96" y="568" width="456" height="240" rx="22" fill="url(#rt-sand)" />
      <ellipse className="t-dune" cx="250" cy="700" rx="90" ry="22" /><ellipse className="t-dune" cx="430" cy="640" rx="60" ry="14" />
      {CACTI.map(([x, y, k], i) => (
        <g key={i} className="t-cactus" transform={`translate(${x} ${y}) scale(${k})`} strokeWidth="2.5">
          <path d="M-5 4 L-5 -30 Q0 -36 5 -30 L5 4 Z M-5 -12 L-14 -12 L-14 -22 L-10 -22 L-10 -16 L-5 -16 Z M5 -6 L14 -6 L14 -18 L10 -18 L10 -10 L5 -10 Z" />
        </g>
      ))}
      {DESERT_ROCKS.map(([x, y, k], i) => <use key={i} href="#rt-rock" transform={`translate(${x} ${y}) scale(${k})`} />)}
      <rect x="96" y="528" width="448" height="24" fill="url(#rt-ledge)" />
      {/* lake */}
      <rect className="t-pond-edge" x="984" y="544" width="464" height="272" rx="34" />
      <rect x="992" y="552" width="448" height="256" rx="28" fill="url(#rt-water)" />
      {/* forest and grove */}
      <rect width={W} height="128" fill="url(#rt-tree)" />
      <rect x="0" y="128" width="64" height={H - 128} fill="url(#rt-tree)" />
      <rect x="1472" y="128" width="64" height={H - 128} fill="url(#rt-tree)" />
      <rect x="64" y="832" width="1408" height="64" fill="url(#rt-tree)" />
      <rect x="576" y="576" width="128" height="128" fill="url(#rt-tree)" />
    </svg>
  );
}
