import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import { spriteUrls } from '../components/Sprite';
import { gameTime, type Period } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies, formatCount } from '../lib/stats';
import { useStore } from '../lib/store';
import { GENDER_SYMBOL, type Season } from '../lib/types';
import REGION from '../lib/region.json';

/**
 * Shinies: your kept shinies living in a river valley you can drag around, drawn with the
 * "Monster Taming Game Essentials" tileset by Scarloxy (CC BY 4.0). A volcano in the north-west,
 * snow and an ice pond in the north-east, forests with a blue grove, a desert to the south, a
 * pond, a river to the sea, and your house by the river. The map itself is pre-built by
 * tools/region/build.py (ground image + src/lib/region.json); this page only places everyone.
 * Each shiny hangs around its biome (water types stay in the water), strays a little now and
 * then, never walks across ground it can't be on, and keeps some room from the others. The light
 * follows the in-game time. One animation loop moves everyone by writing transforms directly.
 * The map opens fitted to the frame (the whole valley at once); Close-up shows it full size to
 * drag around. The choice is remembered; phones start in close-up.
 */

type Kind = 'water' | 'ice' | 'fire' | 'rock' | 'desert' | 'forest' | 'ghost' | 'sky' | 'grass';

interface Resident {
  key: string; id: number; name: string; kind: Kind; encounters: number;
  caughtAt: string; location: string; season: string; nickname: string; gender: string;
}

interface Walker {
  x: number; y: number; tx: number; ty: number;
  speed: number; pauseUntil: number; facing: 1 | -1; phase: number; moving: boolean;
}

/** The valley, in map pixels (32 px cells). Grids are rows of 0/1, one character per cell corner. */
const W = REGION.w, H = REGION.h, CELL = REGION.cell;
type Grid = string[];
const HOMES = REGION.homes as Record<Kind, Grid>;
const ROAMS = REGION.roam as Record<Kind, Grid>;
const inGrid = (g: Grid, x: number, y: number) => g[Math.round(y / CELL)]?.[Math.round(x / CELL)] === '1';
const cellsOf = (g: Grid) => g.flatMap((row, r) => [...row].flatMap((v, c) => (v === '1' ? [[c * CELL, r * CELL] as [number, number]] : [])));
const KINDS: Kind[] = ['water', 'ice', 'fire', 'rock', 'desert', 'forest', 'ghost', 'sky', 'grass'];
const HOME_CELLS = Object.fromEntries(KINDS.map((k) => [k, cellsOf(HOMES[k])])) as Record<Kind, [number, number][]>;
const ROAM_CELLS = Object.fromEntries(KINDS.map((k) => [k, cellsOf(ROAMS[k])])) as Record<Kind, [number, number][]>;
/** Height above the ground flyers and ghosts hover at. */
const LIFT: Record<Kind, number> = { water: 0, ice: 0, fire: 0, rock: 0, desert: 0, forest: 0, grass: 0, sky: 56, ghost: 12 };
/** Where the view opens: your house. */
const START = REGION.start as [number, number];
const ASSETS = `${import.meta.env.BASE_URL}region/`;

type Zoom = 'fit' | 'close';
const ZOOM_KEY = 'shinies-map-zoom';
function savedZoom(): Zoom {
  try {
    const z = localStorage.getItem(ZOOM_KEY);
    if (z === 'fit' || z === 'close') return z;
  } catch { /* storage can be unavailable */ }
  return typeof window !== 'undefined' && window.innerWidth < 700 ? 'close' : 'fit';
}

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

/**
 * Ghosts in the blue grove, water types in the river, pond and sea (Gyarados too), ice types in
 * the snow, fire types on the volcano, flyers in the air, rock and steel types in the foothills
 * around the volcano, ground types in the desert, grass, bug and poison types along the forest
 * edges, the rest in the meadows.
 */
export const kindOf = (types: string[]): Kind =>
  types.includes('Ghost') ? 'ghost' : types.includes('Water') ? 'water' : types.includes('Ice') ? 'ice'
    : types.includes('Fire') ? 'fire' : types.includes('Flying') ? 'sky'
      : types.some((t) => t === 'Rock' || t === 'Steel') ? 'rock' : types.includes('Ground') ? 'desert'
        : types.some((t) => t === 'Grass' || t === 'Bug' || t === 'Poison') ? 'forest' : 'grass';

/** A random spot this kind may go to: its home, or (roaming) a little around it, on ground it can be on. */
function spot(kind: Kind, r: () => number, roam: boolean): [number, number] {
  const cells = (roam ? ROAM_CELLS : HOME_CELLS)[kind];
  const grid = roam ? ROAMS[kind] : HOMES[kind];
  if (cells.length === 0) return START;
  const [cx, cy] = cells[Math.floor(r() * cells.length)];
  const x = cx + (r() - 0.5) * CELL, y = cy + (r() - 0.5) * CELL;
  return inGrid(grid, x, y) ? [x, y] : [cx, cy];
}

