import { useMemo, useState, type ReactNode } from 'react';
import { GoalMenu, MiniTile } from '../components/MiniTile';
import { Totals } from '../components/Totals';
import { Pill } from '../components/ui';
import { LEGENDARY } from '../lib/legendary';
import { bestFiveShare, RARE_MAX } from '../lib/plan';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies } from '../lib/stats';
import { useStore } from '../lib/store';
import type { HuntKind } from '../lib/game';
import { PRIORITIES, PRIORITY_LABEL, PRIORITY_SHORT, type GoalRow, type Species } from '../lib/types';

const TIER_ORDER: Record<string, number> = { s: 0, a: 1, b: 2, c: 3 };
const byTier = (a: GoalRow, b: GoalRow) => (TIER_ORDER[a.priority] ?? 2) - (TIER_ORDER[b.priority] ?? 2) || a.species.localeCompare(b.species);

/** Goals you can't hunt in a 5x horde get their own rows under the tiers, ordered by tier. */
const SECTIONS: { kind: HuntKind; tier: string; label: string }[] = [
  { kind: 'egg', tier: 'egg', label: 'Eggs' },
  { kind: 'fishing', tier: 'fishing', label: 'Fishing' },
  { kind: '3x', tier: 'three', label: '3x only' },
];

export function HomePage() {
  const d = useDerived()!;
  const { rows } = useStore();
  const s = d.summary;

  // Every goal stays in its tier; caught ones get a ✓. Goals you can't hunt in a 5x horde get their own rows.
  const kindOf = (g: GoalRow) => d.game.huntKind(d.game.byName.get(g.species)!);
  const sectioned = new Set<HuntKind>(SECTIONS.map((x) => x.kind));
  const tiered = rows.goals.filter((g) => !sectioned.has(kindOf(g)));

  // D: every final form you haven't tiered, from a family with no goal and no shiny you still own.
  // Legendaries get their own row.
  const { dTier, legends } = useMemo(() => {
    const taken = new Set<number>();
    for (const g of rows.goals) { const sp = d.game.byName.get(g.species); if (sp) taken.add(sp.family); }
    for (const c of rows.caught) {
      if (c.status !== 'kept') continue;
      const sp = d.game.byName.get(currentSpecies(c));
      if (sp) taken.add(sp.family);
    }
    const goalNames = new Set(rows.goals.map((g) => g.species));
    const dTier: Species[] = [];
    const legends: Species[] = [];
    for (const sp of d.game.list) {
      if (LEGENDARY.has(sp.name)) { if (!goalNames.has(sp.name)) legends.push(sp); continue; }
      if (sp.evolvesTo.length > 0 || sp.obtainable === false || taken.has(sp.family)) continue;
      dTier.push(sp);
    }
    return { dTier, legends };
  }, [d.game, rows.goals, rows.caught]);

  return (
    <div className="stack" style={{ gap: 28 }}>
      <Totals s={s} />

      <section aria-label="Tier list" className="stack" style={{ gap: 12 }}>
        <div className="row row--between">
          <h1 className="h2">Tier list</h1>
          <div className="row" style={{ gap: 8 }}>
            <FindPokemon />
            <a className="btn btn--small" href={href.newCatch()}>Log a shiny</a>
          </div>
        </div>

        <div className="tiers">
          {PRIORITIES.map((p) => {
            const items = tiered.filter((g) => g.priority === p).sort(byDoneThenName(d));
            return (
              <TierRow key={p} tier={p} label={PRIORITY_LABEL[p]} count={items.length}>
                {items.length === 0
                  ? <span className="tier-empty">Empty. Use ⋯ on any tile to move it here.</span>
                  : items.map((g) => <PlannedTile key={g.species} goal={g} />)}
              </TierRow>
            );
          })}
          {SECTIONS.map(({ kind, tier, label }) => {
            const items = rows.goals.filter((g) => kindOf(g) === kind).sort((a, b) => byTier(a, b));
            if (!items.length) return null;
            return (
              <TierRow key={tier} tier={tier} label={label} count={items.length}>
                {items.map((g) => <PlannedTile key={g.species} goal={g} showTier />)}
              </TierRow>
            );
          })}
          <TierRow tier="d" label="D tier" count={dTier.length}>
            {dTier.map((sp) => <FreeTile key={sp.id} sp={sp} />)}
          </TierRow>
          <TierRow tier="legend" label="Legendary" count={legends.length}>
            {legends.map((sp) => <FreeTile key={sp.id} sp={sp} />)}
          </TierRow>
        </div>
      </section>
    </div>
  );
}

