import { hordeSpots, type Game } from './game';
import { SEASONS, TIMES, type HordeRow, type Season, type Share } from './types';

/**
 * The seasonal plan and the "Hunt next" list.
 *
 * Every 5x horde × season × time of day gets one score:
 *   each goal's share × its tier weight (SS 13, S 8, A 5, B 2, C 1), minus the share that isn't a goal
 *   at all (filler or a species you already have), at the weight of a B goal. Where an SS goal is in
 *   the horde, duplicates cost nothing: you'd take dupes to get it. Filler still costs.
 * So two A goals at 50/50 (5) beat a solo B (2), an S at 50% with filler (3) beats a solo B too,
 * a B at 50% with filler scores 0 and a goal at 20% with 80% filler scores 0 or less: not worth
 * the time, never listed.
 * Scarcity: a goal's points get +15% / +10% / +5% when you can only get it at this share or
 * better in 1 / 2 / 3 seasons (nothing when it's there all year).
 * A goal that also comes in a split with another wanted goal somewhere (both at 40%+, any season)
 * costs a quarter of its weight in every other spot: hunt the split instead and get both.
 * When scores tie, the spot where one goal has the most of the horde wins (finishes a goal
 * sooner), then a goal's best spot that leaves after this season, then fewer duplicates.
 *
 * `caught` holds the family ids of everything you've caught, kept or not: a sold shiny still
 * counts, since the goal is shinies you want, not Pokeyen.
 */

export interface PlanGoal { species: string; priority: string }

export interface PlanCard {
  name: string;
  id: number;
  priority: string;
  /** This goal's share of each horde, counting its whole line (e.g. Trapinch for Flygon). */
  share: number;
  row: HordeRow;
  /** Times of day the share and horde hold, e.g. ['Night']. */
  times: string[];
  /** Earlier stages you actually meet, when not the goal itself. */
  via: string[];
  /** Other open goals in the same horde. */
  partners: string[];
  /** Everything else in the horde, biggest first. `caught` = its line is already in your log. */
  others: { name: string; share: number; caught: boolean }[];
  /** The plan hunts this goal here. */
  planned: boolean;
  /** Seasons this goal has any 5x horde. */
  seasons: Season[];
  /** Seasons its best share happens in, and that share. */
  peak: Season[];
  best: number;
}

export type Plan = Record<Season, PlanCard[]>;

export const TIER_WEIGHT: Record<string, number> = { ss: 13, s: 8, a: 5, b: 2, c: 1 };
/** Tiers whose rare targets hold their partners. */
const HOLDING = ['ss', 's', 'a'];
/** What each whole horde of filler or duplicates costs, in tier weight (same as a B). */
export const WASTE_WEIGHT = 2;
/** Share both goals need for a spot to count as a split. */
export const SPLIT_MIN = 40;
/** Bonus on a goal's points by how many seasons have it at this share or better: 1 season +15%, 2 +10%, 3 +5%. */
export const SEASON_BONUS: Record<number, number> = { 1: 0.15, 2: 0.1, 3: 0.05, 4: 0 };
/** A goal is a rare target when it's never more than this share of a 5x horde. */
export const RARE_MAX = 30;
/** How much better another season must be to say "Better in …". */
export const BETTER_BY = 0.5;
/** Part of a goal's weight it loses in a spot when a split with another wanted goal exists elsewhere. */
export const SHADOW_COST = 0.25;
const ORDER: Record<string, number> = { ss: -1, s: 0, a: 1, b: 2, c: 3 };

/** A split elsewhere that pairs this goal with a higher-tier goal. */
export interface Shadow { partner: string; partnerTier: string; season: Season; area: string; region: string; cost: number }

interface Target { name: string; id: number; priority: string; line: Set<number> }
interface Slot {
  key: string; row: HordeRow; season: Season; time: number; comp: Share[]; shares: Map<string, number>;
  /** Share that's filler you already have. */
  dupes: number;
  /** Share that's any goal. */
  goal: number;
  /** Biggest single goal's share. */
  top: number;
  /** Goals here that lose points because a better split for them exists elsewhere. */
  shadows: Map<string, Shadow>;
  /** Partners held for rare targets that aren't in this horde, and how much (pressure 0–1) is held. */
  held: Map<string, { for: string[]; pressure: number }>;
  score: number;
}