/** Whether a straight walk stays on ground this kind can be on (no walking across the river). */
function clear(kind: Kind, x0: number, y0: number, x1: number, y1: number) {
  const g = ROAMS[kind];
  const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (CELL / 2));
  for (let i = 1; i <= n; i++) if (!inGrid(g, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n)) return false;
  return true;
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

const SPEED: Record<Kind, [number, number]> = { grass: [26, 44], forest: [22, 36], desert: [22, 36], rock: [16, 28], fire: [16, 28], ice: [22, 34], sky: [36, 54], water: [14, 24], ghost: [12, 20] };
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
      <h1 className="h2">Shiny Valley <span className="title-count">· {residents.length} {residents.length === 1 ? 'Shiny' : 'Shinies'}</span></h1>
      {residents.length === 0
        ? <div className="panel"><p className="muted" style={{ margin: 0 }}>Nobody lives here yet. Your first shiny moves in when you log it.</p></div>
        : <Region residents={residents} season={now.season} period={now.period} />}
    </div>
  );
}

function Region({ residents, season, period }: { residents: Resident[]; season: Season; period: Period }) {
  const scroller = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const walkers = useRef(new Map<string, Walker>());
  const [hover, setHover] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  hoverRef.current = hover;
  /** Which way the hover box opens, picked when it opens so it stays on the map. */
  const [tipAt, setTipAt] = useState<{ x: 'left' | 'mid' | 'right'; y: 'above' | 'below' }>({ x: 'mid', y: 'above' });
  const lastPointer = useRef<string>('mouse');
  /** Whether this shiny's box was already open when the finger went down (focus opens it too). */
  const wasOpen = useRef(false);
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

  // Whole map or close-up. Fitted, the map is scaled to the frame's width (or the window's height).
  const [zoom, setZoomState] = useState<Zoom>(savedZoom);
  const setZoom = (z: Zoom) => { setZoomState(z); try { localStorage.setItem(ZOOM_KEY, z); } catch { /* ignore */ } };
  const frame = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0.7);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    // Fill the frame's width exactly (the 3 px border on each side aside), so there's no gap at the sides.
    const measure = () => setFit(Math.min(1, (el.clientWidth - 6) / W));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fitted = zoom === 'fit' && fit < 1;
  const scale = fitted ? fit : 1;

  // In close-up, open on the house.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || fitted) return;
    el.scrollLeft = START[0] - el.clientWidth / 2;
    el.scrollTop = START[1] - el.clientHeight / 2;
  }, [fitted]);

  // Drag the map with the mouse (touch scrolls natively).
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (fitted || e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = scroller.current!;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const g = drag.current;
    if (!g) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    if (!g.moved) { g.moved = true; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('is-dragging'); }
    const el = scroller.current!;
    el.scrollLeft = g.left - dx; el.scrollTop = g.top - dy;
  };
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    const g = drag.current;
    drag.current = null;
    e.currentTarget.classList.remove('is-dragging');
    // A drag shouldn't count as a click on whoever is under the pointer.
    if (g?.moved) {
      const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
    }
  };

  useEffect(() => {
    const kinds = new Map(residents.map((r) => [r.key, r.kind]));
    const rand = rng(Date.now());
    let raf = 0;
    let last = performance.now();

    const draw = (t: number) => {
      for (const [key, wk] of walkers.current) {
        const node = nodes.current.get(key);
        const kind = kinds.get(key);
        if (!node || !kind) continue;
        let bob = 0;
        if (kind === 'sky') bob = Math.sin(t * 1.6 + wk.phase) * 6;
        else if (kind === 'ghost') bob = Math.sin(t * 1.1 + wk.phase) * 7;
        else if (kind === 'water') bob = Math.sin(t * 2.2 + wk.phase) * 1.2;
        else bob = wk.moving ? Math.abs(Math.sin(t * 9 + wk.phase)) * 3 : Math.sin(t * 2 + wk.phase) * 0.6;
        node.style.transform = `translate(${wk.x.toFixed(1)}px, ${(wk.y - LIFT[kind] - bob).toFixed(1)}px) translate(-50%, -100%)`;
        // Drawn in front of whatever stands behind them; flyers above everything, ghosts drift over the grove.
        node.style.zIndex = String((kind === 'sky' ? 2000 : kind === 'ghost' ? 60 : 0) + Math.round(wk.y));
        node.dataset.facing = wk.facing === 1 ? 'right' : 'left';
        // Ghosts fade in and out (the sprite only, so their hover box stays solid).
        if (kind === 'ghost') node.style.setProperty('--ghost', (0.74 + Math.sin(t * 0.9 + wk.phase) * 0.14).toFixed(2));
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
          for (let i = 0; i < 6; i++) {
            const [nx, ny] = roomiest(kind, rand, rand() < 0.3, others);
            const tx = wk.x + (nx - wk.x) * 0.55, ty = wk.y + (ny - wk.y) * 0.55;
            if (clear(kind, wk.x, wk.y, tx, ty)) { wk.tx = tx; wk.ty = ty; break; }
          }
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
    return () => cancelAnimationFrame(raf);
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

  /** Show someone's hover box, opening it toward the middle of the map so it never gets cut off. */
  const tip = (r: Resident) => {
    const wk = walkers.current.get(r.key);
    if (wk) {
      const room = 190 / scale; // about half the box's width, in map pixels
      setTipAt({ x: wk.x < room ? 'left' : wk.x > W - room ? 'right' : 'mid', y: wk.y - LIFT[r.kind] < 150 ? 'below' : 'above' });
    }
    setHover(r.key);
  };
  const open = (r: Resident) => { window.location.hash = href.species(r.id); };
  /** Scroll a resident into view (for the keyboard); on the whole map everyone is already in view. */
  const show = (r: Resident) => {
    const el = scroller.current, wk = walkers.current.get(r.key);
    if (!fitted && el && wk) el.scrollTo({ left: wk.x - el.clientWidth / 2, top: wk.y - el.clientHeight / 2, behavior: reduced ? 'auto' : 'smooth' });
  };

  return (
    <div className="route-wrap">
      <div ref={frame} className="region-frame">
      <div ref={scroller} className={`region-scroll${fitted ? ' region-scroll--fit' : ''}`} tabIndex={0}
        aria-label={fitted ? 'Region map, whole valley.' : 'Region map. Drag or scroll to look around.'}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="region-sizer" style={{ width: W * scale, height: H * scale }}>
        <div className={`route region route--${season.toLowerCase()} route--${period.toLowerCase()}`}
          style={{ width: W, height: H, transform: fitted ? `scale(${scale})` : undefined }} onPointerLeave={() => setHover(null)}
          onClick={(e) => { if (!(e.target as HTMLElement).closest('.resident')) setHover(null); }}>
          <img className="region-ground" src={`${ASSETS}${reduced ? 'ground-still' : 'ground'}.webp`} width={W} height={H} alt="" draggable={false} />
          {REGION.objects.map(([name, x, y, w, h], i) => (
            <img key={i} className="region-obj" src={`${ASSETS}obj/${name}.png`} width={w as number} height={h as number} alt="" draggable={false}
              style={{ left: (x as number) - (w as number) / 2, top: (y as number) - (h as number), zIndex: y as number }} />
          ))}
          <Particles season={season} period={period} reduced={reduced} />
          {residents.map((r) => (
            <div
              key={r.key}
              ref={(n) => { if (n) nodes.current.set(r.key, n); else nodes.current.delete(r.key); }}
              className={`resident resident--${r.kind}${hover === r.key ? ' is-hover' : ''}`}
              onPointerDown={(e) => { lastPointer.current = e.pointerType; wasOpen.current = hoverRef.current === r.key; }}
              onPointerEnter={(e) => { if (e.pointerType !== 'touch') tip(r); }}
              onPointerLeave={(e) => { if (e.pointerType !== 'touch') setHover((h) => (h === r.key ? null : h)); }}
              // A tap shows the box first; a second tap (or any click) opens the page.
              onClick={() => { if (lastPointer.current === 'touch' && !wasOpen.current) tip(r); else open(r); }}
              onFocus={() => { tip(r); show(r); }}
              onBlur={() => setHover((h) => (h === r.key ? null : h))}
              role="link"
              tabIndex={0}
              aria-label={`${r.nickname ? `${r.nickname} the ` : ''}${r.name}, ${formatCount(r.encounters)} encounters`}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(r); } }}
            >
              {r.kind === 'water' ? <span className="resident-ripple" />
                : r.kind === 'sky' ? <span className="resident-shadow resident-shadow--far" />
                  : r.kind !== 'ghost' && <span className="resident-shadow" />}
              <ResidentSprite id={r.id} name={r.name} />
              {sparkle?.key === r.key && <span key={sparkle.n} className="resident-sparkle" aria-hidden="true"><i /><i /><i /></span>}
              {hover === r.key && (
                <span className={`resident-tip resident-tip--${tipAt.x} resident-tip--${tipAt.y}`} role="tooltip"
                  style={{ '--tip-scale': (1 / scale).toFixed(3) } as CSSProperties}>
                  <b>{(r.nickname || r.name).toUpperCase()}{GENDER_SYMBOL[r.gender] ? <span className={`gender gender--${r.gender}`}> {GENDER_SYMBOL[r.gender]}</span> : null} <span className="route-star">★</span>{r.nickname && <span className="route-species"> {r.name}</span>}</b>
                  <span>{[r.location, r.season].filter(Boolean).join(' · ')}</span>
                  <span>{[`${formatCount(r.encounters)} encounters`, shortDate(r.caughtAt)].filter(Boolean).join(' · ')}</span>
                </span>
              )}
            </div>
          ))}
          <div className="route-tint" aria-hidden="true" />
        </div>
        </div>
      </div>
      {fit < 1 && (
        <button type="button" className="region-zoom" onClick={() => setZoom(fitted ? 'close' : 'fit')} aria-pressed={!fitted}>
          {fitted ? '+ Close-up' : '− Whole map'}
        </button>
      )}
      </div>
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
    return Array.from({ length: 48 }, () => ({ left: r() * 100, top: r() * 100, delay: -r() * 14, dur: 12 + r() * 10, size: 3 + r() * 4, drift: (r() - 0.5) * 60 }));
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
