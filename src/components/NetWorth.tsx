import { formatValue, parseValue } from '../lib/data';
import { isOwned, worthSeries } from '../lib/stats';
import { WorthChart } from './WorthChart';
import { useStore } from '../lib/store';
import { DEFAULT_LEPPA, DEFAULT_ODDS, ENCOUNTERS_PER_LEPPA } from '../lib/types';

/** Leppas one shiny takes at the odds: 27,000 encounters ÷ 10 per Leppa = 2,700. */
export const LEPPAS_PER_SHINY = DEFAULT_ODDS / ENCOUNTERS_PER_LEPPA;

/**
 * Shiny value: the sum of each kept shiny's value, against what the same shinies would cost in
 * Leppa Berries at the odds (2,700 each).
 */
export function NetWorth() {
  const store = useStore();
  const kept = store.rows.caught.filter(isOwned);
  const valued = kept.filter((c) => parseValue(c.value) !== null);
  const shinies = valued.reduce((s, c) => s + (parseValue(c.value) ?? 0), 0);
  const saved = parseValue(store.rows.worth.find((w) => w.item === 'leppa')?.value);
  const leppa = saved ?? DEFAULT_LEPPA;
  const perShiny = LEPPAS_PER_SHINY * leppa;
  const theory = valued.length * perShiny;
  const diff = shinies - theory;
  const series = worthSeries(store.rows.caught, 0, (c) => parseValue(c.value), perShiny);

  const line = (label: string, n: string, note?: string, tone?: string) => (
    <div className="worth-line">
      <span>{label}{note && <span className="small muted"> · {note}</span>}</span>
      <span className={`mono${tone ? ` ${tone}` : ''}`}>{n}</span>
    </div>
  );

  return (
    <section className="tile worth" aria-labelledby="worth-h">
      <div className="stack" style={{ gap: 4 }}>
        <span id="worth-h" className="eyebrow">Shiny value</span>
        <span className="tile-big tile-big--mono" title={shinies.toLocaleString('en-US')}>{formatValue(shinies)}</span>
      </div>
      <div className="worth-lines">
        {line('Shinies', formatValue(shinies), kept.length > valued.length ? `${kept.length - valued.length} of ${kept.length} not valued yet` : `${valued.length} kept`)}
        {line(`Leppa Equivalent (${LEPPAS_PER_SHINY.toLocaleString('en-US')} Leppas @ ${leppa.toLocaleString('en-US')} each)`, formatValue(theory), undefined, 'worth-theory')}
        {line(diff >= 0 ? 'Ahead by' : 'Behind by', formatValue(Math.abs(diff)), undefined, diff >= 0 ? 'worth-up' : 'worth-down')}
      </div>
      {series.length > 1 && <WorthChart points={series} />}
    </section>
  );
}