const compKey = (comp: Share[]) => comp.map(([id, p]) => `${id}:${p}`).join(',');
const round2 = (n: number) => Math.round(n * 100) / 100;

function prepare(game: Game, goals: PlanGoal[], caught: ReadonlySet<number>) {
  const targets: Target[] = [];
  for (const g of goals) {
    const sp = game.byName.get(g.species);
    if (!sp) continue;
    // The whole family counts: a shiny Golduck breeds down into a Psyduck.
    const line = new Set(game.family(sp.id).map((f) => f.id));
    targets.push({ name: sp.name, id: sp.id, priority: g.priority, line });
  }
  const byName = new Map(targets.map((t) => [t.name, t]));
  // A species that leads to more than one goal (Ralts: Gardevoir or Gallade) is worth its best one.
  const idWeight = new Map<number, number>();
  for (const t of targets) for (const id of t.line) idWeight.set(id, Math.max(idWeight.get(id) ?? 0, TIER_WEIGHT[t.priority] ?? 1));
  const inLine = (id: number) => idWeight.has(id);
  const isCaught = (id: number) => caught.has(game.byId.get(id)?.family ?? id);

  // Every 5x horde that holds at least one goal, once each, split into season × time slots.
  const rows = new Map<string, HordeRow>();
  for (const t of targets) {
    for (const id of t.line) {
      for (const row of game.byId.get(id)?.hordes ?? []) {
        if (row.size !== 5) continue;
        rows.set(`${row.region}|${row.area}|${row.type}|${row.seasons.join()}|${JSON.stringify(row.split)}`, row);
      }
    }
  }
  const slots: Slot[] = [];
  for (const [key, row] of rows) {
    for (const season of row.seasons) {
      row.split.forEach((comp, time) => {
        const shares = new Map<string, number>();
        for (const t of targets) {
          const v = comp.reduce((sum, [id, p]) => sum + (t.line.has(id) ? p : 0), 0);
          if (v > 0) shares.set(t.name, v);
        }
        if (!shares.size) return;
        slots.push({ key, row, season, time, comp, shares, dupes: 0, goal: 0, top: Math.max(...shares.values()), score: 0, shadows: new Map(), held: new Map() });
      });
    }
  }

  // Rare targets: goals never more than RARE_MAX% of a 5x horde. Every other goal that shares
  // a horde with one is a partner that can catch one of its phases ("a life"). A rare target
  // needs about 100/best − 1 phases, so its pressure = expected phases ÷ lives (max 1).
  // Away from its rare targets a partner keeps only (1 − pressure) of its points; the rest of
  // its share counts as waste. Beside its rare target it counts in full.
  const bestShare = new Map<string, number>();
  for (const sl of slots) for (const [n, v] of sl.shares) bestShare.set(n, Math.max(bestShare.get(n) ?? 0, v));
  const rare = new Set([...bestShare].filter(([, b]) => b <= RARE_MAX).map(([n]) => n));
  const partnersOf = new Map<string, Set<string>>();
  for (const sl of slots) for (const r of sl.shares.keys()) {
    if (!rare.has(r)) continue;
    const set = partnersOf.get(r) ?? new Set<string>();
    for (const g of sl.shares.keys()) if (g !== r) set.add(g);
    partnersOf.set(r, set);
  }
  const pressureOf = (r: string) => {
    const lives = partnersOf.get(r)?.size ?? 0;
    return lives ? Math.min(1, (100 / bestShare.get(r)! - 1) / lives) : 1;
  };
  // Only SS, S and A rare targets hold partners. B and C ones are a bonus: take them if they show up.
  const holds = (r: string) => rare.has(r) && HOLDING.includes(byName.get(r)!.priority);
  const heldFor = new Map<string, Set<string>>();
  for (const [r, ps] of partnersOf) {
    if (!holds(r)) continue;
    for (const g of ps) {
      if (rare.has(g)) continue; // a rare target is never held for another
      const set = heldFor.get(g) ?? new Set<string>();
      set.add(r);
      heldFor.set(g, set);
    }
  }
  /** How much of `g` is held here: the highest pressure among its rare targets, 0 if one of them is in this horde. */
  const heldHere = (sl: Slot, g: string) => {
    const rs = heldFor.get(g);
    if (!rs || [...rs].some((r) => sl.shares.has(r))) return 0;
    return Math.max(...[...rs].map(pressureOf));
  };
  const leadOf = (id: number) => {
    let lead: Target | null = null;
    for (const t of targets) if (t.line.has(id) && (!lead || (TIER_WEIGHT[t.priority] ?? 1) > (TIER_WEIGHT[lead.priority] ?? 1))) lead = t;
    return lead;
  };

  for (const sl of slots) {
    let gain = 0, goal = 0, dupes = 0;
    for (const [id, p] of sl.comp) {
      const lead = leadOf(id);
      const h = lead ? heldHere(sl, lead.name) : 0;
      if (h > 0) sl.held.set(lead!.name, { for: [...heldFor.get(lead!.name)!], pressure: round2(h) });
      const w = idWeight.get(id);
      if (w) { gain += (p / 100) * w * (1 - h); goal += p * (1 - h); } else if (isCaught(id)) dupes += p;
    }
    sl.goal = goal;
    sl.dupes = dupes;
    const ss = [...sl.shares.keys()].some((n) => byName.get(n)!.priority === 'ss');
    sl.score = round2(gain - WASTE_WEIGHT * (100 - goal - (ss ? dupes : 0)) / 100);
  }

  // Each goal's best share per season.
  const bySeason = new Map<string, Record<Season, number>>();
  for (const s of slots) {
    for (const [n, v] of s.shares) {
      const r = bySeason.get(n) ?? { Spring: 0, Summer: 0, Autumn: 0, Winter: 0 };
      r[s.season] = Math.max(r[s.season], v);
      bySeason.set(n, r);
    }
  }

  // Scarcer is worth a bit more: a goal you can only get at this share (or better) in fewer
  // seasons earns a bonus on its points here. A species that leads to two goals counts once.
  // Only for spots already worth the time: a bonus never rescues a mostly-filler horde.
  for (const slot of slots) {
    if (slot.score <= 0) continue;
    let add = 0;
    for (const [id, p] of slot.comp) {
      const lead = leadOf(id);
      if (!lead) continue;
      const keep = 1 - (slot.held.get(lead.name)?.pressure ?? 0);
      const v = slot.shares.get(lead.name)!;
      const seasonsAtLeast = SEASONS.filter((se) => bySeason.get(lead!.name)![se] >= v).length;
      add += (p / 100) * (TIER_WEIGHT[lead.priority] ?? 1) * keep * (SEASON_BONUS[seasonsAtLeast] ?? 0);
    }
    if (add) slot.score = round2(slot.score + add);
  }

  // Splits: a goal at SPLIT_MIN%+ next to another wanted goal at SPLIT_MIN%+, any tier.
  // Keep the best-scoring one per goal; its solo and other spots pay SHADOW_COST.
  const weightOf = (n: string) => TIER_WEIGHT[byName.get(n)!.priority] ?? 1;
  const higherPartner = (slot: Slot, n: string) => {
    if ((slot.shares.get(n) ?? 0) < SPLIT_MIN) return null;
    let top: string | null = null;
    for (const [m, v] of slot.shares) {
      if (m === n || v < SPLIT_MIN) continue;
      if (!top || weightOf(m) > weightOf(top)) top = m;
    }
    return top;
  };
  const bestSplit = new Map<string, { slot: Slot; partner: string }>();
  for (const slot of slots) {
    for (const n of slot.shares.keys()) {
      const partner = higherPartner(slot, n);
      if (!partner) continue;
      const cur = bestSplit.get(n);
      if (!cur || slot.score > cur.slot.score) bestSplit.set(n, { slot, partner });
    }
  }
  // Every other spot with that goal pays for it.
  for (const slot of slots) {
    let cost = 0;
    for (const n of slot.shares.keys()) {
      const split = bestSplit.get(n);
      // Next to its own rare target, a partner is doing its job: no penalty there.
      const besideRare = [...(heldFor.get(n) ?? [])].some((r) => slot.shares.has(r));
      if (!split || higherPartner(slot, n) || slot.held.has(n) || besideRare) continue;
      const c = round2(SHADOW_COST * weightOf(n));
      cost += c;
      slot.shadows.set(n, { partner: split.partner, partnerTier: byName.get(split.partner)!.priority, season: split.slot.season, area: split.slot.row.area, region: split.slot.row.region, cost: c });
    }
    if (cost) slot.score = round2(slot.score - cost);
  }

  const at = new Map(slots.map((s) => [`${s.key}|${s.season}|${s.time}`, s]));
  const slotAt = (key: string, season: Season, time: number) => at.get(`${key}|${season}|${time}`);

  const best = (n: string) => Math.max(...Object.values(bySeason.get(n)!));
  const peakOf = (n: string) => SEASONS.filter((s) => bySeason.get(n)![s] === best(n));
  const seasonsOf = (n: string) => SEASONS.filter((s) => bySeason.get(n)![s] > 0);
  /** This is the goal's best share, and next season it's gone. */
  const closing = (n: string, season: Season, v: number) => v === best(n) && bySeason.get(n)![nextSeason(season)] < v;

  const sameCache = new Map<Slot, string[]>();
  const sameComp = (s: Slot) => {
    let v = sameCache.get(s);
    if (!v) { const k = compKey(s.comp); v = TIMES.filter((_, i) => compKey(s.row.split[i]) === k); sameCache.set(s, v); }
    return v;
  };

  return { targets, byName, inLine, isCaught, slots, slotAt, bySeason, best, peakOf, seasonsOf, closing, sameComp, rare, heldFor, bestShare };
}

