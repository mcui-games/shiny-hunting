import { useMemo, useState, type ReactNode } from 'react';
import { GoalMenu, MiniTile } from '../components/MiniTile';
import { Sprite } from '../components/Sprite';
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

const TIER_ORDER: Record<string, number> = { ss: -1, s: 0, a: 1, b: 2, c: 3 };
const byTier = (a: GoalRow, b: GoalRow) => (TIER_ORDER[a.priority] ?? 2) - (TIER_ORDER[b.priority] ?? 2) || a.species.localeCompare(b.species);

/** Goals you can't hunt in a 5x horde get their own rows under the tiers, ordered by tier. Eggs last. */
const SECTIONS: { kind: HuntKind; tier: string; label: string }[] = [
  { kind: 'fishing', tier: 'fishing', label: 'Fishing' },
  { kind: '3x', tier: 'three', label: '3x only' },
  { kind: 'egg', tier: 'egg', label: 'Eggs' },
];

/** Which rows are open. SS and S to start; kept while you move around the site, reset on reload. */
const opened = new Set<string>(['ss', 's']);
const PEEK = 14;

export function HomePage() {
  const d = useDerived()!;
  const { rows } = useStore();
  const s = d.summary;

  // Only what you still need: caught goals leave the tier list (they live in Shinies).
  // Anything you can't hunt in a 5x horde goes to the Eggs / Fishing / 3x rows instead.
  const kindOf = (g: GoalRow) => d.game.huntKind(d.game.byName.get(g.species)!);
  const sectioned = new Set<HuntKind>(SECTIONS.map((x) => x.kind));
  const open = rows.goals.filter((g) => d.progress.get(g.species)?.kind !== 'done');
  const tiered = open.filter((g) => !sectioned.has(kindOf(g)));

  // D: every final form you haven't tiered, from a family with no goal and no shiny you still own.
  // Legendaries are left out. D ones you can't hunt in a 5x horde go to the Eggs / Fishing / 3x rows.
  const { dTier, dSectioned } = useMemo(() => {
    const taken = new Set<number>();
    for (const g of rows.goals) { const sp = d.game.byName.get(g.species); if (sp) taken.add(sp.family); }
    for (const c of rows.caught) {
      if (c.status !== 'kept') continue;
      const sp = d.game.byName.get(currentSpecies(c));
      if (sp) taken.add(sp.family);
    }
    const dTier: Species[] = [];
    const dSectioned = new Map<HuntKind, Species[]>();
    for (const sp of d.game.list) {
      if (LEGENDARY.has(sp.name) || sp.evolvesTo.length > 0 || sp.obtainable === false || taken.has(sp.family)) continue;
      const kind = d.game.huntKind(sp);
      if (sectioned.has(kind)) dSectioned.set(kind, [...(dSectioned.get(kind) ?? []), sp]);
      else dTier.push(sp);
    }
    return { dTier, dSectioned };
  }, [d.game, rows.goals, rows.caught]); // eslint-disable-line react-hooks/exhaustive-deps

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
            const items = tiered.filter((g) => g.priority === p).sort((a, b) => a.species.localeCompare(b.species));
            return (
              <TierRow key={p} tier={p} label={PRIORITY_LABEL[p]} count={items.length} peek={items.map((g) => d.game.byName.get(g.species)!)}>
                {items.length === 0
                  ? <span className="tier-empty">Empty. Use ⋯ on any tile to move it here.</span>
                  : items.map((g) => <PlannedTile key={g.species} goal={g} />)}
              </TierRow>
            );
          })}
          <TierRow tier="d" label="D tier" count={dTier.length} peek={dTier}>
            {dTier.map((sp) => <FreeTile key={sp.id} sp={sp} />)}
          </TierRow>
          {SECTIONS.map(({ kind, tier, label }) => {
            const items = open.filter((g) => kindOf(g) === kind).sort((a, b) => byTier(a, b));
            const extra = dSectioned.get(kind) ?? [];
            if (!items.length && !extra.length) return null;
            return (
              <TierRow key={tier} tier={tier} label={label} count={items.length + extra.length}
                peek={[...items.map((g) => d.game.byName.get(g.species)!), ...extra]}>
                {items.map((g) => <PlannedTile key={g.species} goal={g} showTier />)}
                {extra.map((sp) => <FreeTile key={sp.id} sp={sp} showD />)}
              </TierRow>
            );
          })}
        </div>
      </section>
    </div>
  );
}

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
function FreeTile({ sp, showD }: { sp: Species; showD?: boolean }) {
  return <MiniTile sp={sp} tags={<>
    <HordeBadge id={sp.id} />
    {showD && <span className="tier-mark tier-mark--d" title="D tier">D</span>}
  </>} menu={<GoalMenu species={sp.name} />} />;
}

function HordeBadge({ id }: { id: number }) {
  const d = useDerived()!;
  const share = bestFiveShare(d.game, id);
  if (!share) return null;
  return <span className={`horde-badge horde-badge--${share === 100 ? 'full' : share > RARE_MAX ? 'split' : 'rare'}`} title={`Best 5x horde: ${share}% of it${share <= RARE_MAX ? ' (rare target)' : ''}`}>{share}%</span>;
}

function TierRow({ tier, label, count, peek, children }: { tier: string; label: string; count: number; peek: Species[]; children: ReactNode }) {
  const short = label.replace(/ tier$/, '');
  const [open, setOpen] = useState(opened.has(tier));
  const toggle = () => { if (open) opened.delete(tier); else opened.add(tier); setOpen(!open); };
  const id = `tier-items-${tier}`;
  return (
    <section className={`tier tier--${tier}${open ? '' : ' tier--closed'}`} aria-label={`${label}, ${count}`}>
      <button type="button" className="tier-label" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span className="tier-name">{short}</span>
        <span className="tier-count">{count}</span>
        <svg className="tier-chev" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open
        ? <div id={id} className="mini-grid tier-items">{children}</div>
        : (
          <button type="button" id={id} className="tier-peek" onClick={toggle} aria-label={`Open ${label}`} tabIndex={-1}>
            {peek.slice(0, PEEK).map((sp) => <Sprite key={sp.id} id={sp.id} name={sp.name} shiny size={40} />)}
            {peek.length > PEEK && <span className="tier-more">+{peek.length - PEEK}</span>}
          </button>
        )}
    </section>
  );
}

function PlannedTile({ goal, showTier }: { goal: GoalRow; showTier?: boolean }) {
  const d = useDerived()!;
  const sp = d.game.byName.get(goal.species)!;
  const progress = d.progress.get(goal.species);
  return (
    <MiniTile sp={sp} tags={<>
      <HordeBadge id={sp.id} />
      {showTier && <span className={`tier-mark tier-mark--${goal.priority}`} title={PRIORITY_LABEL[goal.priority]}>{PRIORITY_SHORT[goal.priority]}</span>}
      {progress?.kind === 'evolve' && <Pill tone="teal">Have {progress.from}</Pill>}
    </>} menu={<GoalMenu species={goal.species} goal={goal} />} />
  );
}
