import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { spriteUrls } from '../components/Sprite';
import { gameTime, type Period } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies, formatCount } from '../lib/stats';
import { useStore } from '../lib/store';
import type { Season } from '../lib/types';

/**
 * Shinies: your kept shinies living on a little Emerald-style route. Water types swim in the
 * pond, ghosts float by the trees, rock / ground / steel types sit on the rocky patch, flyers
 * hover, the rest roam the grass. Your newest catches walk the path as followers. The colours
 * follow the in-game season and time of day. One animation loop moves everyone by writing
 * transforms directly (no re-renders). Loaded only when you open this tab.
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
  season: string;
  follower: boolean;
}

interface Walker {
  x: number; y: number; tx: number; ty: number; zone: Rect;
  speed: number; pauseUntil: number; facing: 1 | -1; phase: number; moving: boolean;
}

/** The map is 40 × 22 tiles of 32 px; everything below is in map pixels. */
const W = 1280, H = 704;
type Rect = [number, number, number, number]; // x0, y0, x1, y1 (where feet can stand)
const ZONES: Record<Kind, Rect[]> = {
  ground: [[440, 205, 1180, 372], [96, 275, 680, 372], [690, 390, 925, 560], [470, 600, 780, 690]],
  cave: [[806, 606, 1066, 694], [890, 640, 1060, 694]],
  water: [[1002, 452, 1178, 548]],
  ghost: [[214, 440, 420, 660], [470, 604, 690, 690]],
  sky: [[130, 190, 1150, 560]],
};
/** Followers walk back and forth along the path. */
const ROUTE: [number, number][] = [[96, 322], [736, 322], [736, 664], [736, 322], [1184, 322], [736, 322], [736, 168], [736, 322]];
const FOLLOWERS = 4, GAP = 78, LEAD_SPEED = 72;
/** Height above the ground flyers and ghosts hover at. */
const LIFT: Record<Kind, number> = { ground: 0, cave: 0, water: 0, sky: 64, ghost: 14 };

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
const inRect = (z: Rect, r: () => number): [number, number] => [z[0] + r() * (z[2] - z[0]), z[1] + r() * (z[3] - z[1])];

/** Ghosts float, water types swim (Gyarados too), flyers fly, rock / ground / steel types sit on the rocks, the rest roam. */
const kindOf = (types: string[]): Kind =>
  types.includes('Ghost') ? 'ghost' : types.includes('Water') ? 'water' : types.includes('Flying') ? 'sky'
    : types.some((t) => t === 'Rock' || t === 'Ground' || t === 'Steel') ? 'cave' : 'ground';