/** Open goals first, then caught ones (✓), each by name. */
const byDoneThenName = (d: NonNullable<ReturnType<typeof useDerived>>) => (a: GoalRow, b: GoalRow) => {
  const da = d.progress.get(a.species)?.kind === 'done' ? 1 : 0;
  const db = d.progress.get(b.species)?.kind === 'done' ? 1 : 0;
  return da - db || a.species.localeCompare(b.species);
};

/** Jump to any Pokémon's page (replaces the Dex search). */
function FindPokemon() {
  const d = useDerived()!;
  const [q, setQ] = useState('');
  const go = (name: string) => {
    const sp = d.game.byName.get(name) ?? d.game.list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    if (sp) { window.location.hash = href.species(sp.id); setQ(''); }
  };
  return (
    <form className="find" role="search" onSubmit={(e) => { e.preventDefault(); go(q); }}>
      <input className="input input--compact" list="find-pokemon" placeholder="Find a Pokémon" aria-label="Find a Pokémon"
        value={q} onChange={(e) => { setQ(e.target.value); if (d.game.byName.has(e.target.value)) go(e.target.value); }} />
      <datalist id="find-pokemon">{d.game.list.map((sp) => <option key={sp.id} value={sp.name} />)}</datalist>
    </form>
  );
}

/** A Pokémon that isn't one of your goals: badge plus the menu to put it in a tier. */
function FreeTile({ sp }: { sp: Species }) {
  return <MiniTile sp={sp} tags={<HordeBadge id={sp.id} />} menu={<GoalMenu species={sp.name} />} />;
}

function HordeBadge({ id }: { id: number }) {
  const d = useDerived()!;
  const share = bestFiveShare(d.game, id);
  if (!share) return null;
  return <span className={`horde-badge horde-badge--${share === 100 ? 'full' : share > RARE_MAX ? 'split' : 'rare'}`} title={`Best 5x horde: ${share}% of it${share <= RARE_MAX ? ' (rare target)' : ''}`}>{share}%</span>;
}

function TierRow({ tier, label, count, children }: { tier: string; label: string; count: number; children: ReactNode }) {
  const short = label.replace(/ tier$/, '');
  return (
    <section className={`tier tier--${tier}`} aria-label={`${label}, ${count}`}>
      <div className="tier-label">
        <span className="tier-name">{short}</span>
        <span className="tier-count">{count}</span>
      </div>
      <div className="mini-grid tier-items">{children}</div>
    </section>
  );
}

function PlannedTile({ goal, showTier }: { goal: GoalRow; showTier?: boolean }) {
  const d = useDerived()!;
  const sp = d.game.byName.get(goal.species)!;
  const progress = d.progress.get(goal.species);
  const done = progress?.kind === 'done';
  return (
    <MiniTile sp={sp} tags={<>
      {done && <span className="done-check" title="Caught" aria-label="Caught">✓</span>}
      {!done && <HordeBadge id={sp.id} />}
      {showTier && <span className={`tier-mark tier-mark--${goal.priority}`} title={PRIORITY_LABEL[goal.priority]}>{PRIORITY_SHORT[goal.priority]}</span>}
      {progress?.kind === 'evolve' && <Pill tone="teal">Have {progress.from}</Pill>}
    </>} menu={<GoalMenu species={goal.species} goal={goal} />} />
  );
}
