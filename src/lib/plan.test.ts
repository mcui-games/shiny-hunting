import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Game } from './game';
import { bestSpot, buildPlan, huntList, isRareSpecies, rareTargets, specialHunts } from './plan';
import { SEASONS, type GameData } from './types';

const game = new Game(JSON.parse(readFileSync(resolvePath(__dirname, '../../public/data/pokemon.json'), 'utf8')) as GameData);

describe('seasonal plan', () => {
  it('pairs two goals in one horde and marks the shared spot as the plan', () => {
    const plan = buildPlan(game, [{ species: 'Drifblim', priority: 's' }, { species: 'Luxray', priority: 'a' }]);
    const drif = plan.Autumn.find((c) => c.name === 'Drifblim')!;
    expect(drif.planned).toBe(true);
    expect(drif.row.area).toBe('Lake Verity');
    expect(drif.times).toEqual(['Night']);
    expect(drif.share).toBe(50);
    expect(drif.partners).toEqual(['Luxray']);
    expect(drif.seasons).toEqual(['Autumn']);
    const lux = plan.Autumn.find((c) => c.name === 'Luxray')!;
    expect(lux.via).toEqual(['Luxio']);
    expect(lux.planned).toBe(true);
    // Drifblim has no 5x horde outside autumn.
    for (const s of SEASONS.filter((x) => x !== 'Autumn')) expect(plan[s].some((c) => c.name === 'Drifblim')).toBe(false);
  });

  it('counts the whole line and lists the rest of the horde', () => {
    const plan = buildPlan(game, [{ species: 'Camerupt', priority: 's' }]);
    const c = plan.Autumn.find((x) => x.name === 'Camerupt')!;
    expect(c.share).toBe(50);
    expect(c.others.length).toBeGreaterThan(0);
    expect(c.others.every((o) => o.name !== 'Numel' && o.name !== 'Camerupt')).toBe(true);
  });

  it('plans each goal exactly once and skips goals with no 5x horde', () => {
    const goals = ['Flygon', 'Sandslash', 'Claydol', 'Wailord', 'Manectric'].map((species) => ({ species, priority: 'b' }));
    const plan = buildPlan(game, goals);
    const planned = SEASONS.flatMap((s) => plan[s].filter((c) => c.planned).map((c) => c.name)).sort();
    expect(planned).toEqual(['Claydol', 'Flygon', 'Manectric', 'Sandslash']);
    expect(SEASONS.some((s) => plan[s].some((c) => c.name === 'Wailord'))).toBe(false);
  });

  it('sorts each season by tier, then name', () => {
    const plan = buildPlan(game, [
      { species: 'Manectric', priority: 'a' }, { species: 'Alakazam', priority: 's' }, { species: 'Psyduck', priority: 'a' },
    ]);
    expect(plan.Winter.map((c) => c.name)).toEqual(['Alakazam', 'Manectric', 'Psyduck']);
  });
});

describe('best spot (tile hover card)', () => {
  it('picks the biggest 5x share, through an earlier stage', () => {
    const s = bestSpot(game, 'Weezing')!;
    expect(s.size).toBe(5);
    expect(s.share).toBe(100);
    expect(s.via).toEqual(['Koffing']);
  });
  it('is null when there is no horde at all', () => {
    expect(bestSpot(game, 'Heatran')).toBeNull();
    expect(bestSpot(game, 'Lapras')).toBeNull();
  });
});

describe('duplicates in the plan', () => {
  // Every 5x horde with Axew or Fraxure is 40% of it; the other 60% is one species.
  const caught = (...names: string[]) => new Set(names.map((n) => game.byName.get(n)!.family));
  it('prefers a horde whose filler you have not caught when shares tie', () => {
    const owned = caught('Boldore', 'Aron', 'Heatmor');
    const plan = buildPlan(game, [{ species: 'Haxorus', priority: 's' }], owned);
    const autumn = plan.Autumn.find((c) => c.name === 'Haxorus')!;
    expect(autumn.row.area).toBe('Victory Road (Outside)');
    expect(autumn.others).toEqual([{ name: 'Vullaby', share: 60, caught: false }]);
    // Summer has only duplicate hordes; it still shows one, flagged as caught.
    const summer = plan.Summer.find((c) => c.name === 'Haxorus')!;
    expect(summer.others.every((o) => o.caught)).toBe(true);
    const pick = SEASONS.flatMap((s) => plan[s]).find((c) => c.planned)!;
    expect(pick.others.some((o) => o.caught)).toBe(false);
  });
  it('never trades goal share for fewer duplicates', () => {
    const plan = buildPlan(game, [{ species: 'Haxorus', priority: 's' }], caught('Woobat', 'Mienfoo', 'Vullaby', 'Boldore', 'Aron', 'Heatmor'));
    for (const s of ['Spring', 'Summer', 'Autumn'] as const) expect(plan[s].find((c) => c.name === 'Haxorus')!.share).toBe(40);
  });
});

