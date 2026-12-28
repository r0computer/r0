// BOX-page: agents.r0.computer/blackbox. Pick a made-up moment, the example agent decides through r0 (a live run while
// the day's limit lasts, else the last real record of that moment, said so), then the record opens and is checked on
// this device; the visitor may change the decision and watch the check fail, then put it back.
import { BOX_MOMENTS, decisionOf } from '../../cli/src/boxMoments.ts';
import type { Receipt } from '../../attest/src/receipt.ts';
import { receiptLink } from '../../attest/src/receiptLink.ts';
import { watchUntil, waitingWords, type WatchOpts } from '../../attest/src/anchorWatch.ts';

export const API = 'https://api.r0.computer/v1/demo/box';
export interface BoxRecord { id: number; moment: number; at: string; model: string; ms: number; receipt: Receipt }
export interface BoxState { limit: number; used: number; left: number; perVisitor: number; canRun: boolean; why?: string; signer: string; nextAt?: number; /** ANCHOR-1min: the interval between rounds (ms) */ every?: number; records: (BoxRecord | null)[] }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const when = (iso: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : iso);
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

/** Why a live run did not happen, in plain words, followed by what is shown instead. */
export function fallbackWords(why: string | undefined, error: string | undefined, rec: BoxRecord | null, limit: number): string {
  const head = why === 'daily_limit' ? `Today's ${limit} live runs are used up`
    : why === 'running' ? "Another visitor's run is going on right now"
    : why === 'caller_limit' ? 'You have had your live runs for today; others get a turn too'
    : why === 'not_set_up' ? 'Live runs are not switched on yet'
    : why === 'offline' ? 'r0 could not be reached'
    : `The live run did not go through${error ? ` (${error.replace(/\.$/, '')})` : ''}`;
  return rec ? `${head}, so this is a real earlier run from ${when(rec.at)}.` : `${head}, and this moment has no earlier run to show yet. Try another moment.`;
}

export function quotaWords(s: BoxState | undefined): string {
  if (!s) return '';
  if (s.why === 'not_set_up') return 'Live runs are not switched on yet: each moment shows a real earlier run.';
  if (s.why === 'daily_limit' || !s.left) return `Today's ${s.limit} live runs are used up: each moment shows a real earlier run. New live runs from 00:00 UTC.`;
  return `${s.left} of ${s.limit} live runs left today, at most ${s.perVisitor} for you. After that, each moment shows a real earlier run.`;
}

/** A changed decision for the "try to change the record" step: the opposite of what the agent did. */
export function changedAnswer(answer: string): string {
  const d = decisionOf(answer);
  const other = /do nothing/i.test(d) ? 'SELL ALL OF IT NOW' : 'DO NOTHING';
  return /DECISION:/i.test(answer) ? answer.replace(/(DECISION:\**\s*)(.+)/i, `$1${other}`) : `DECISION: ${other}`;
}

/** The user message of the record: the rule and the market the agent was given. */
export function toldText(r: Receipt): string {
  const m = r.content?.messages ?? [];
  for (let i = m.length - 1; i >= 0; i--) if (m[i].role === 'user') return m[i].content;
  return '';
}