const nextSeason = (s: Season) => SEASONS[(SEASONS.indexOf(s) + 1) % SEASONS.length];

export function buildPlan(game: Game, goals: PlanGoal[], caught: ReadonlySet<number> = new Set()): Plan {
  const { targets, byName, inLine, isCaught, slots, slotAt, bySeason, best, peakOf, seasonsOf, sameComp } = prepare(game, goals, caught);

  // Greedy picks until every goal with a 5x horde has a spot.
  const open = new Set([...bySeason.keys()]);
  const picked = new Map<string, { slot: Slot }>();
  const load: Record<Season, number> = { Spring: 0, Summer: 0, Autumn: 0, Winter: 0 };
  while (open.size) {
    let top: { slot: Slot; cover: string[]; rank: number[] } | null = null;
    for (const slot of slots) {
      const mine = [...slot.shares].filter(([n]) => open.has(n));
      if (!mine.length) continue;
      const e = mine.reduce((sum, [, v]) => sum + v, 0);
      const cover = mine.filter(([n, v]) => v >= 0.75 * best(n) || (v >= 40 && e >= 90)).map(([n]) => n);
      if (!cover.length) continue;
      const rank = [
        -slot.score,
        -slot.top,
        Math.min(...cover.map((n) => seasonsOf(n).length)),
        slot.dupes,
        load[slot.season],
        -sameComp(slot).length,
      ];
      if (!top || less(rank, top.rank) || (equal(rank, top.rank) && tieKey(slot) < tieKey(top.slot))) top = { slot, cover, rank };
    }
    if (!top) break;
    for (const n of top.cover) { picked.set(n, { slot: top.slot }); open.delete(n); }
    load[top.slot.season]++;
  }

  const card = (t: Target, slot: Slot, times: string[], planned: boolean): PlanCard => {
    const via = new Set<string>();
    const others: PlanCard['others'] = [];
    for (const [id, p] of slot.comp) {
      if (t.line.has(id)) { if (id !== t.id) via.add(game.name(id)); } else others.push({ name: game.name(id), share: p, caught: !inLine(id) && isCaught(id) });
    }
    return {
      name: t.name, id: t.id, priority: t.priority, share: slot.shares.get(t.name)!, row: slot.row, times,
      via: [...via], partners: sortByTier([...slot.shares.keys()].filter((n) => n !== t.name), byName),
      others: others.sort((a, b) => b.share - a.share), planned,
      seasons: seasonsOf(t.name), peak: peakOf(t.name), best: best(t.name),
    };
  };

  const plan = {} as Plan;
  for (const season of SEASONS) {
    const cards: PlanCard[] = [];
    for (const t of targets) {
      const pick = picked.get(t.name);
      if (pick && pick.slot.season === season) { cards.push(card(t, pick.slot, sameComp(pick.slot), true)); continue; }
      // Best spot this season: biggest share, then the better horde overall, then fewer duplicates, then more of the day.
      let top: { slot: Slot; times: string[]; rank: number[] } | null = null;
      for (const slot of slots) {
        if (slot.season !== season || !slot.shares.has(t.name)) continue;
        const v = slot.shares.get(t.name)!;
        const times = TIMES.filter((_, i) => slotAt(slot.key, season, i)?.shares.get(t.name) === v);
        const rank = [-v, -slot.score, slot.dupes, -times.length];
        if (!top || less(rank, top.rank) || (equal(rank, top.rank) && tieKey(slot) < tieKey(top.slot))) top = { slot, times, rank };
      }
      if (top) {
        // Show the first matching time's horde; list only the times that horde holds.
        const first = slotAt(top.slot.key, season, TIMES.indexOf(top.times[0] as (typeof TIMES)[number]))!;
        const times = top.times.filter((tm) => compKey(first.row.split[TIMES.indexOf(tm as (typeof TIMES)[number])]) === compKey(first.comp));
        cards.push(card(t, first, times, false));
      }
    }
    plan[season] = cards.sort((a, b) => (ORDER[a.priority] ?? 2) - (ORDER[b.priority] ?? 2) || a.name.localeCompare(b.name));
  }
  return plan;
}

