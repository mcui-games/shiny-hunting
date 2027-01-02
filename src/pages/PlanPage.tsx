import { useMemo, useState } from 'react';
import { Sprite } from '../components/Sprite';
import { Pill, RareIcon } from '../components/ui';
import { gameTime } from '../lib/clock';
import { useDerived } from '../lib/derived';
import { caughtFamilies, huntList, peakLabel, placeType, rareTargets, specialHunts, timesLabel, type HuntPick, type RareTarget } from '../lib/plan';
import { useStore } from '../lib/store';
import { href } from '../lib/router';
import { SEASONS, type Season } from '../lib/types';

/** 5 -> "5.0", 3.75 -> "3.75", 3.5 -> "3.5". */
const fmt = (n: number) => (Number.isInteger(n * 10) ? n.toFixed(1) : n.toFixed(2));

/** How many spots the Plan lists. */
const TOP = 10;

/** The top 5x hordes for a season, then special hunts (fishing, 3x) beside the rare targets. */
export function PlanPage() {
  const d = useDerived()!;
  const { rows } = useStore();
  const open = useMemo(() => [...d.goals.values()].filter((g) => d.progress.get(g.species)?.kind === 'open'), [d]);
  const caught = useMemo(() => caughtFamilies(d.game, rows.caught), [d, rows.caught]);

  // Start from the season it is in-game now.
  const now = gameTime(new Date()).season;
  const start = SEASONS.indexOf(now);
  const order = [...SEASONS.slice(start), ...SEASONS.slice(0, start)];

  const [season, setSeason] = useState<Season>(now);

  return (
    <div className="stack" style={{ gap: 18 }}>
      <HuntNext open={open} caught={caught} order={order} now={now} season={season} setSeason={setSeason} />
      <div className="plan-cols">
        <SpecialPanel open={open} caught={caught} season={season} />
        <RarePanel open={open} caught={caught} />
      </div>
    </div>
  );
}

/**
 * The best hordes to hunt in one season, ranked by score: each goal's share × its tier
 * (S 4 · A 2 · B 1), minus the share that's filler or duplicates. Spots scoring 0 or less
 * aren't worth the time and aren't listed.
 */
function HuntNext({ open, caught, order, now, season, setSeason }: { open: { species: string; priority: string }[]; caught: ReadonlySet<number>; order: Season[]; now: Season; season: Season; setSeason: (s: Season) => void }) {
  const d = useDerived()!;
  const top = useMemo(() => huntList(d.game, open, caught, season, TOP), [d.game, open, caught, season]);
  return (
    <section className="panel next" aria-labelledby="hunt-h">
      <div className="row row--between" style={{ alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 2 }}>
          <h1 id="hunt-h" className="h2" title="Score = each goal's share × tier (SS 13 · S 8 · A 5 · B 2 · C 1), +5–15% if seasonal, minus filler, dupes (free next to an SS) and held partners">Plan</h1>
        </div>
        <div className="segmented segmented--small" role="group" aria-label="Season">
          {order.map((s) => (
            <button key={s} type="button" aria-pressed={season === s} onClick={() => setSeason(s)}>{s}{s === now ? ' · now' : ''}</button>
          ))}
        </div>
      </div>
      {top.length === 0
        ? <p className="small muted" style={{ margin: 0 }}>Nothing worth hunting in {season}.</p>
        : <ol className="next-list">{top.map((p, i) => <HuntRow key={placeKey(p)} p={p} n={i + 1} />)}</ol>}
    </section>
  );
}

function HuntRow({ p, n }: { p: HuntPick; n: number }) {
  const type = placeType(p.row.type);
  const also = p.alsoAt.map((a) => `${a.area} · ${a.region}`).join('\n');
  return (
    <li className="next-row">
      <span className="next-rank mono" aria-label={`Rank ${n}`}>{n}</span>
      <span className="next-score mono" title="Goal share × tier, minus filler and dupes">{fmt(p.score)}</span>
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
                  <span><b>{g.name}</b>{g.rare && <> <RareIcon size={13} /></>} <span className={`plan-tier plan-tier--${g.priority}`}>{g.priority.toUpperCase()}</span> <span className="mono">{g.share}%</span></span>
                  {(g.via.length > 0 || peak) && <span className="small muted">{g.via.length > 0 && `via ${g.via.join(' / ')}`}{g.via.length > 0 && peak && ' · '}{peak}</span>}
                </span>
              </a>
            );
          })}
        </div>
        {(p.others.length > 0 || p.goals.some((g) => g.closing || g.shadow || g.heldFor.length) || p.betterIn) && (
          <div className="plan-meta">
            {p.others.length > 0 && (
              <span className="plan-horde mono">filler {p.others.map((o, i) => (
                <span key={o.name}>{i > 0 && ' · '}<span className={o.caught ? 'plan-dupe' : undefined} title={o.caught ? 'Already caught' : undefined}>{o.name} {o.share}%{o.caught ? ' (dupe)' : ''}</span></span>
              ))}</span>
            )}
            {p.goals.filter((g) => g.closing).map((g) => <Pill key={g.name} tone="ember">{g.name}'s best spot ends after {p.season}</Pill>)}
            {p.goals.filter((g) => g.heldFor.length).map((g) => (
              <Pill key={`held-${g.name}`} tone="ghost" title={`${g.name} is a partner for ${g.heldFor.join(', ')}: a shiny here uses up one of their lives, so ${Math.round(g.pressure * 100)}% of its points count as waste`}>
                {g.name} held for {g.heldFor.join(', ')} · keeps {Math.round((1 - g.pressure) * 100)}%
              </Pill>
            ))}
            {p.goals.filter((g) => g.shadow).map((g) => (
              <Pill key={`sh-${g.name}`} tone="ghost" title={`${g.name} loses ${g.shadow!.cost} here: hunt that split to get both`}>
                −{g.shadow!.cost} · {g.name} also with {g.shadow!.partner} ({g.shadow!.partnerTier.toUpperCase()}) at {g.shadow!.area}, {g.shadow!.season}
              </Pill>
            ))}
            {p.betterIn && <Pill tone="ghost">Better in {p.betterIn.season} ({fmt(p.betterIn.score)})</Pill>}
          </div>
        )}
      </div>
    </li>
  );
}