describe('hunt next', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  it('ranks a 50/50 of two A goals above a solo B', () => {
    // Seafoam Islands (1F) in summer is Zubat/Golbat 50 / Psyduck/Golduck 50; Flaaffy is 100% on Route 43 in winter.
    const split = huntList(game, [g('Crobat', 'a'), g('Psyduck', 'a')], new Set(), 'Summer', 500).find((p) => p.row.area === 'Seafoam Islands (1F)')!;
    expect(split.goals.map((x) => x.share)).toEqual([50, 50]);
    const [solo] = huntList(game, [g('Ampharos', 'b')], new Set(), 'Winter');
    expect(solo.goals[0].share).toBe(100);
    expect(split.score).toBeGreaterThan(solo.score);
  });
  it('drops a B at 50% with filler (not worth the time) and keeps it solo', () => {
    expect(huntList(game, [g('Ampharos', 'b')], new Set(), 'Spring').length).toBe(0);
    const autumn = huntList(game, [g('Ampharos', 'b')], new Set(), 'Autumn');
    expect(autumn[0].score).toBe(2.2); // 2 × 1.10: 100% only in autumn and winter
    expect(autumn[0].goals[0].via).toEqual(['Flaaffy']);
  });
  it('knows where a goal is at its best: Ampharos is 100% only in autumn and winter', () => {
    const [a] = huntList(game, [g('Ampharos', 'b')], new Set(), 'Autumn');
    expect(a.goals[0].peak).toEqual(['Autumn', 'Winter']);
    const plan = buildPlan(game, [g('Ampharos', 'b')]);
    expect(plan.Spring.find((c) => c.name === 'Ampharos')!.peak).toEqual(['Autumn', 'Winter']);
  });
  it('never suggests a goal that is a small slice of a filler horde (Dragonite)', () => {
    for (const s of SEASONS) expect(huntList(game, [g('Dragonite', 's')], new Set(), s)).toEqual([]);
  });
  it('flags a best spot that is gone next season', () => {
    const [r] = huntList(game, [g('Rapidash', 's')], new Set(), 'Autumn');
    expect(r.score).toBe(8.4); // 8 × 1.05: 100% in three seasons
    expect(r.goals[0].closing).toBe(true);
    expect(huntList(game, [g('Rapidash', 's')], new Set(), 'Summer')[0].goals[0].closing).toBe(false);
  });
  it('lists each place once', () => {
    const list = huntList(game, [g('Rapidash', 's'), g('Psyduck', 'a'), g('Arbok', 'b')], new Set(), 'Autumn', 200);
    const places = list.flatMap((p) => [p.row, ...p.alsoAt].map((r) => `${r.region}|${r.area}|${r.type}`));
    expect(new Set(places).size).toBe(places.length);
  });
});