const SPEED: Record<Kind, [number, number]> = { ground: [26, 44], cave: [18, 30], sky: [36, 54], water: [14, 24], ghost: [12, 20] };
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

  const residents = useMemo<Resident[]>(() => {
    const kept = rows.caught.filter((c) => c.status === 'kept');
    const newest = new Set([...kept].sort((a, b) => String(b.caught_at ?? '').localeCompare(String(a.caught_at ?? ''))).slice(0, FOLLOWERS).map((c) => c.id));
    return kept.flatMap((c) => {
      const name = currentSpecies(c);
      const sp = d.game.byName.get(name);
      if (!sp) return [];
      return [{
        key: c.id, id: sp.id, name, kind: kindOf(sp.types), encounters: Number(c.encounters) || 0,
        caughtAt: String(c.caught_at ?? '').slice(0, 10), location: String(c.location ?? ''), season: String(c.season ?? ''), follower: newest.has(c.id),
      }];
    });
  }, [rows.caught, d.game]);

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

  const followers = useMemo(() => residents.filter((r) => r.follower).sort((a, b) => b.caughtAt.localeCompare(a.caughtAt)).map((r) => r.key), [residents]);

  // Place everyone else (stable per catch) the first time they appear, spread across their zone.
  const counts = new Map<Kind, number>();
  const index = new Map<string, number>();
  for (const r of residents) { if (r.follower) continue; index.set(r.key, counts.get(r.kind) ?? 0); counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1); }
  for (const r of residents) {
    if (r.follower || walkers.current.has(r.key)) continue;
    const rand = rng(hash(r.key));
    const zones = ZONES[r.kind];
    const i = index.get(r.key)!, n = counts.get(r.kind)!;
    const zone = zones[i % zones.length];
    const perZone = Math.ceil(n / zones.length), col = Math.floor(i / zones.length);
    const x = zone[0] + (zone[2] - zone[0]) * ((col + 0.2 + rand() * 0.6) / perZone);
    const y = zone[1] + rand() * (zone[3] - zone[1]);
    const [lo, hi] = SPEED[r.kind];
    walkers.current.set(r.key, { x, y, tx: x, ty: y, zone, speed: lo + rand() * (hi - lo), pauseUntil: rand() * 3, facing: rand() < 0.5 ? 1 : -1, phase: rand() * 10, moving: false });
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

    // The lead follower walks ROUTE; the others step where it was GAP, 2·GAP, … pixels ago.
    const lead = { x: ROUTE[0][0], y: ROUTE[0][1], leg: 1, pauseUntil: 0, dist: 0 };
    const trail: { x: number; y: number; d: number }[] = [{ x: lead.x, y: lead.y, d: 0 }];
    const fpos = new Map<string, { x: number; y: number; facing: 1 | -1; moving: boolean }>();
    const advance = (dt: number, t: number) => {
      if (t < lead.pauseUntil) return false;
      let left = LEAD_SPEED * dt;
      while (left > 0) {
        const [gx, gy] = ROUTE[lead.leg];
        const dx = gx - lead.x, dy = gy - lead.y, dist = Math.hypot(dx, dy);
        if (dist <= left) {
          lead.x = gx; lead.y = gy; left -= dist; lead.dist += dist;
          lead.leg = (lead.leg + 1) % ROUTE.length;
          if (rand() < 0.35) { lead.pauseUntil = t + 0.8 + rand() * 1.6; break; }
        } else {
          lead.x += (dx / dist) * left; lead.y += (dy / dist) * left; lead.dist += left; left = 0;
        }
      }
      trail.push({ x: lead.x, y: lead.y, d: lead.dist });
      while (trail.length > 2 && trail[1].d < lead.dist - GAP * (FOLLOWERS + 1)) trail.shift();
      return true;
    };
    const at = (d: number) => {
      if (d <= trail[0].d) return trail[0];
      for (let i = trail.length - 1; i > 0; i--) {
        const a = trail[i - 1], b = trail[i];
        if (a.d <= d) { const f = b.d === a.d ? 0 : (d - a.d) / (b.d - a.d); return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }; }
      }
      return trail[0];
    };
    // Walk a little first so the line starts formed.
    for (let i = 0; i < 240; i++) advance(1 / 30, 0);
    const placeFollowers = (moving: boolean) => {
      followers.forEach((key, i) => {
        const p = at(lead.dist - i * GAP);
        const prev = fpos.get(key);
        const facing: 1 | -1 = prev && Math.abs(p.x - prev.x) > 0.01 ? (p.x > prev.x ? 1 : -1) : prev?.facing ?? -1;
        fpos.set(key, { x: p.x, y: p.y, facing, moving });
      });
    };
    placeFollowers(false);

    let raf = 0;
    let last = performance.now();
    const draw = (t: number) => {
      const s = scale.current;
      const put = (key: string, x: number, y: number, facing: 1 | -1, moving: boolean, phase: number) => {
        const node = nodes.current.get(key);
        const kind = kinds.get(key);
        if (!node || !kind) return;
        let bob = 0;
        if (kind === 'ground' || kind === 'cave' || fpos.has(key)) bob = moving ? Math.abs(Math.sin(t * 9 + phase)) * 3 : Math.sin(t * 2 + phase) * 0.6;
        else if (kind === 'sky') bob = Math.sin(t * 1.6 + phase) * 6;
        else if (kind === 'ghost') bob = Math.sin(t * 1.1 + phase) * 7;
        else bob = Math.sin(t * 2.2 + phase) * 1.2;
        const lift = fpos.has(key) ? 0 : LIFT[kind];
        node.style.transform = `translate(${(x * s).toFixed(1)}px, ${((y - lift - bob) * s).toFixed(1)}px) translate(-50%, -100%) scale(${(s * 0.92).toFixed(3)})`;
        node.style.zIndex = String((kind === 'sky' && !fpos.has(key) ? 2000 : 0) + Math.round(y));
        node.dataset.facing = facing === 1 ? 'right' : 'left';
        if (kind === 'ghost' && !fpos.has(key)) node.style.opacity = (0.74 + Math.sin(t * 0.9 + phase) * 0.14).toFixed(2);
      };
      for (const [key, wk] of walkers.current) put(key, wk.x, wk.y, wk.facing, wk.moving, wk.phase);
      followers.forEach((key, i) => { const f = fpos.get(key); if (f) put(key, f.x, f.y, f.facing, f.moving, i * 1.7); });
    };
    const step = (ms: number) => {
      const t = ms / 1000;
      const dt = Math.min(0.05, (ms - last) / 1000);
      last = ms;
      placeFollowers(advance(dt, t));
      for (const [key, wk] of walkers.current) {
        const kind = kinds.get(key);
        if (!kind) continue;
        if (hoverRef.current === key || t < wk.pauseUntil) { wk.moving = false; continue; }
        const dx = wk.tx - wk.x, dy = wk.ty - wk.y;
        const dist = Math.hypot(dx, dy);
        const move = wk.speed * dt;
        if (dist <= move || dist < 0.5) {
          wk.x = wk.tx; wk.y = wk.ty; wk.moving = false;
          wk.pauseUntil = t + 1.2 + rand() * (kind === 'ground' || kind === 'cave' ? 4.5 : 2.5);
          // Short hops within its own patch, not cross-map sprints.
          const [nx, ny] = inRect(wk.zone, rand);
          wk.tx = wk.x + (nx - wk.x) * 0.45; wk.ty = wk.y + (ny - wk.y) * 0.45;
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
  }, [residents, followers, reduced]);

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
              className={`resident resident--${r.follower ? 'ground' : r.kind}${hover === r.key || sel?.key === r.key ? ' is-hover' : ''}`}
              onPointerEnter={(e) => { if (e.pointerType !== 'touch') setHover(r.key); }}
              onPointerLeave={(e) => { if (e.pointerType !== 'touch') setHover((h) => (h === r.key ? null : h)); }}
              onClick={() => pick(r)}
              onDoubleClick={() => open(r)}
              role="button"
              tabIndex={0}
              aria-pressed={sel?.key === r.key}
              aria-label={`${r.name}, ${formatCount(r.encounters)} encounters`}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(r); } }}
            >
              {(r.follower || r.kind === 'ground' || r.kind === 'cave') && <span className="resident-shadow" />}
              {!r.follower && r.kind === 'water' && <span className="resident-ripple" />}
              {!r.follower && r.kind === 'sky' && <span className="resident-shadow resident-shadow--far" />}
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
            <b>{sel.name.toUpperCase()} <span className="route-star">★</span></b>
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
    return Array.from({ length: 22 }, () => ({ left: r() * 100, top: r() * 100, delay: -r() * 14, dur: 9 + r() * 9, size: 3 + r() * 4, drift: (r() - 0.5) * 60 }));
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