const placeKey = (p: HuntPick) => `${p.row.region}|${p.row.area}|${p.row.type}`;

/** SS and S goals you can only fish for or find in 3x hordes, with their best spot this season. */
function SpecialPanel({ open, caught, season }: { open: { species: string; priority: string }[]; caught: ReadonlySet<number>; season: Season }) {
  const d = useDerived()!;
  const list = useMemo(() => specialHunts(d.game, open, caught, season), [d.game, open, caught, season]);
  if (!list.length) return null;
  return (
    <section className="panel special-panel" aria-labelledby="special-h">
      <h2 id="special-h" className="h3">Fishing &amp; 3x · {list.length}</h2>
      <ul className="special-list">
        {list.map((h) => (
          <li key={h.name} className="special-row">
            <a href={href.species(h.id)} className="rare-art" aria-hidden="true" tabIndex={-1}><Sprite id={h.id} name={h.name} shiny size={40} /></a>
            <div className="special-body">
              <a href={href.species(h.id)} className="rare-name"><b>{h.name}</b> <span className={`plan-tier plan-tier--${h.priority}`}>{h.priority.toUpperCase()}</span>{h.spot?.share != null && <> <span className="mono muted">{h.spot.share}%</span></>}</a>
              {h.spot ? (
                <>
                  <span className="small"><b>{h.spot.area}</b> · {h.spot.region} · {h.spot.method}{h.spot.times.length > 0 && ` · ${timesLabel(h.spot.times)}`}{h.spot.via.length > 0 && <span className="muted"> · via {h.spot.via.join(' / ')}</span>}</span>
                  {h.spot.with.length > 0 && (
                    <span className="small muted">with {h.spot.with.map((w, i) => (
                      <span key={w.name}>{i > 0 && ' · '}{w.name} <span className={`plan-tier plan-tier--${w.priority}`}>{w.priority.toUpperCase()}</span> {w.share}%</span>
                    ))}</span>
                  )}
                </>
              ) : <span className="small muted">Nowhere in {season}</span>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Rare targets: how many partners ("lives") each still has against the phases you'd expect. */
function RarePanel({ open, caught }: { open: { species: string; priority: string }[]; caught: ReadonlySet<number> }) {
  const d = useDerived()!;
  const list = useMemo(() => rareTargets(d.game, open, caught), [d.game, open, caught]);
  if (!list.length) return null;
  const status = (r: RareTarget) => r.bonus ? { tone: 'neutral' as const, label: 'Bonus' } : r.partners.length >= r.expected ? { tone: 'teal' as const, label: 'Healthy' } : r.partners.length > 0 ? { tone: 'gold' as const, label: 'Tight' } : { tone: 'neutral' as const, label: 'No lives' };
  return (
    <section className="panel rare-panel" aria-labelledby="rare-h">
      <h2 id="rare-h" className="h3 rare-h" title="Never more than 30% of a 5x horde. SS, S and A rare targets hold their partners: away from it, a partner loses expected phases ÷ lives of its points. B and C ones hold nothing."><RareIcon size={16} /> Rare targets · {list.length}</h2>
      <ul className="rare-list">
        {list.map((r) => {
          const st = status(r);
          return (
            <li key={r.name} className="rare-row">
              <a href={href.species(r.id)} className="rare-art" aria-hidden="true" tabIndex={-1}><Sprite id={r.id} name={r.name} shiny size={40} /></a>
              <a href={href.species(r.id)} className="rare-name"><b>{r.name}</b> <span className={`plan-tier plan-tier--${r.priority}`}>{r.priority.toUpperCase()}</span> <span className="mono muted">{r.best}%</span></a>
              <span className="rare-lives mono" style={r.bonus ? { opacity: 0.7 } : undefined} title={`${r.partners.length} partners you still want vs about ${r.expected} other shinies before it shows up${r.bonus ? '' : `: holds ${Math.round(r.pressure * 100)}% of each partner`}`}>{r.partners.length} {r.partners.length === 1 ? 'life' : 'lives'} · ~{Number.isInteger(r.expected) ? r.expected : fmt(r.expected)} phases</span>
              <Pill tone={st.tone}>{st.label}</Pill>
              <span className="rare-partners small muted">{r.partners.length ? r.partners.join(', ') : 'Every partner is caught: any phase is a duplicate'}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