export interface HuntGoal {
  name: string; id: number; priority: string; share: number;
  /** Earlier stages you meet there. */
  via: string[];
  /** Seasons its best share happens in, and that share. */
  peak: Season[]; best: number;
  /** This is its best spot and that spot is gone next season. */
  closing: boolean;
  /** Lost points here because a split with a higher tier exists elsewhere. */
  shadow: Shadow | null;
  /** A rare target (never more than RARE_MAX% of a 5x horde). */
  rare: boolean;
  /** Held for these rare targets in this horde... */
  heldFor: string[];
  /** ...this much of it (0–1): that part of its points counts as waste here. */
  pressure: number;
}

export interface HuntPick {
  row: HordeRow;
  season: Season;
  times: string[];
  score: number;
  goals: HuntGoal[];
  /** The rest of the horde. `caught` = a duplicate. */
  others: { name: string; share: number; caught: boolean }[];
  /** Other places with the exact same horde. */
  alsoAt: { area: string; region: string; type: string }[];
  /** The lead goal has a better-scoring spot in another season than anywhere this season. */
  betterIn: { season: Season; score: number } | null;
}

/** The best 5x hordes to hunt in one season, best first. Only spots worth the time (score above 0). */
export function huntList(game: Game, goals: PlanGoal[], caught: ReadonlySet<number>, season: Season, limit = 8): HuntPick[] {
  const ctx = prepare(game, goals, caught);
  const { byName, inLine, isCaught, slots, peakOf, best, closing, sameComp } = ctx;


  // Each goal's best score in each season, for "better in another season".
  const bestScore = new Map<string, Record<Season, number>>();
  for (const sl of slots) for (const n of sl.shares.keys()) {
    const r = bestScore.get(n) ?? { Spring: -Infinity, Summer: -Infinity, Autumn: -Infinity, Winter: -Infinity };
    r[sl.season] = Math.max(r[sl.season], sl.score);
    bestScore.set(n, r);
  }

  const cands: { slot: Slot; times: string[]; closing: number }[] = [];
  for (const slot of slots) {
    if (slot.season !== season || slot.score <= 0) continue;
    const c = [...slot.shares].filter(([n, v]) => closing(n, season, v)).length;
    cands.push({ slot, times: sameComp(slot), closing: c });
  }
  const rank = (x: (typeof cands)[number]) => [-x.slot.score, -x.slot.top, -x.closing, x.slot.dupes, -x.times.length];
  cands.sort((a, b) => cmp(rank(a), rank(b)) || tieKey(a.slot).localeCompare(tieKey(b.slot)));

  // One entry per place (its best time of day), and places with the same mix of goals and
  // filler collapse into one entry.
  const picks: HuntPick[] = [];
  const usedPlace = new Set<string>();
  const byMix = new Map<string, HuntPick>();
  for (const { slot, times } of cands) {
    const place = `${slot.row.region}|${slot.row.area}|${slot.row.type}`;
    if (usedPlace.has(place)) continue;
    usedPlace.add(place);
    const others: HuntPick['others'] = [];
    for (const [id, p] of slot.comp) if (!inLine(id)) others.push({ name: game.name(id), share: p, caught: isCaught(id) });
    others.sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
    const mix = [...slot.shares].sort().map(([n, v]) => `${n}:${v}`).join(',') + '|' + others.map((o) => `${o.name}:${o.share}`).join(',');
    const same = byMix.get(mix);
    if (same) { same.alsoAt.push({ area: slot.row.area, region: slot.row.region, type: slot.row.type }); continue; }
    if (picks.length >= limit) continue;
    const goalsHere: HuntGoal[] = [];
    for (const n of sortByTier([...slot.shares.keys()], byName)) {
      const t = byName.get(n)!;
      const via = new Set<string>();
      for (const [id] of slot.comp) if (t.line.has(id) && id !== t.id) via.add(game.name(id));
      const v = slot.shares.get(n)!;
      goalsHere.push({ name: n, id: t.id, priority: t.priority, share: v, via: [...via], peak: peakOf(n), best: best(n), closing: closing(n, season, v), shadow: slot.shadows.get(n) ?? null, rare: ctx.rare.has(n), heldFor: slot.held.get(n)?.for ?? [], pressure: slot.held.get(n)?.pressure ?? 0 });
    }
    // Is the lead goal (highest tier, then share) hunted better in another season than in any spot this one?
    const lead = [...goalsHere].sort((a, b) => (TIER_WEIGHT[b.priority] ?? 1) - (TIER_WEIGHT[a.priority] ?? 1) || b.share - a.share)[0];
    const sc = bestScore.get(lead.name)!;
    let betterIn: HuntPick['betterIn'] = null;
    for (const s of SEASONS) if (s !== season && sc[s] >= sc[season] + BETTER_BY && (!betterIn || sc[s] > betterIn.score)) betterIn = { season: s, score: sc[s] };
    const pick: HuntPick = { row: slot.row, season, times, score: slot.score, goals: goalsHere, others, alsoAt: [], betterIn };
    picks.push(pick);
    byMix.set(mix, pick);
  }
  return picks;
}