function mount() {
  let state: BoxState | undefined, rec: BoxRecord | null = null, edited: string | undefined, busy = false, seq = 0;
  const moments = $('moments'), status = $('state'), quota = $('quota');
  const cards = BOX_MOMENTS.map((m, i) => {
    const b = el('button', 'moment') as HTMLButtonElement;
    b.type = 'button'; b.setAttribute('aria-pressed', 'false');
    b.append(el('span', 'm-title', m.title), el('span', 'm-rule', `Rule: ${m.rule}`), el('span', 'm-now', `Now: ${m.now}`));
    b.addEventListener('click', () => pick(i));
    moments.append(b);
    return b;
  });

  const load = async () => {
    try { const r = await fetch(API, { cache: 'no-store' }); if (r.ok) state = await r.json(); } catch { /* shown when a moment is picked */ }
    quota.textContent = quotaWords(state);
  };
  void load();

  async function pick(i: number) {
    if (busy) return;
    busy = true;
    cards.forEach((c, j) => { c.setAttribute('aria-pressed', String(i === j)); c.disabled = true; });
    const me = ++seq;
    let shown: BoxRecord | null = null, line = '';
    if (state && !state.canRun) { shown = state.records[i]; line = fallbackWords(state.why, undefined, shown, state.limit); }
    else {
      status.textContent = 'The agent is asking the model inside its checked enclave… (a few seconds)';
      try {
        const r = await fetch(`${API}/run?moment=${i}`, { method: 'POST', cache: 'no-store' });
        const j: any = await r.json().catch(() => ({}));
        if (r.ok && j.record) { shown = j.record; line = `Live run, just now: ${shown!.model} answered in ${(shown!.ms / 1000).toFixed(1)} s.`; }
        else { shown = j.record ?? state?.records[i] ?? null; line = fallbackWords(j.why, typeof j.error === 'string' ? j.error : undefined, shown, state?.limit ?? 40); }
      } catch { shown = state?.records[i] ?? null; line = fallbackWords('offline', undefined, shown, state?.limit ?? 40); }
      void load();
    }
    if (me !== seq) return;
    status.textContent = line;
    busy = false;
    cards.forEach((c) => (c.disabled = false));
    if (shown) await open(shown);
  }

  async function open(r: BoxRecord) {
    rec = r; edited = undefined;
    const rc = r.receipt;
    $('open').hidden = false;
    $('r-when').textContent = when(rc.core.answeredAt);
    $('r-model').textContent = `${rc.core.model}. Verified: hardware enclave, checked before the question was sent.`;
    $('r-told').textContent = toldText(rc);
    $('r-all').textContent = (rc.content?.messages ?? []).map((m) => `${m.role}:\n${m.content}`).join('\n\n');
    $('r-receipt').textContent = short(rc.receiptHash);
    ($('proof') as HTMLAnchorElement).href = receiptLink(rc);
    showDecision();
    $('h-open').focus({ preventScroll: false });
    await check(true);
    watchBase(r);
  }

  // BOX-base: a record not on Base yet turns to yes while the page is open. It looks again at the black box's public
  // state (the same for every visitor) every 10 s while the tab is visible, for at most 10 minutes.
  let watching: { stop: () => void } | undefined;
  function watchBase(r: BoxRecord) {
    watching?.stop(); watching = undefined;
    if (r.receipt.anchor) return;
    const mine = (s: BoxState | undefined) => s?.records?.[r.moment]?.receipt?.receiptHash === r.receipt.receiptHash ? s.records[r.moment] : null;
    watching = watchUntil<BoxState | undefined>({
      poll: async () => { const x = await fetch(API, { cache: 'no-cache' }); return x.ok ? await x.json() : undefined; },
      done: (s) => !!mine(s)?.receipt.anchor || rec !== r,
      onResult: (s) => {
        if (rec !== r) return;
        if (s) state = { ...s };
        const got = mine(s);
        if (got?.receipt.anchor) { rec = { ...r, receipt: { ...r.receipt, anchor: got.receipt.anchor } }; void check(true).then(() => { $('base-say').textContent = 'The record is on Base now.'; }); return; }
        if (edited === undefined) { const b = $('r-base'); const w = waitingWords(s?.nextAt !== undefined ? { nextAt: s.nextAt, every: s.every } : undefined, Date.now()); const t = `${w.onBase} Leave this page open.`; if (b.textContent !== t) b.textContent = t; }
      },
      onExpire: () => { if (rec === r && edited === undefined) $('r-base').textContent = 'Not on Base yet after 10 minutes of looking. Pick this moment again later to look again.'; },
      visible: () => document.visibilityState !== 'hidden',
      onVisibility: (cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb); },
      ...(globalThis as { r0BoxWatch?: Partial<WatchOpts<BoxState | undefined>> }).r0BoxWatch,
    });
  }

  function showDecision() {
    const answer = edited ?? rec!.receipt.content!.answer;
    const p = $('r-decided');
    p.replaceChildren(el('strong', '', decisionOf(answer)));
    const why = /WHY:\**\s*(.+)/i.exec(answer)?.[1]?.replace(/\*+/g, '');
    if (why) p.append(el('span', 'why', why.trim()));
    else if (decisionOf(answer) !== answer.trim()) p.append(el('span', 'why', answer.trim()));
    $('edit').hidden = edited === undefined;
    p.hidden = edited !== undefined;
    $('tamper').hidden = edited !== undefined;
    $('restore').hidden = edited === undefined;
    $('box').classList.toggle('changed', edited !== undefined);
  }

  let checking = 0;
  async function check(withBase = false) {
    if (!rec || !state) {
      if (!state) await load();
      if (!state) { $('verdict').textContent = 'The check needs r0\'s published receipt key, which could not be loaded. Try again.'; return; }
    }
    const me = ++checking;
    const { checkRecord, onBase } = await import('./boxCheck.ts');
    const r: Receipt = edited === undefined ? rec!.receipt : { ...rec!.receipt, content: { ...rec!.receipt.content!, answer: edited } };
    const lines = checkRecord(r, state!.signer);
    if (me !== checking) return;
    const ok = lines.every((l) => l.ok);
    const v = $('verdict');
    v.className = 'verdict ' + (ok ? 'pass' : 'fail');
    v.textContent = ok ? 'Check on this device: PASSES. This is the record as the agent made it.' : 'Check on this device: FAILS. ' + lines.find((l) => !l.ok)!.text;
    $('checks').replaceChildren(...lines.map((l) => { const li = el('li', l.ok ? 'ok' : 'bad'); li.append(el('span', 'mark', l.ok ? 'pass' : 'fail'), el('span', '', l.text)); return li; }));
    const changed = edited !== undefined && edited !== rec!.receipt.content!.answer;
    if (withBase || edited !== undefined) {
      const b = $('r-base');
      if (changed) { b.textContent = 'No: the changed record is not the one r0 wrote to Base.'; return; }
      b.textContent = 'Reading Base…';
      const o = await onBase(r, state!.nextAt);
      if (me !== checking) return;
      b.replaceChildren(el('span', '', o.text));
      if (o.href) { const a = el('a', '', 'Transaction') as HTMLAnchorElement; a.href = o.href; a.rel = 'noopener'; b.append(' ', a); }
    }
  }

  let t: ReturnType<typeof setTimeout> | undefined;
  const area = $('r-edit') as HTMLTextAreaElement;
  $('tamper').addEventListener('click', () => {
    edited = changedAnswer(rec!.receipt.content!.answer);
    area.value = edited;
    showDecision();
    area.focus();
    void check();
  });
  area.addEventListener('input', () => { edited = area.value; clearTimeout(t); t = setTimeout(() => void check(), 150); });
  $('restore').addEventListener('click', () => { edited = undefined; showDecision(); $('tamper').focus(); void check(true); });
}

if (typeof document !== 'undefined' && document.getElementById('moments')) mount();
