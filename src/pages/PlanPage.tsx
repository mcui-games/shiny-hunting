import { useMemo, useState } from 'react';
import { Sprite } from '../components/Sprite';
import { Pill } from '../components/ui';
import { gameTime } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { buildPlan, caughtFamilies, huntList, peakLabel, placeType, timesLabel, type HuntPick, type PlanCard } from '../lib/plan';
import { useStore } from '../lib/store';
import { usePref } from '../lib/prefs';
import { href } from '../lib/router';
import { PRIORITIES, PRIORITY_LABEL, SEASONS, type Season } from '../lib/types';

type Filter = 'all' | 'plan' | 'limited';

/** Every open goal with a 5x horde, by season, in tier order. Gold rows are where the plan hunts it. */
export function PlanPage() {
  const d = useDerived()!;
  const { rows } = useStore();
  const [filter, setFilter] = usePref<Filter>('plan-filter', 'all');
  const open = useMemo(() => [...d.goals.values()].filter((g) => d.progress.get(g.species)?.kind === 'open'), [d]);
  const caught = useMemo(() => caughtFamilies(d.game, rows.caught), [d, rows.caught]);
  const plan = useMemo(() => buildPlan(d.game, open, caught), [d, open, caught]);

  // Start from the season it is in-game now.
  const now = gameTime(new Date()).season;
  const start = SEASONS.indexOf(now);
  const order = [...SEASONS.slice(start), ...SEASONS.slice(0, start)];
  const show = (c: PlanCard) => filter === 'all' || (filter === 'plan' ? c.planned : c.peak.length < 4);

  return (
    <div className="stack" style={{ gap: 18 }}>
      <HuntNext open={open} caught={caught} order={order} now={now} />
      <div className="row row--between">
        <div className="stack" style={{ gap: 2 }}>
          <h2 className="h2">By season</h2>
          <span className="small muted">Best 5x horde for each goal, by season. Gold rows are where to hunt it.</span>
        </div>
        <div className="segmented segmented--small" role="group" aria-label="Show">
          {([['all', 'All'], ['plan', 'Plan picks'], ['limited', 'Season-limited']] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
      </div>

      <div className="plan">
        {order.map((season) => {
          const cards = plan[season].filter(show);
          return (
            <section key={season} className={`plan-col plan-col--${season.toLowerCase()}`} aria-label={season}>
              <div className="plan-head">
                <h2 className="h3">{season}{season === now && <> <Pill tone="teal">Now</Pill></>}</h2>
                <span className="mono small muted">{plan[season].filter((c) => c.planned).length} planned</span>
              </div>
              {cards.length === 0 && <p className="small muted" style={{ margin: 0 }}>Nothing here.</p>}
              {PRIORITIES.map((p) => {
                const group = cards.filter((c) => c.priority === p);
                if (!group.length) return null;
                return (
                  <div key={p} className="stack" style={{ gap: 6 }}>
                    <span className={`plan-tier plan-tier--${p}`}>{PRIORITY_LABEL[p]} · {group.length}</span>
                    {group.map((c) => <PlanRow key={c.name} c={c} />)}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function PlanRow({ c }: { c: PlanCard }) {
  const type = placeType(c.row.type);
  const only = peakLabel(c.peak, c.best);
  return (
    <a className={`plan-row${c.planned ? ' plan-row--planned' : ''}`} href={href.species(c.id)}>
      <span className="plan-art"><Sprite id={c.id} name={c.name} shiny size={40} /></span>
      <span className="plan-body">
        <span className="plan-top">
          <span className="plan-name">{c.name}</span>
          <span className="plan-share mono">{c.share}%</span>
        </span>
        <span className="plan-where"><b>{c.row.area}</b> · {c.row.region}{type && ` · ${type}`} · {timesLabel(c.times)}</span>
        {(c.via.length > 0 || c.partners.length > 0 || c.planned || only) && (
          <span className="plan-meta">
            {c.via.length > 0 && <span>via {c.via.join(' / ')}</span>}
            {c.partners.length > 0 && <span className="plan-with">+ {c.partners.join(', ')}</span>}
            {c.planned && <Pill tone="gold">Plan</Pill>}
            {only && <Pill tone="ghost">{only}</Pill>}
          </span>
        )}
        {c.others.length > 0 && (
          <span className="plan-horde mono">w/ {c.others.map((o, i) => (
            <span key={o.name}>{i > 0 && ' · '}<span className={o.caught ? 'plan-dupe' : undefined} title={o.caught ? 'Already caught' : undefined}>{o.name} {o.share}%</span></span>
          ))}</span>
        )}
      </span>
    </a>
  );
}

/**
 * The best hordes to hunt in one season, ranked by score: each goal's share × its tier
 * (S 4 · A 2 · B 1), minus the share that's filler or duplicates. Spots scoring 0 or less
 * aren't worth the time and aren't listed.
 */
function HuntNext({ open, caught, order, now }: { open: { species: string; priority: string }[]; caught: ReadonlySet<number>; order: Season[]; now: Season }) {
  const d = useDerived()!;
  const [season, setSeason] = useState<Season>(now);
  const picks = useMemo(() => huntList(d.game, open, caught, season, 8), [d.game, open, caught, season]);
  return (
    <section className="panel next" aria-labelledby="hunt-h">
      <div className="row row--between" style={{ alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 2 }}>
          <h1 id="hunt-h" className="h2">Hunt next</h1>
          <span className="small muted">Score = each goal's share × tier (S 8 · A 5 · B 2 · C 1), minus filler and dupes. Only spots worth the time.</span>
        </div>
        <div className="segmented segmented--small" role="group" aria-label="Season">
          {order.map((s) => (
            <button key={s} type="button" aria-pressed={season === s} onClick={() => setSeason(s)}>{s}{s === now ? ' · now' : ''}</button>
          ))}
        </div>
      </div>
      {picks.length === 0
        ? <p className="small muted" style={{ margin: 0 }}>Nothing worth hunting in {season}.</p>
        : <ol className="next-list">{picks.map((p, i) => <HuntRow key={`${p.row.region}|${p.row.area}|${p.row.type}`} p={p} n={i + 1} />)}</ol>}
    </section>
  );
}

function HuntRow({ p, n }: { p: HuntPick; n: number }) {
  const type = placeType(p.row.type);
  const also = p.alsoAt.map((a) => `${a.area} · ${a.region}`).join('\n');
  return (
    <li className="next-row">
      <span className="next-rank mono" aria-label={`Rank ${n}`}>{n}</span>
      <span className="next-score mono" title="Goal share × tier, minus filler and dupes">{p.score.toFixed(1)}</span>
      <div className="next-body">
        <div className="plan-where">
          <b>{p.row.area}</b> · {p.row.region}{type && ` · ${type}`} · {timesLabel(p.times)}
          {p.alsoAt.length > 0 && <span className="muted" title={also}> · +{p.alsoAt.length} more {p.alsoAt.length === 1 ? 'spot' : 'spots'}</span>}
        </div>
        <div className="next-goals">
          {p.goals.map((g) => {
            const peak = peakLabel(g.peak, g.best);
            return (
              <a key={g.name} className="next-goal" href={href.species(g.id)}>
                <span className="next-art"><Sprite id={g.id} name={g.name} shiny size={32} /></span>
                <span className="next-goal-text">
                  <span><b>{g.name}</b> <span className={`plan-tier plan-tier--${g.priority}`}>{g.priority.toUpperCase()}</span> <span className="mono">{g.share}%</span></span>
                  {(g.via.length > 0 || peak) && <span className="small muted">{g.via.length > 0 && `via ${g.via.join(' / ')}`}{g.via.length > 0 && peak && ' · '}{peak}</span>}
                </span>
              </a>
            );
          })}
        </div>
        {(p.others.length > 0 || p.goals.some((g) => g.closing || g.shadow) || p.betterIn) && (
          <div className="plan-meta">
            {p.others.length > 0 && (
              <span className="plan-horde mono">filler {p.others.map((o, i) => (
                <span key={o.name}>{i > 0 && ' · '}<span className={o.caught ? 'plan-dupe' : undefined} title={o.caught ? 'Already caught' : undefined}>{o.name} {o.share}%{o.caught ? ' (dupe)' : ''}</span></span>
              ))}</span>
            )}
            {p.goals.filter((g) => g.closing).map((g) => <Pill key={g.name} tone="ember">{g.name}'s best spot ends after {p.season}</Pill>)}
            {p.goals.filter((g) => g.shadow).map((g) => (
              <Pill key={`sh-${g.name}`} tone="ghost" title={`${g.name} loses ${g.shadow!.cost} here: hunt that split to get both`}>
                −{g.shadow!.cost} · {g.name} also with {g.shadow!.partner} ({g.shadow!.partnerTier.toUpperCase()}) at {g.shadow!.area}, {g.shadow!.season}
              </Pill>
            ))}
            {p.betterIn && <Pill tone="ghost">Better in {p.betterIn.season} ({p.betterIn.score.toFixed(1)})</Pill>}
          </div>
        )}
      </div>
    </li>
  );
}