describe('hunt next scoring (S 8 · A 5 · B 2 · C 1)', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  it('scores a solo C at 1 and never lists a C at 50% with filler', () => {
    const [a] = huntList(game, [g('Ampharos', 'c')], new Set(), 'Autumn');
    expect(a.score).toBe(1.1);
    expect(huntList(game, [g('Ampharos', 'c')], new Set(), 'Spring')).toEqual([]);
  });
  it('an S at 50% with filler beats a solo B', () => {
    // Jagged Pass in autumn: Numel 50% + filler; Flaaffy is 100% on Route 43.
    const list = huntList(game, [g('Camerupt', 's'), g('Ampharos', 'b')], new Set(), 'Autumn', 200);
    const half = list.find((p) => p.goals[0].name === 'Camerupt' && p.goals[0].share === 50)!;
    const solo = list.find((p) => p.goals[0].name === 'Ampharos' && p.goals[0].share === 100)!;
    expect(half.score).toBe(3.4); // 4 − 1 filler + 10%: 50% only in summer and autumn
    expect(list.indexOf(half)).toBeLessThan(list.indexOf(solo));
  });
  it('a goal that comes in a split with a higher tier loses a quarter of its weight elsewhere', () => {
    // Route 26 has Ponyta 50 / Ekans 50, so a solo Arbok spot costs 0.5 and says where the split is.
    const goals = [g('Rapidash', 's'), g('Arbok', 'b')];
    const list = huntList(game, goals, new Set(), 'Autumn', 200);
    const split = list.find((p) => p.goals.length === 2)!;
    expect(split.goals.every((x) => x.shadow === null)).toBe(true);
    const solo = list.find((p) => p.goals.length === 1 && p.goals[0].name === 'Arbok' && p.goals[0].share === 100);
    if (solo) {
      expect(solo.score).toBe(1.6); // 2 + 5% − 0.5
      expect(solo.goals[0].shadow).toMatchObject({ partner: 'Rapidash', partnerTier: 's', cost: 0.5 });
    }
    // Alone, the same solo Arbok spot keeps its full 2.
    expect(huntList(game, [g('Arbok', 'b')], new Set(), 'Autumn')[0].score).toBe(2.1);
  });
});

describe('special hunts (fishing and 3x)', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  it('finds the best fishing spot this season and the other goals there', () => {
    const [c] = specialHunts(game, [g('Cloyster', 'ss'), g('Luvdisc', 'a'), g('Octillery', 'b')], new Set(), 'Winter');
    expect(c.name).toBe('Cloyster');
    expect(c.spot).toMatchObject({ area: 'Undella Town', method: 'Super Rod', share: 55, via: ['Shellder'] });
    expect(c.spot!.with.map((w) => w.name)).toEqual(['Luvdisc', 'Octillery']);
  });
  it('only lists SS and S goals you cannot get from a 5x horde', () => {
    const names = specialHunts(game, [g('Wailord', 'ss'), g('Luvdisc', 'a'), g('Gardevoir', 'ss'), g('Haxorus', 'ss')], new Set(), 'Spring').map((h) => h.name);
    expect(names).toContain('Wailord');
    expect(names).toContain('Gardevoir');
    expect(names).not.toContain('Luvdisc');
    expect(names).not.toContain('Haxorus');
  });
});

describe('SS tier (13 points, dupes free)', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  const caught = (...names: string[]) => new Set(names.map((n) => game.byName.get(n)!.family));
  // Victory Road (Outside) in autumn: Axew line 40%, Vullaby 60%.
  const spot = (priority: string, owned: Set<number>) =>
    huntList(game, [g('Haxorus', priority)], owned, 'Autumn', 500).find((p) => p.row.area === 'Victory Road (Outside)')!;
  it('an SS goal is worth more than the same goal at S', () => {
    expect(spot('ss', new Set()).score).toBeGreaterThan(spot('s', new Set()).score);
  });
  it('next to an SS goal, duplicates cost nothing; filler still does', () => {
    const filler = spot('ss', new Set());
    const dupes = spot('ss', caught('Vullaby'));
    expect(dupes.score - filler.score).toBeCloseTo(1.2, 1); // 60% × 2 no longer taken off
    expect(spot('s', caught('Vullaby')).score).toBe(spot('s', new Set()).score);
  });
  it('sorts SS above S everywhere', () => {
    const [r] = rareTargets(game, [g('Dragonite', 's'), g('Tyranitar', 'ss')], new Set());
    expect(r.name).toBe('Tyranitar');
    expect(r.bonus).toBe(false);
  });
});

describe('season bonus', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  it('a one-season A beats a year-round A, but never an S', () => {
    const list = huntList(game, [g('Manectric', 'a'), g('Crobat', 'a'), g('Rapidash', 's')], new Set(), 'Winter', 500);
    const man = list.find((p) => p.goals[0].name === 'Manectric' && p.goals[0].share === 100)!;
    const cro = list.find((p) => p.goals[0].name === 'Crobat' && p.goals[0].share === 100)!;
    expect(man.score).toBe(5.75);
    expect(cro.score).toBe(5);
    expect(list.indexOf(man)).toBeLessThan(list.indexOf(cro));
  });
});

