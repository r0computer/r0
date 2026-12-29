// Credit meter and usage history. Everything here is read from the encrypted vault on this device.
import { useEffect, useState } from 'preact/hooks';
import * as credits from '../lib/credits.ts';
import { perDay, perModel, spentToday, type UsageEntry } from '../lib/usage.ts';
import { localDate, localDateTime } from '../lib/localTime.ts';

const KIND: Record<UsageEntry['kind'], string> = { spend: 'Answer', refund: 'Returned', free: 'Free credits', buy: 'Bought', code: 'From a code' };

export function Usage({ bal, modelName }: { bal: number; modelName: (id?: string) => string }) {
  const [list, setList] = useState<UsageEntry[]>();
  const [hover, setHover] = useState<number>();
  const [showTable, setShowTable] = useState(false);
  useEffect(() => { credits.usage().then(setList); }, [bal]);
  if (!list) return null;
  const days = perDay(list, 7);
  const week = days.reduce((s, d) => s + d.spent, 0);
  const models = perModel(list.filter((e) => Date.parse(e.at) > Date.now() - 7 * 86400_000));
  const max = Math.max(1, ...days.map((d) => d.spent));
  const label = (d: string) => localDate(d + 'T12:00:00', { weekday: 'short' });
  const H = 72;
  return (
    <section class="usage" aria-label="Usage on this device">
      <div class="stats">
        <div class="stat"><span class="stat-v">{bal}</span><span class="stat-l">left</span></div>
        <div class="stat"><span class="stat-v">{spentToday(list)}</span><span class="stat-l">used today</span></div>
        <div class="stat"><span class="stat-v">{week}</span><span class="stat-l">last 7 days</span></div>
      </div>
      {week > 0 && <>
        <div class="uchart" role="img" aria-label={`Credits used per day, last 7 days: ${days.map((d) => `${label(d.day)} ${d.spent}`).join(', ')}`} onMouseLeave={() => setHover(undefined)}>
          {days.map((d, i) => (
            <div key={d.day} class="ucol" onMouseEnter={() => setHover(i)}>
              <div class="ubar-wrap" style={{ height: `${H}px` }}>
                {hover === i && <div class="utip" role="presentation">{label(d.day)} · {d.spent} credit{d.spent === 1 ? '' : 's'}</div>}
                <div class={`ubar ${d.spent ? '' : 'zero'}`} style={{ height: d.spent ? `${Math.max(3, (d.spent / max) * H)}px` : '1px' }} />
              </div>
              <span class="ulab">{label(d.day)}</span>
            </div>
          ))}
        </div>
        <button class="link small" aria-expanded={showTable} onClick={() => setShowTable(!showTable)}>{showTable ? 'Hide table' : 'Show as table'}</button>
        {showTable && (
          <table class="utable small"><thead><tr><th scope="col">Day</th><th scope="col">Credits used</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}</td><td>{d.spent}</td></tr>)}</tbody></table>
        )}
      </>}
      {models.length > 0 && <>
        <h4>By model, last 7 days</h4>
        <ul class="umodels small">{models.map((m) => <li key={m.model}><span>{modelName(m.model)}</span><span class="muted">{m.answers} answer{m.answers === 1 ? '' : 's'} · {m.spent} credit{m.spent === 1 ? '' : 's'}</span></li>)}</ul>
      </>}
      {list.length > 0 ? <>
        <details class="uhist small"><summary>Recent activity</summary>
          <ul>{list.slice(-30).reverse().map((e, i) => (
            <li key={i}><span>{localDateTime(e.at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
              <span>{KIND[e.kind]}{e.search ? ' (web search)' : ''}{e.model ? ` · ${modelName(e.model)}` : ''}</span>
              <span class="num">{e.kind === 'spend' ? '−' : '+'}{e.credits}</span></li>
          ))}</ul>
        </details>
        <p class="small muted">This history is kept only on this device, encrypted. r0 cannot see it: credits are blind tokens, so the server never knows whose they are.
          {' '}<button class="link" onClick={async () => { if (confirm('Clear the usage history on this device? Your credits are not affected.')) { await credits.clearUsage(); setList([]); } }}>Clear history</button></p>
      </> : <p class="small muted">No usage yet. Each answer will show up here, on this device only.</p>}
    </section>
  );
}
