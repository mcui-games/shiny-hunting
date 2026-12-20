import type { ReactNode } from 'react';
import { GoalMenu, MiniTile } from '../components/MiniTile';
import { Totals } from '../components/Totals';
import { Pill, STATUS_LABEL } from '../components/ui';
import { bestFiveShare, RARE_MAX } from '../lib/plan';
import { useDerived } from '../lib/derived';
import { href } from '../lib/router';
import { currentSpecies } from '../lib/stats';
import { useStore } from '../lib/store';
import type { HuntKind } from '../lib/game';
import { PRIORITIES, PRIORITY_LABEL, PRIORITY_SHORT, type CatchStatus, type GoalRow } from '../lib/types';

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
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

  // Owned: one tile per species and status (two kept Aggron = one tile ×2; a sold one is its own tile).
  const groups = new Map<string, { name: string; status: CatchStatus; count: number; caughtAs: Set<string> }>();
  for (const c of rows.caught) {
    const name = currentSpecies(c);
    const key = `${name}|${c.status}`;
    const g = groups.get(key) ?? { name, status: c.status as CatchStatus, count: 0, caughtAs: new Set<string>() };
    g.count++;
    if (c.species !== name) g.caughtAs.add(c.species);
    groups.set(key, g);
  }
  const all = [...groups.values()].sort((a, b) => byName(a, b) || a.status.localeCompare(b.status));
  // Owned = kept. Sold (and anything else you no longer have) gets its own row below.
  const owned = all.filter((g) => g.status === 'kept');
  const gone = all.filter((g) => g.status !== 'kept');
  const count = (list: typeof all) => list.reduce((n, g) => n + g.count, 0);

  // Planned: goals not yet owned, split by how you'd hunt them.
  const planned = rows.goals.filter((g) => d.progress.get(g.species)?.kind !== 'done');
  const kindOf = (g: GoalRow) => d.game.huntKind(d.game.byName.get(g.species)!);
  const sectioned = new Set<HuntKind>(SECTIONS.map((x) => x.kind));
  const tiered = planned.filter((g) => !sectioned.has(kindOf(g)));

  return (
    <div className="stack" style={{ gap: 28 }}>
      <Totals s={s} />

      <section aria-label="Tier list" className="stack" style={{ gap: 12 }}>
        <div className="row row--between">
          <h1 className="h2">Shinies</h1>
          <div className="row" style={{ gap: 8 }}>
            <a className="btn btn--small" href={href.newCatch()}>Log a shiny</a>
          </div>
        </div>

        <div className="tiers">
          <TierRow tier="owned" label="Owned" count={count(owned)}>
            {owned.length === 0 ? <span className="tier-empty">No shinies yet. Your first one goes here.</span> : owned.map((g) => {
              const sp = d.game.byName.get(g.name);
              if (!sp) return null;
              return <MiniTile key={`${g.name}|${g.status}`} sp={sp} tone="owned" tags={g.count > 1 && <Pill tone="gold">×{g.count}</Pill>} />;
            })}
          </TierRow>
          {gone.length > 0 && (
            <TierRow tier="sold" label="Sold" count={count(gone)}>
              {gone.map((g) => {
                const sp = d.game.byName.get(g.name);
                if (!sp) return null;
                return (
                  <MiniTile key={`${g.name}|${g.status}`} sp={sp} tone="owned" tags={<>
                    {g.count > 1 && <Pill tone="gold">×{g.count}</Pill>}
                    {g.status !== 'sold' && <Pill tone="neutral">{STATUS_LABEL[g.status]}</Pill>}
                  </>} />
                );
              })}
            </TierRow>
          )}
          {PRIORITIES.map((p) => {
            const items = tiered.filter((g) => g.priority === p).map((g) => ({ ...g, name: g.species })).sort(byName);
            return (
              <TierRow key={p} tier={p} label={PRIORITY_LABEL[p]} count={items.length}>
                {items.length === 0
                  ? <span className="tier-empty">Empty. Use ⋯ on any tile here or in the Dex.</span>
                  : items.map((g) => <PlannedTile key={g.species} goal={g} />)}
              </TierRow>
            );
          })}
          {SECTIONS.map(({ kind, tier, label }) => {
            const items = planned.filter((g) => kindOf(g) === kind).sort(byTier);
            if (!items.length) return null;
            return (
              <TierRow key={tier} tier={tier} label={label} count={items.length}>
                {items.map((g) => <PlannedTile key={g.species} goal={g} showTier />)}
              </TierRow>
            );
          })}
        </div>
      </section>
    </div>
  );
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
  const share = bestFiveShare(d.game, sp.id);
  return (
    <MiniTile sp={sp} tags={<>
      {share > 0 && (
        <span className={`horde-badge horde-badge--${share === 100 ? 'full' : share > RARE_MAX ? 'split' : 'rare'}`} title={`Best 5x horde: ${share}% of it${share <= RARE_MAX ? ' (rare target)' : ''}`}>{share}%</span>
      )}
      {showTier && <span className={`tier-mark tier-mark--${goal.priority}`} title={PRIORITY_LABEL[goal.priority]}>{PRIORITY_SHORT[goal.priority]}</span>}
      {progress?.kind === 'evolve' && <Pill tone="teal">Have {progress.from}</Pill>}
    </>} menu={<GoalMenu species={goal.species} goal={goal} />} />
  );
}