/** One SVG, drawn once: ground, clearings, forest, tall grass, flowers, a ledge, a pond, a sign and a rocky patch. */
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
        <pattern id="rt-dirt" width="32" height="32" patternUnits="userSpaceOnUse">
          <rect className="t-dirt" width="32" height="32" />
          <g className="t-dirt-dot"><rect x="6" y="7" width="3" height="2" /><rect x="20" y="19" width="3" height="2" /><rect x="12" y="27" width="2" height="2" /></g>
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
      </defs>
      <rect width={W} height={H} fill="url(#rt-grass)" />
      <rect x="704" y="96" width="64" height="608" fill="url(#rt-path)" />
      <rect x="0" y="288" width={W} height="64" fill="url(#rt-path)" />
      <rect x="576" y="128" width="320" height="64" fill="url(#rt-path)" />
      <rect x="784" y="576" width="304" height="128" fill="url(#rt-dirt)" />
      <rect width={W} height="128" fill="url(#rt-tree)" />
      <rect x="0" y="128" width="64" height="128" fill="url(#rt-tree)" />
      <rect x="1216" y="128" width="64" height="128" fill="url(#rt-tree)" />
      <rect x="0" y="448" width="192" height="256" fill="url(#rt-tree)" />
      <rect x="1088" y="576" width="192" height="128" fill="url(#rt-tree)" />
      <rect x="160" y="128" width="256" height="128" fill="url(#rt-tall)" />
      <rect x="448" y="416" width="224" height="160" fill="url(#rt-tall)" />
      <rect x="1024" y="192" width="160" height="64" fill="url(#rt-tall)" />
      <rect x="832" y="192" width="128" height="64" fill="url(#rt-flowers)" />
      <rect x="64" y="384" width="384" height="24" fill="url(#rt-ledge)" />
      <rect className="t-pond-edge" x="952" y="400" width="272" height="168" rx="20" />
      <rect x="960" y="408" width="256" height="152" rx="16" fill="url(#rt-water)" />
      <g className="t-sign"><rect x="576" y="228" width="40" height="28" className="t-sign-edge" /><rect x="580" y="232" width="32" height="20" className="t-sign-face" /><rect x="592" y="256" width="8" height="24" className="t-sign-edge" /></g>
      {[[812, 600, 0.9], [1060, 612, 1.1], [944, 700, 0.85], [800, 690, 1], [1010, 596, 0.7]].map(([x, y, k], i) => (
        <g key={i} transform={`translate(${x} ${y}) scale(${k})`}>
          <path className="t-rock-line" d="M-20 6 Q-22 -14 -6 -18 Q8 -24 18 -12 Q26 -2 20 8 Z" />
          <path className="t-rock" d="M-17 4 Q-18 -12 -5 -15 Q7 -20 15 -10 Q22 -2 17 5 Z" />
          <path className="t-rock-hi" d="M-10 -9 Q-3 -14 5 -12" fill="none" strokeWidth="3" />
        </g>
      ))}
    </svg>
  );
}
