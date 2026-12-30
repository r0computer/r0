import { useEffect, useState } from 'preact/hooks';
import { sinceLast, type SinceLast, type Change } from '../lib/seen.ts';
import { actionLine, type LogDiff } from '../../../attest/src/deployLog.ts';
import { CHANGE_LABEL } from '../../../attest/src/facts.ts';
import type { Verified } from '../lib/verify.ts';
import { providerName, type Config } from '../lib/api.ts';
import { Icon, type IconName } from './icons.tsx';
import { checkDoc, checkWhy } from '../../../attest/src/checkDocs.ts';
import { freshness } from '../lib/freshness.ts';
import { strictMode } from '../lib/strict.ts';
import { plainTitle, plainNote, plainSummary, degradedLabel, onlyNotes, cap, countLine, BUG_LIMIT, BUG_LIMIT_DOC } from '../lib/plainChecks.ts';
import { localDateTime } from '../lib/localTime.ts';

/** Link from a check line to the docs section that explains it. */
/** Only https links from a check are shown (today they all come from local checks; this keeps it so). */
const safeLink = (l: { href: string }) => /^https:\/\/[^\s"<>]+$/.test(l.href);

export function DocLink({ href, what }: { href?: string; what: string }) {
  if (!href) return null;
  return <a class="small doclink" href={href} target="_blank" rel="noopener noreferrer" aria-label={`What this means: ${what} (opens the docs)`}>What this means</a>;
}

export function stateLabel(v?: { state: string; unreached?: boolean; summary?: string; checks?: { id: string; label?: string; status: any; detail?: string }[] }) {
  if (!v) return { cls: 'idle', text: 'Not verified yet', short: 'Not checked' };
  // U-nraskey: NVIDIA's service refused r0 (it wants an API key): no check failed, the GPUs are just not checked yet
  if (v.unreached && v.summary?.startsWith("Not checked yet: NVIDIA")) return { cls: 'warn', text: 'Not checked: NVIDIA refused the GPU check', short: 'Not checked' };
  if (v.unreached) return { cls: 'warn', text: 'Not checked: r0 could not be reached', short: 'Not checked' }; // U-offline: no check failed
  switch (v.state) {
    case 'verified': return { cls: 'ok', text: 'Verified: hardware enclave', short: 'Verified' };
    // U-panel: "Verified" when only provider-side notes remain; any check r0 could not complete keeps "Partly".
    case 'degraded': { const t = degradedLabel(v); return { cls: onlyNotes(v) ? 'ok' : 'warn', text: t, short: t }; }
    case 'demo': return { cls: 'demo', text: 'Demo mode: not private', short: 'Demo mode: not private' }; // never shortened
    default: return { cls: 'bad', text: 'Not verified: blocked', short: 'Blocked' };
  }
}

/** True on screens up to 480 px wide (follows rotation and resizing). */
export function useNarrow(): boolean {
  const q = typeof matchMedia === 'function' ? matchMedia('(max-width: 480px)') : undefined;
  const [n, setN] = useState(!!q?.matches);
  useEffect(() => { if (!q) return; const f = () => setN(q.matches); q.addEventListener?.('change', f); f(); return () => q.removeEventListener?.('change', f); }, []);
  return n;
}

/** The badge's full words (also the line's spoken label): busy states first, then stateLabel. */
export function badgeLong(v: Verified | undefined, busy: boolean | undefined, before?: { state: string }): string {
  const prev = busy && !v && before && (before.state === 'verified' || before.state === 'degraded');
  return busy ? (prev ? 'Verified · rechecking…' : 'Verifying enclave…') : stateLabel(v).text;
}

export function Badge({ v, busy, onClick, before, model }: { model?: string; v?: Verified; busy?: boolean; onClick: () => void; before?: { state: string } }) {
  const s = stateLabel(v);
  // P3: while the first check runs, say that this device verified this model before (the send still waits for it).
  const prev = busy && !v && before && (before.state === 'verified' || before.state === 'degraded');
  const [long, short] = busy ? (prev ? ['Verified · rechecking…', 'Rechecking…'] : ['Verifying enclave…', 'Checking…']) : [s.text, s.short];
  // U2: on narrow screens the short text leaves room for the model name; the sheet always gives the full state.
  const narrow = useNarrow();
  return (
    <button class={`badge ${busy ? 'busy' : s.cls}${prev ? ' prev' : ''}`} onClick={onClick} aria-label={`Verification details${model ? ` for ${model}` : ''}: ${long}`}>
      <span class="dot" />{narrow ? short : long}
    </button>
  );
}

const ICON: Record<string, IconName> = { pass: 'check', fail: 'cross', warn: 'alert', skip: 'dash' };

export function Checks({ checks }: { checks: { id: string; label: string; status: string; detail?: string; by: string; links?: { text: string; href: string }[] }[] }) {
  return (
    <ul class="checks">
      {checks.map((c) => (
        <li key={c.id} class={c.status}>
          <span class="ic"><Icon name={ICON[c.status] ?? 'dash'} size={12} label={c.status} /></span>
          <div>
            <div>{c.label}</div>
            {c.detail && <div class="mono small">{c.detail}</div>}
            {c.links?.some(safeLink) ? <div class="small">{c.links.filter(safeLink).map((l, i) => <>{i > 0 && ', '}<a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer">{l.text}</a></>)}</div> : null}
            <div class="small muted">checked by {c.by} <DocLink href={checkDoc(c.id)} what={c.label} /></div>
          </div>
        </li>
      ))}
    </ul>
  );
}

const STATUS_WORD: Record<string, string> = { pass: 'OK', fail: 'Failed', warn: 'Note', skip: 'Not checked' };

/** U-panel: one plain title per check with its status; the full label, technical detail, links and who checked it
 *  are folded under "Details". A failed check also shows its reason unfolded, so a failure is never hidden. */
/** U-explain: why the check matters. Not for a simulated check (the real check's reason would not be true of it). */
const why = (c: { id: string; label: string }) => (/simulated/i.test(c.label) && c.id !== 'demo' && c.id !== 'simulated' ? undefined : checkWhy(c.id));

export function PlainChecks({ checks }: { checks: { id: string; label: string; status: string; detail?: string; by: string; links?: { text: string; href: string }[] }[] }) {
  // REVIEW-B: the rows not done stand together under one title, each with its plain reason.
  const done = checks.filter((c) => c.status !== 'skip'), notDone = checks.filter((c) => c.status === 'skip');
  return (
    <>
      {done.length > 0 && <ul class="checks plain">{done.map(row)}</ul>}
      {notDone.length > 0 && <>
        <h3 class="not-done-title">Not done ({notDone.length})</h3>
        <ul class="checks plain not-done">{notDone.map(row)}</ul>
      </>}
    </>
  );
}

type Row = { id: string; label: string; status: string; detail?: string; by: string; links?: { text: string; href: string }[] };
function row(c: Row) {
  const note = plainNote(c as any);
  return (
    <li key={c.id + c.label} class={c.status}>
      <span class="ic"><Icon name={ICON[c.status] ?? 'dash'} size={12} label={c.status} /></span>
      <div class="pc">
        <div class="pc-head"><span>{plainTitle(c as any)}</span><span class={`pill ${c.status}`}>{STATUS_WORD[c.status] ?? c.status}</span></div>
        {note && c.status !== 'fail' && <div class="small">{cap(note)}.</div>}
        {c.status === 'fail' && c.detail && <div class="small fail-why">{c.detail}</div>}
        <details class="small pc-more">
          <summary>Details</summary>
          {why(c) && <p class="why">{why(c)}</p>}
          <div>{c.label}</div>
          {c.detail && <div class="mono small">{c.detail}</div>}
          {c.links?.some(safeLink) ? <div class="small">{c.links.filter(safeLink).map((l, i) => <>{i > 0 && ', '}<a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer">{l.text}</a></>)}</div> : null}
          <div class="muted">checked by {c.by} <DocLink href={checkDoc(c.id)} what={c.label} /></div>
        </details>
      </div>
    </li>
  );
}

const shortFact = (s: string) => (s.length > 44 ? `${s.slice(0, 20)}…${s.slice(-10)}` : s);
const day = (iso: string) => localDateTime(iso);

/** When this device last checked the enclave, and when it will check again (updates every 30 s). */
function Freshness({ v }: { v: Verified }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const text = freshness(v, strictMode(), now);
  return text ? <p class="small freshness">{text}</p> : null;
}

/** What changed in this model's measured software since this device last sent it a message. */
function SinceLastChat({ v }: { v: Verified }) {
  const [s, setS] = useState<SinceLast | null>();
  useEffect(() => { let live = true; sinceLast(v.model, v).then((x) => live && setS(x ?? null)).catch(() => live && setS(null)); return () => { live = false; }; }, [v.model, v.nonce]);
  if (!s) return null;
  const lines = (cs: Change[]) => <ul>{cs.map((c) => <li key={c.what}>{CHANGE_LABEL[c.what]}: <span class="mono">{shortFact(c.from)}</span> to <span class="mono">{shortFact(c.to)}</span></li>)}</ul>;
  return (
    <div class={`since-last ${s.changes.length ? 'callout' : ''}`} role="note">
      <h3>Since your last chat with this model</h3>
      {s.changes.length
        ? <><p>The enclave's measured software changed since you last used this model here ({day(s.lastAt)}). It still passed the checks above; the change is shown so you can decide.</p>{lines(s.changes)}</>
        : s.compared.length
          ? <p class="small">Same measured software as your last chat with this model ({day(s.lastAt)}): {s.compared.map((k) => CHANGE_LABEL[k].toLowerCase()).join(', ')}.</p>
          : s.earlier.length ? null : <p class="small">Nothing to compare with your last chat with this model ({day(s.lastAt)}): no measured part was checked both times.</p>}
      {!s.changes.length && s.earlier.length > 0 && <p class="small">This model runs on more than one enclave. This answer came from one whose {s.earlier.map((k) => CHANGE_LABEL[k].toLowerCase()).join(', ')} you already used here in the last week, so it is not shown as a change.</p>}
      {!s.changes.length && s.lastChange && <><p class="small">Earlier change, seen on {day(s.lastChange.at)} (compared with your chat on {day(s.lastChange.since)}):</p>{lines(s.lastChange.changes)}</>}
      {s.log && <DeployLogNote d={s.log} />}
      {s.lastLogChange && (!s.log || s.log.kind === 'same') && <DeployLogNote d={s.lastLogChange.diff} earlier={s.lastLogChange.at} />}
    </div>
  );
}

/** Item 144 (review 146): what the provider's deploy manager logged in this enclave since this device last sent to it. */
function DeployLogNote({ d, earlier }: { d: LogDiff; earlier?: string }) {
  const when = earlier ? `found when you sent on ${day(earlier)}, ` : '';
  if (d.kind === 'same') return <p class="small deploy-log">No new entries in this enclave's attested deploy log since your last chat ({d.count} entries).</p>;
  if (d.kind === 'too-long') return <p class="small deploy-log">This enclave's deploy log has {d.count} entries, too many for this device to compare with your last chat.</p>;
  if (d.kind === 'other-instance') return <p class="small deploy-log">This is a different enclave instance from your last chat ({day(d.since)}), so its deploy log ({d.count} entries) could not be compared.</p>;
  if (d.kind === 'restarted') return <p class="small deploy-log callout">{earlier ? `Earlier (${when.replace(/, $/, '')}): t` : 'T'}his enclave's attested deploy log did not continue the one seen at the chat before ({day(d.since)}: {d.before} entries then, {d.count} after). r0 cannot tell whether the deploy manager started a new log or history was removed.</p>;
  const shown = d.added.slice(-10);
  return (
    <div class="deploy-log">
      <p>{earlier ? `Earlier (${when.replace(/, $/, '')}): t` : 'T'}he provider's deploy manager logged {d.addedCount} new deploy action{d.addedCount === 1 ? '' : 's'} in this enclave since the chat before ({day(d.since)}). The log is signed in the enclave's quote; what the started images do is not checked, and changes made by other helper containers are not in this log:</p>
      <ul class="mono small">{shown.map((a, i) => <li key={i}>{actionLine(a)}</li>)}</ul>
      {d.addedCount > shown.length && <p class="small">{d.addedCount - shown.length} earlier ones not shown.</p>}
    </div>
  );
}

/** REVIEW-B: the sheet's heading gives both numbers, "Verified: 11 checks passed, 4 not done", and starts with the
 *  same word as the chip in the model list. */
export function sheetTitle(v?: Verified): string {
  if (v && (v.state === 'verified' || v.state === 'degraded') && !v.unreached && v.checks?.length) return `${stateLabel(v).text.replace(/:.*$/, '')}: ${countLine(v)}`;
  return stateLabel(v).text;
}

/** REVIEW-B: what the badge cannot see, right under the heading, never behind a link. */
export function BugLimit() {
  return <p class="small bug-limit">{BUG_LIMIT} <a href={BUG_LIMIT_DOC} target="_blank" rel="noopener noreferrer">What happened</a></p>;
}

/** `same`: how many providers r0 lists for this model (U-picker: one row per model, the sheet names the provider). */
export function VerifySheet({ v, cfg, onReverify, busy, same = 1, pick }: { v?: Verified; cfg: Config; onReverify: () => void; busy: boolean; same?: number; /** U-badge: opened from the model list, for a model that may not be the chat's */ pick?: { use?: () => void } }) {
  const id = v?.identity;
  const chain = cfg.chain;
  return (
    <div>
      <h2>{busy && !v ? 'Checking…' : sheetTitle(v)}</h2>
      {v?.state !== 'demo' && <BugLimit />}
      <p class={`plain-summary ${v?.state === 'failed' ? 'callout bad' : v?.state === 'demo' || (v?.state === 'degraded' && !onlyNotes(v)) ? 'callout' : ''}`} role="status">{busy && !v ? 'Your device is checking this model now. The result appears here.' : plainSummary(v)}</p>
      {v?.state === 'demo' && <p class="small">r0 has no confidential-inference provider connected yet. A <b>simulated</b> enclave on the r0 server answers. Messages are still encrypted end to end to that simulated enclave, but r0 runs it.</p>}
      {(v?.state === 'verified' || v?.state === 'degraded') && <p class="small muted">Before anything is sent, your device checks that the model runs inside verified hardware and encrypts your message to a key only that enclave holds. r0's servers only pass along ciphertext.</p>}
      {v?.provider && <p class="small operator"><b>Hardware operator:</b> {providerName(cfg, v.provider)}{v.state === 'demo' ? ' (simulated by r0, not verified hardware).' : '.'} {same > 1 ? 'Several providers run this model; r0 picked this one because it has the best check result here, then the fastest answers on this device. If it cannot answer, the same model at another checked provider answers and the checks say so.' : v.state === 'demo' ? null : 'The company running the verified server. It cannot read your messages; these checks are how you know.'}</p>}
      {v && <PlainChecks checks={v.checks} />}
      {v && v.state !== 'failed' && <SinceLastChat v={v} />}
      {id && (
        <details class="tech"><summary>Technical details</summary>
        <dl class="kv">
          <dt>Model</dt><dd>{v!.model}</dd>
          <dt>Provider</dt><dd>{id.provider}</dd>
          <dt>Hardware</dt><dd>{id.teeType}{id.gpuCount ? ` (${id.gpuCount} GPUs)` : ''}</dd>
          <dt>Enclave measurement</dt><dd class="mono">{id.measurement}</dd>
          {id.mrTd && <><dt>MRTD</dt><dd class="mono">{id.mrTd}</dd></>}
          {id.composeHash && <><dt>App compose hash</dt><dd class="mono">{id.composeHash}</dd></>}
          {id.e2eeKey && <><dt>Encryption key</dt><dd class="mono">{id.e2eeKey}</dd></>}
          {id.quoteHash && <><dt>Quote hash</dt><dd class="mono">{id.quoteHash}</dd></>}
          {id.codeRefs?.length ? <><dt>Deployed code (latest)</dt><dd class="mono small">{id.codeRefs.map((c) => `${c.commit.slice(0, 10)} ${c.file} [${c.services.join(',')}]`).join('\n')}</dd></> : null}
          <dt>Verified</dt><dd>{localDateTime(v!.verifiedAt)} by your device, fresh nonce {v!.nonce.slice(0, 12)}…</dd>
          <dt>Onchain record</dt>
          <dd>
            {v!.registry?.explorer ? <a href={v!.registry.explorer} target="_blank" rel="noopener noreferrer">Registry record #{v!.registry.recordId} on {v!.registry.network === 'base' ? 'Base' : 'Base Sepolia (testnet)'}</a>
              : v!.registry?.network === 'anvil-fork' ? `Recorded on a local anvil fork only (tx ${v!.registry.txHash?.slice(0, 12)}…), not public yet`
              : chain.note}
            {chain.registry && chain.explorer && <div class="small"><a href={`${chain.explorer}/address/${chain.registry}`} target="_blank" rel="noopener noreferrer">Registry contract</a>
              {chain.anchor && <> · <a href={`${chain.explorer}/address/${chain.anchor}`} target="_blank" rel="noopener noreferrer">Receipt anchor contract</a></>}
              {(chain.network === 'base' || chain.network === 'base-sepolia') && <> · <a href={`https://repo.sourcify.dev/${chain.chainId}/${chain.registry}`} target="_blank" rel="noopener noreferrer">Source code (exact match)</a></>}</div>}
          </dd>
        </dl>
        </details>
      )}
      <p class="small muted">What this does not prove: that the provider's software has no bugs, that hardware side channels are impossible, or anything about the data centre itself. See <a href="#/how">how it works</a>.</p>
      {v && <Freshness v={v} />}
      <button class={`btn ${pick ? 'ghost' : ''}`} disabled={busy} onClick={onReverify}>{busy ? 'Verifying…' : 'Re-verify now'}</button>
      {pick && <div class="sheet-use">
        <button class="btn" disabled={!pick.use} onClick={pick.use}>Use this model</button>
        {!pick.use && <p class="small muted">It cannot be used until it passes this device's check.</p>}
      </div>}
    </div>
  );
}