const tieKey = (s: Slot) => `${s.row.area}|${s.row.region}|${s.row.type}|${s.season}|${s.time}`;
function less(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
const equal = (a: number[], b: number[]) => a.every((v, i) => v === b[i]);
const cmp = (a: number[], b: number[]) => (less(a, b) ? -1 : less(b, a) ? 1 : 0);
const sortByTier = (names: string[], byName: Map<string, Target>) =>
  names.sort((a, b) => (ORDER[byName.get(a)!.priority] ?? 2) - (ORDER[byName.get(b)!.priority] ?? 2) || a.localeCompare(b));

/** Family ids of every shiny in your log that you actually caught (kept, sold or traded; not fled). */
export function caughtFamilies(game: Game, catches: { species: string; status: string }[]): Set<number> {
  const out = new Set<number>();
  for (const c of catches) {
    if (c.status === 'fled') continue;
    const fam = game.byName.get(c.species)?.family;
    if (fam !== undefined) out.add(fam);
  }
  return out;
}

export const timesLabel = (times: string[]) => (times.length === 3 ? 'Any time' : times.join('/'));
const PLACE_TYPE: Record<string, string> = { Water: 'Surf', 'Dark Grass': 'Dark grass', 'Sweet Scent': 'Sweet Scent' };
export const placeType = (type: string) => PLACE_TYPE[type] ?? '';
const SHORT: Record<Season, string> = { Spring: 'Sp', Summer: 'Su', Autumn: 'Au', Winter: 'Wi' };
/** "100% only Au/Wi" when a goal's best share isn't there all year, else ''. */
export const peakLabel = (peak: Season[], best: number) => (peak.length < 4 ? `${best}% only ${peak.map((s) => SHORT[s]).join('/')}` : '');


export interface HuntSpot {
  size: 3 | 5;
  area: string;
  region: string;
  type: string;
  /** Seasons the horde runs. */
  seasons: Season[];
  /** Times of day the share holds. */
  times: string[];
  /** Share of the horde that is this species or an earlier stage. */
  share: number;
  /** Earlier stages you meet there, when not the species itself. */
  via: string[];
}

/**
 * The single best place to hunt a species, for the tile hover card: the 5x horde the Plan page
 * would show with the biggest share (then fewer duplicates, then more of the day, then more
 * seasons), else the best
 * 3x horde of it or an earlier stage. Null when it has no horde at all.
 */
export function bestSpot(game: Game, name: string, caught: ReadonlySet<number> = new Set()): HuntSpot | null {
  const sp = game.byName.get(name);
  if (!sp) return null;
  const plan = buildPlan(game, [{ species: sp.name, priority: 'b' }], caught);
  let top: PlanCard | null = null;
  for (const season of SEASONS) {
    for (const c of plan[season]) {
      const rank = (x: PlanCard) => [-x.share, x.others.reduce((n, o) => n + (o.caught ? o.share : 0), 0), -x.times.length, -x.row.seasons.length];
      if (!top || less(rank(c), rank(top))) top = c;
    }
  }
  if (top) {
    const { area, region, type, seasons } = top.row;
    return { size: 5, area, region, type, seasons, times: top.times, share: top.share, via: top.via };
  }
  const line = game.family(sp.id).filter((f) => game.canBecome(f.id, sp.id));
  const three = line
    .flatMap((f) => hordeSpots(f).filter((s) => s.row.size === 3).map((s) => ({ s, f })))
    .sort((a, b) => b.s.best - a.s.best || b.s.bestTimes.length - a.s.bestTimes.length || b.s.row.seasons.length - a.s.row.seasons.length);
  if (!three.length) return null;
  const { s, f } = three[0];
  const { area, region, type, seasons } = s.row;
  return { size: 3, area, region, type, seasons, times: s.bestTimes, share: s.best, via: f.id === sp.id ? [] : [f.name] };
}

export interface RareTarget {
  name: string; id: number; priority: string;
  /** Its best share of any 5x horde. */
  best: number;
  /** Open goals that share a horde with it: each can absorb one phase. */
  partners: string[];
  /** Shinies you'd expect before it shows up: 100 / best − 1. */
  expected: number;
  /** B or C: doesn't hold its partners, just a bonus if it shows up. */
  bonus: boolean;
  /** Expected phases ÷ lives (max 1): how much of each partner it holds. */
  pressure: number;
}

/** Open rare targets, highest tier first, with their partners ("lives") and expected phases. */
export function rareTargets(game: Game, goals: PlanGoal[], caught: ReadonlySet<number>): RareTarget[] {
  const ctx = prepare(game, goals, caught);
  const out: RareTarget[] = [];
  for (const n of ctx.rare) {
    const t = ctx.byName.get(n)!;
    const partners = new Set<string>();
    for (const sl of ctx.slots) if (sl.shares.has(n)) for (const g of sl.shares.keys()) if (g !== n) partners.add(g);
    const best = ctx.bestShare.get(n)!;
    out.push({ name: n, id: t.id, priority: t.priority, best, partners: sortByTier([...partners], ctx.byName), expected: round2(100 / best - 1), bonus: !HOLDING.includes(t.priority), pressure: partners.size ? round2(Math.min(1, (100 / best - 1) / partners.size)) : 1 });
  }
  return out.sort((a, b) => (ORDER[a.priority] ?? 3) - (ORDER[b.priority] ?? 3) || a.name.localeCompare(b.name));
}

/** Best share a species' line ever has of a 5x horde (0 = no 5x horde). */
export function bestFiveShare(game: Game, id: number): number {
  const line = new Set(game.family(id).map((f) => f.id));
  let best = 0;
  for (const lid of line) for (const row of game.byId.get(lid)?.hordes ?? []) {
    if (row.size !== 5) continue;
    for (const comp of row.split) best = Math.max(best, comp.reduce((sum, [i, p]) => sum + (line.has(i) ? p : 0), 0));
  }
  return best;
}
export const isRareSpecies = (game: Game, id: number) => { const b = bestFiveShare(game, id); return b > 0 && b <= RARE_MAX; };

// ---------- special hunts: goals you can't get from a 5x horde ----------

export interface SpecialSpot {
  area: string;
  region: string;
  /** "Super Rod", "3x horde", "Super Rod · special tile". */
  method: string;
  /** Best rate or horde share this season; null when the data gives none (special tiles). */
  share: number | null;
  times: string[];
  /** The earlier stage you'd actually find there, if not the goal itself. */
  via: string[];
  /** Other open goals you'd find in the same place. */
  with: { name: string; id: number; priority: string; share: number }[];
}

export interface SpecialHunt {
  name: string;
  id: number;
  priority: string;
  kind: 'fishing' | '3x';
  /** Best spot in the chosen season, or null if there's none that season. */
  spot: SpecialSpot | null;
}

/** Tiers worth a slow special hunt. */
export const SPECIAL_TIERS = ['ss', 's'];
const ROD = /Rod|Fishing/;

/**
 * SS and S goals you can only hunt by fishing or in 3x hordes, each with its best spot in a season
 * and the other goals you'd meet there.
 */
export function specialHunts(game: Game, goals: PlanGoal[], caught: ReadonlySet<number>, season: Season): SpecialHunt[] {
  const open = goals.filter((g) => {
    const sp = game.byName.get(g.species);
    return sp && !caught.has(sp.family);
  });
  const line = (name: string) => {
    const sp = game.byName.get(name)!;
    return game.family(sp.id).filter((f) => game.canBecome(f.id, sp.id));
  };
  const out: SpecialHunt[] = [];
  for (const g of open) {
    if (!SPECIAL_TIERS.includes(g.priority)) continue;
    const sp = game.byName.get(g.species)!;
    const kind = game.huntKind(sp);
    if (kind !== 'fishing' && kind !== '3x') continue;
    const members = line(sp.name);
    let spot: SpecialSpot | null = null;

    if (kind === 'fishing') {
      let best: { f: typeof sp; area: string; region: string; type: string; share: number; times: string[] } | null = null;
      for (const f of members) {
        for (const s of f.singles) {
          if (!ROD.test(s.type) || !s.seasons.includes(season)) continue;
          const share = Math.max(...s.rates);
          const times = TIMES.filter((_, i) => s.rates[i] === share);
          if (!best || share > best.share || (share === best.share && times.length > best.times.length)) best = { f, area: s.area, region: s.region, type: s.type, share, times: [...times] };
        }
      }
      if (best) {
        const b = best;
        const others: SpecialSpot['with'] = [];
        for (const o of open) {
          if (o.species === g.species) continue;
          let share = 0;
          for (const f of line(o.species)) for (const s of f.singles) {
            if (s.region === b.region && s.area === b.area && s.type === b.type && s.seasons.includes(season)) share = Math.max(share, ...s.rates);
          }
          if (share > 0) others.push({ name: o.species, id: game.byName.get(o.species)!.id, priority: o.priority, share });
        }
        spot = { area: b.area, region: b.region, method: b.type, share: b.share, times: b.times, via: b.f.id === sp.id ? [] : [b.f.name], with: others.sort((x, y) => y.share - x.share) };
      } else {
        for (const f of members) {
          const r = f.rare.find((x) => ROD.test(x.type) && (!x.seasons.length || x.seasons.includes(season)));
          if (r) { spot = { area: r.area, region: r.region, method: `${r.type} · special tile`, share: null, times: [], via: f.id === sp.id ? [] : [f.name], with: [] }; break; }
        }
      }
    } else {
      const three = members.flatMap((f) => hordeSpots(f, season).filter((s) => s.row.size === 3).map((s) => ({ s, f })))
        .sort((a, b) => b.s.best - a.s.best || b.s.bestTimes.length - a.s.bestTimes.length);
      if (three.length) {
        const { s, f } = three[0];
        const same = (r: HordeRow) => r.region === s.row.region && r.area === s.row.area && r.type === s.row.type && r.size === 3;
        const others: SpecialSpot['with'] = [];
        for (const o of open) {
          if (o.species === g.species) continue;
          const share = Math.max(0, ...line(o.species).flatMap((m) => hordeSpots(m, season).filter((x) => same(x.row)).map((x) => x.best)));
          if (share > 0) others.push({ name: o.species, id: game.byName.get(o.species)!.id, priority: o.priority, share });
        }
        spot = { area: s.row.area, region: s.row.region, method: '3x horde', share: s.best, times: s.bestTimes, via: f.id === sp.id ? [] : [f.name], with: others.sort((x, y) => y.share - x.share) };
      }
    }
    out.push({ name: sp.name, id: sp.id, priority: g.priority, kind, spot });
  }
  return out.sort((a, b) => ORDER[a.priority] - ORDER[b.priority] || (b.spot?.share ?? -1) - (a.spot?.share ?? -1) || a.name.localeCompare(b.name));
}
