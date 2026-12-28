// LCARD v2: the card itself, about 360 px wide, small enough for a token page. Per field: what the AI suggested and
// what the creator chose (or "kept"), warnings the creator did not follow, the planned time with the Base record, and
// after launch "as planned", "changed" or "unknown" per promise. Reasons, the AI's last check, the checks and the
// limits sit behind one tap. No score, no price, no "safe". All text is drawn as text; links are never made clickable.
import type { Opened, Row, FieldKey } from '../../../attest/src/launchCard.ts';
import { FIELD_LABEL, showVal, NOTHING_PROMISED } from '../../../attest/src/launchCard.ts';
import type { Line } from '../lib/launchChain.ts';
import type { Check } from '../../../attest/src/types.ts';
import { PlainChecks } from './Badge.tsx';

export const day = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
const LINES: Record<FieldKey, string[]> = { name: ['Name', 'Ticker'], about: [], picture: [], share: ['Creator share'], lock: ['Lock'], fees: ['Fee split'] };
const STATE = { 'as planned': 'kept', changed: 'changed', unknown: 'unknown' } as const;

export interface CardViewProps {
  o: Opened;
  lines?: Line[];
  anchored?: string;
  token?: string;
  created?: string;
  checks?: Check[];
  sample?: boolean;
  /** the creator's own preview before any card exists */
  draft?: boolean;
}

function FieldRow({ r, lines }: { r: Row; lines?: Line[] }) {
  const ls = lines?.filter((l) => LINES[r.field].includes(l.label)) ?? [];
  const st = ls.length ? (ls.some((l) => l.state === 'changed') ? 'changed' : ls.every((l) => l.state === 'as planned') ? 'as planned' : 'unknown') : undefined;
  return (
    <li class="lcv-row">
      <div class="lcv-head"><span class="lcv-label">{FIELD_LABEL[r.field]}</span>{st && <span class={`lcv-state ${st.replace(' ', '-')}`}>{STATE[st]}</span>}</div>
      {r.ai !== undefined
        ? r.kept
          ? <p class="lcv-val"><span class="muted">AI suggested, creator kept:</span> {showVal(r.field, r.chosen as never)}</p>
          : <><p class="lcv-val"><span class="muted">AI suggested:</span> {showVal(r.field, r.ai as never)}</p>
              <p class="lcv-val"><span class="muted">Creator chose:</span> {showVal(r.field, r.chosen as never)}</p></>
        : <p class="lcv-val"><span class="muted">Creator wrote (no AI suggestion):</span> {showVal(r.field, r.chosen as never)}</p>}
      {r.warn && (r.ignored
        ? <p class="lcv-warn">AI warned: {r.warn} <span class="muted">The creator kept this.</span></p>
        : <p class="lcv-warn heeded"><span class="muted">AI warned about {showVal(r.field, r.warnOn as never)}:</span> {r.warn} <span class="muted">The creator changed it.</span></p>)}
    </li>
  );
}

export function CardView(p: CardViewProps) {
  const { o } = p;
  const n = o.plan.name.chosen;
  const ignored = o.rows.filter((r) => r.warn && r.ignored).length;
  const LABEL: Record<string, string> = { Picture: 'Picture address', Links: 'Links', 'What buyers were told': 'What buyers were told' };
  const extra = p.lines?.filter((l) => LABEL[l.label]) ?? [];
  return (
    <article class="lcv" aria-label={`Launch card for ${n.name}`}>
      <header class="lcv-top">
        <div class="lcv-title"><b>{n.name}</b> <span class="muted">${n.ticker}</span></div>
        {p.sample ? <span class="tag">Sample</span> : p.draft ? <span class="tag">Your plan</span> : <span class="tag">Launch card</span>}
      </header>
      <p class="lcv-about">{o.plan.about.chosen}</p>
      <p class="lcv-time small">Planned {day(o.lockedAt)} with {o.model}. {p.anchored ? `Record on Base ${day(p.anchored)}.` : 'Record on Base usually within a minute.'}</p>
      {p.token && <p class="lcv-time small mono">Token {p.token.slice(0, 8)}…{p.token.slice(-6)}{p.created ? `, created ${day(p.created)}` : ''}</p>}
      {!p.token && !p.draft && <p class="lcv-time small">Before launch: no token is named yet.</p>}
      {ignored > 0 && <p class="lcv-sum small">{ignored} AI warning{ignored === 1 ? '' : 's'} not followed.</p>}
      <ul class="lcv-rows">{o.rows.map((r) => <FieldRow key={r.field} r={r} lines={p.lines} />)}</ul>
      {extra.length > 0 && <ul class="lcv-rows lcv-after" aria-label="After launch">{extra.map((l) => <li key={l.label} class="lcv-row">
        <div class="lcv-head"><span class="lcv-label">{LABEL[l.label]}</span><span class={`lcv-state ${l.state.replace(' ', '-')}`}>{STATE[l.state]}</span></div>
      </li>)}</ul>}
      <p class="lcv-val small"><span class="muted">Told buyers:</span> {o.plan.promises === NOTHING_PROMISED ? 'nothing promised' : o.plan.promises}</p>
      <p class="lcv-foot small muted">Shows whether a plan was kept, not whether the token is good. No score, no price, no advice.</p>
      <details class="lcv-more">
        <summary>Details</summary>
        <h3>Why the AI suggested each part</h3>
        <ul class="small">{o.rows.filter((r) => r.why).map((r) => <li key={r.field}><b>{FIELD_LABEL[r.field]}:</b> {r.why}</li>)}</ul>
        {o.check && <>
          <h3>The AI's last check before the plan was locked</h3>
          {o.check.points.length
            ? <ol class="small">{o.check.points.map((x, i) => <li key={i}><b>{x.title}.</b> {x.why} <span class="muted">Suggested: {x.fix}</span></li>)}</ol>
            : <p class="small">{o.check.ok}</p>}
        </>}
        {(p.lines?.length ?? 0) > 0 && <>
          <h3>Plan and chain now</h3>
          <ul class="lc-lines">{p.lines!.map((l) => <li key={l.label} class={`lc-line ${l.state.replace(' ', '-')}`}>
            <div class="lc-line-head"><b>{l.label}</b><span class="lc-state">{STATE[l.state]}</span></div>
            <div class="small">Plan: <span class="lc-val">{l.plan}</span></div>
            <div class="small">Chain: <span class="lc-val">{l.chain}</span></div>
            <div class="small muted">Source: {l.source}</div>
          </li>)}</ul>
        </>}
        {extra.length === 0 && o.plan.links.length > 0 && <p class="small">Links in the plan: <span class="mono lc-val">{o.plan.links.join(' ')}</span></p>}
        <h3>What this card shows</h3>
        <ul class="small">
          <li>Each suggestion and warning is the AI's own answer, with its own receipt, under fixed instructions. The AI answered the creator's description of the token, which is not shown; a creator can ask many times.</li>
          <li>The plan record cannot be changed after it was locked: its receipt is signed by r0 and goes on Base in the next batch, usually within a minute. Nothing else of the plan is on Base.</li>
          <li>It shows only what the creator chose to show. A creator can make several plans and show one; tokens can leave a wallet in ways this card cannot see; a lock contract's own rules are not read.</li>
          <li>The AI's words are not an audit. If another card names the same token, this card can only say which plan has the earlier record.</li>
        </ul>
        {p.checks && p.checks.length > 0 && <><h3>Checks on this device</h3><PlainChecks checks={p.checks} /></>}
      </details>
    </article>
  );
}