describe('rare targets and held partners', () => {
  const g = (species: string, priority: string) => ({ species, priority });
  it('marks goals never above 30% of a 5x horde as rare', () => {
    expect(isRareSpecies(game, game.byName.get('Tyranitar')!.id)).toBe(true);
    expect(isRareSpecies(game, game.byName.get('Dragonite')!.id)).toBe(true);
    expect(isRareSpecies(game, game.byName.get('Altaria')!.id)).toBe(false);
  });
  it('lists a rare target with its partners (lives) and expected phases', () => {
    const [t] = rareTargets(game, [g('Tyranitar', 's'), g('Psyduck', 'a'), g('Steelix', 'a')], new Set());
    expect(t.name).toBe('Tyranitar');
    expect(t.expected).toBe(4);
    expect(t.partners).toEqual(expect.arrayContaining(['Psyduck', 'Steelix']));
  });
  it('holds a partner: its solo spots stop counting, its spots beside the rare target still do', () => {
    // Alone, Psyduck's 100% spots rank. With Tyranitar on the list, Psyduck is held for it.
    const alone = huntList(game, [g('Psyduck', 'a')], new Set(), 'Winter', 500);
    expect(alone.some((p) => p.goals[0].share === 100)).toBe(true);
    const held = huntList(game, [g('Psyduck', 'a'), g('Tyranitar', 's')], new Set(), 'Winter', 500);
    expect(held.some((p) => p.goals.length === 1 && p.goals[0].name === 'Psyduck')).toBe(false);
    const room = held.find((p) => p.goals.some((x) => x.name === 'Tyranitar') && p.goals.some((x) => x.name === 'Psyduck'))!;
    expect(room.goals.find((x) => x.name === 'Psyduck')!.heldFor).toEqual([]);
    expect(room.goals.find((x) => x.name === 'Tyranitar')!.rare).toBe(true);
  });
  it('only S and A rare targets hold partners: a B one (Garchomp) is a bonus', () => {
    const solo = (goals: ReturnType<typeof g>[]) => huntList(game, goals, new Set(), 'Spring', 500).filter((p) => p.goals.length === 1 && p.goals[0].name === 'Crobat' && p.goals[0].share === 100);
    expect(solo([g('Crobat', 'a'), g('Garchomp', 'b')]).length).toBeGreaterThan(0);
    expect(solo([g('Crobat', 'a'), g('Garchomp', 'a')]).length).toBe(0);
    const [r] = rareTargets(game, [g('Crobat', 'a'), g('Garchomp', 'b')], new Set());
    expect(r.bonus).toBe(true);
  });
  it('a B or C rare target holds nothing (Mismagius leaves Weavile alone)', () => {
    const list = huntList(game, [g('Weavile', 's'), g('Mismagius', 'c')], new Set(), 'Winter', 500);
    expect(list.some((p) => p.goals.some((x) => x.name === 'Weavile' && x.heldFor.length === 0))).toBe(true);
  });
  it('holds S partners too: with Heracross needing every life, solo Rapidash drops out', () => {
    const solo = (goals: ReturnType<typeof g>[]) => huntList(game, goals, new Set(), 'Spring', 500).filter((p) => p.goals.length === 1 && p.goals[0].name === 'Rapidash');
    expect(solo([g('Rapidash', 's')]).length).toBeGreaterThan(0);
    expect(solo([g('Rapidash', 's'), g('Heracross', 's')]).length).toBe(0);
  });
  it('pressure is expected phases ÷ lives: a rare target with spare partners holds each one less', () => {
    const few = rareTargets(game, [g('Tyranitar', 's'), g('Steelix', 'a')], new Set())[0];
    const many = rareTargets(game, [g('Tyranitar', 's'), g('Steelix', 'a'), g('Crobat', 'a'), g('Psyduck', 'a'), g('Parasect', 'b'), g('Ursaring', 'b'), g('Golem', 'c')], new Set())[0];
    expect(few.pressure).toBe(1);
    expect(many.pressure).toBeCloseTo(4 / 6, 2);
    // A partly held partner keeps part of its points away from the rare target.
    const list = huntList(game, [g('Tyranitar', 's'), g('Steelix', 'a'), g('Crobat', 'a'), g('Psyduck', 'a'), g('Parasect', 'b'), g('Ursaring', 'b'), g('Golem', 'c')], new Set(), 'Winter', 500);
    const psy = list.find((p) => p.goals.length === 1 && p.goals[0].name === 'Psyduck' && p.goals[0].share === 100);
    if (psy) expect(psy.goals[0].pressure).toBeCloseTo(0.67, 2);
  });
});
