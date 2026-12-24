// LCARD: the public side of a launch card (#/lc/<data>, or #/lc to open a file). Like a shared answer it opens its own
// small page: no account, no vault. The card is hostile input: it is decoded with hard limits, every receipt is checked
// here, the chain is read here through r0's relay, and the plan is drawn only after the checks passed. Text from the
// creator and from the token is drawn as text; links are not made clickable and pictures are never loaded.
import { useEffect, useState } from 'preact/hooks';
import { Mark } from './Brand.tsx';
import { Markdown } from './md.tsx';
import { FilePick } from './FilePick.tsx';
import { PlainChecks } from './Badge.tsx';
import type { Config } from '../lib/api.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import type { Check } from '../../../attest/src/types.ts';
import { checkCard, asShare, decodeCard, parseCard, type LaunchCard, type Opened, type Plan } from '../../../attest/src/launchCard.ts';
import type { Line, ChainFacts } from '../lib/launchChain.ts';

export interface LaunchResult { verdict: 'verified' | 'partly' | 'failed' | 'unchecked'; why: string; checks: Check[]; opened?: Opened; lines?: Line[]; facts?: ChainFacts; anchored?: string; token?: string }

const by = 'your device';

/** Every check a viewer runs: the card's own messages, the receipts (r0's keys, the enclave, the anchor), and with a
 *  token the chain: the plan's wallet signed, it launched or administers the token, and the plan is older than it. */
export async function checkLaunch(card: LaunchCard, cfg?: Config): Promise<LaunchResult> {
  const off = checkCard(card, by);
  if (!off.opened) return { verdict: 'failed', why: off.checks.at(-1)?.detail ?? 'the card does not hold together', checks: off.checks };
  const [{ verifyReceipt }, { shareVerdict, checkReply }] = await Promise.all([import('../lib/receiptVerify.ts'), import('../../../attest/src/share.ts')]);
  if (!cfg) return { verdict: 'unchecked', why: "r0's signing keys could not be loaded, so nothing could be checked. Try again in a moment.", checks: off.checks };
  const checks: Check[] = [...off.checks];
  let anchored: string | undefined;
  const parts = [card.plan, ...card.reviews];
  for (let i = 0; i < parts.length; i++) {
    const p = asShare(parts[i]);
    const res = await verifyReceipt(p.receipt as Receipt);
    const reply = i === 0 ? await checkReply(p, by) : undefined;
    const bind: Check = { id: 'shown', label: 'shown', status: 'pass', by };
    const v = shareVerdict(p, reply ? [...res.checks, reply] : res.checks, bind, cfg);
    const label = i === 0 ? "The plan's receipt is r0's, for an answer from a checked enclave" : `Review ${i}'s receipt is r0's, for an answer from a checked enclave`;
    const ok = v.verdict === 'verified' || (v.verdict === 'demo' && cfg.mode === 'demo');
    checks.push({ id: i === 0 ? 'lcard-receipt' : `lcard-review-${i}`, label, status: ok ? 'pass' : v.verdict === 'partly' ? 'warn' : 'fail', detail: v.why.replace(/\.$/, ''), by });
    if (i === 0 && res.anchor?.state === 'anchored') anchored = new Date(res.anchor.time * 1000).toISOString();
    if (i === 0 && reply) checks.push(reply);
  }
  const plan = off.opened.plan;
  checks.push(anchored
    ? { id: 'lcard-anchor', label: "The plan's receipt is anchored on Base", status: 'pass', detail: `in a batch at ${anchored.slice(0, 16).replace('T', ' ')} UTC`, by }
    : { id: 'lcard-anchor', label: "The plan's receipt is anchored on Base", status: 'warn', detail: 'not yet (r0 anchors receipts about once an hour); the time signed by r0 is used meanwhile', by });
  let lines: Line[] | undefined, facts: ChainFacts | undefined;
  if (card.token) {
    const [{ relayReader }, chain] = await Promise.all([import('../lib/walletInsight.ts'), import('../lib/launchChain.ts')]);
    const read = relayReader(cfg);
    try {
      facts = await chain.readToken(read, card.token.address, plan);
      const s = await chain.signedByPlanWallet(read, plan, card.token.address, card.plan.receipt.receiptHash, card.token.sig);
      checks.push({ id: 'lcard-sig', label: "The plan's launch wallet signed for this token", status: s.ok ? 'pass' : 'fail', detail: s.ok ? `${s.how}, wallet ${plan.wallet}` : s.why, by });
      const role = chain.walletRole(plan, facts);
      checks.push({ id: 'lcard-role', label: "The launch wallet launched this token or is its admin", status: role ? 'pass' : facts.code ? 'fail' : 'fail', detail: role ? `${plan.wallet} ${role}` : facts.code ? `${plan.wallet} did not deploy this token and no admin getter on it names that wallet: this may be someone else's token` : 'there is no contract at this address on Base', by });
      const t = chain.timeLine(off.opened.sealedAt, facts);
      checks.push({ id: 'lcard-time', label: 'The plan is older than the token', status: t.status, detail: t.detail, by });
      lines = chain.compareLines(plan, facts);
    } catch (e: any) {
      checks.push({ id: 'lcard-chain', label: 'Base could be read', status: 'warn', detail: `not now (${String(e?.message ?? e).slice(0, 120)}); the plan is shown, the token is not compared`, by });
    }
  }
  const bad = checks.find((c) => c.status === 'fail');
  if (bad) return { verdict: 'failed', why: `${bad.label}: ${bad.detail ?? 'failed'}.`, checks, ...(card.token ? { token: card.token.address } : {}) };
  const warn = checks.find((c) => c.status === 'warn' && c.id !== 'lcard-anchor');
  return { verdict: warn ? 'partly' : 'verified', why: warn ? `${warn.label}: ${warn.detail}.` : 'Every check passed on this device.', checks, opened: off.opened, lines, facts, anchored, ...(card.token ? { token: card.token.address } : {}) };
}

const TITLE = { verified: 'Checked on this device', partly: 'Partly checked', failed: 'Not verified', unchecked: 'Could not check this card now' } as const;
const day = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
const pct = (x: number) => `${x}%`;

function PlanList({ p }: { p: Plan }) {
  const rows: [string, string][] = [
    ['Name', p.name], ['Ticker', p.ticker], ['Launch wallet', p.wallet],
    ...(p.image ? [['Picture', p.image] as [string, string]] : []),
    ['Links', p.links.join('\n') || 'none'],
    ...(p.supply ? [['Supply', p.supply] as [string, string]] : []),
    ['Creator share', `${pct(p.share.percent)}${p.share.at.length ? ` at ${p.share.at.join(', ')}` : ''}`],
    ['Lock', p.lock ? `${pct(p.lock.percent)} until ${p.lock.until} at ${p.lock.at}` : 'none'],
    ['Fee use', p.fees || 'not stated'], ['Promises', p.promises || 'none'],
  ];
  return <dl class="lc-plan">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd class={/^0x|^https:|^ipfs:/.test(v) ? 'mono' : ''}>{v}</dd></div>)}</dl>;
}

export function LaunchCardPage() {
  const [res, setRes] = useState<LaunchResult>();
  const [busy, setBusy] = useState(false);
  const fromLink = /^#\/lc\/./.test(location.hash);
  const run = async (get: () => Promise<LaunchCard>) => {
    setBusy(true); setRes(undefined);
    try {
      const card = await get();
      let cfg: Config | undefined;
      try { const { loadConfig } = await import('../lib/api.ts'); cfg = await loadConfig(); } catch { /* offline */ }
      setRes(await checkLaunch(card, cfg));
    } catch (e: any) { setRes({ verdict: 'failed', why: String(e?.message ?? e), checks: [] }); }
    finally { setBusy(false); }
  };
  useEffect(() => { document.title = 'Launch card · r0'; if (fromLink) void run(() => decodeCard(location.hash)); }, []);
  const o = res?.opened;
  return (
    <div class="page share-page launch-card">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><span class="tag">Launch card</span></div>
      <h1>{o ? <>{o.plan.name} <span class="muted">${o.plan.ticker}</span></> : 'Launch card'}</h1>
      {busy && <p class="small muted" role="status">Checking on this device…</p>}
      {res && <div class={`share-verdict ${res.verdict === 'verified' ? 'verified' : res.verdict}`} role="status">
        <h2>{TITLE[res.verdict]}</h2>
        <p>{res.why}</p>
        {res.verdict === 'failed' && <p class="small">The plan is not shown: it could not be checked, so it may be made up.</p>}
        {res.verdict === 'unchecked' && <button class="btn ghost" onClick={() => void run(() => decodeCard(location.hash))}>Try again</button>}
      </div>}
      {o && <section class="lc-times small">
        <p>Plan sealed {day(o.sealedAt)} by {o.model} (time signed by r0){res?.anchored ? `, anchored on Base ${day(res.anchored)}` : ''}.</p>
        {res?.facts?.created && 'block' in res.facts.created && <p>Token created {day(new Date(res.facts.created.time * 1000).toISOString())}, Base block {res.facts.created.block}.</p>}
        {res?.token && <p class="mono lc-addr">Token {res.token}</p>}
        {!res?.token && <p>No token is named on this card yet: it shows a plan before launch.</p>}
      </section>}
      {o && <section><h2>The plan</h2><PlanList p={o.plan} /></section>}
      {o && res?.lines && <section>
        <h2>Plan and chain now</h2>
        <ul class="lc-lines">{res.lines.map((l) => <li key={l.label} class={`lc-line ${l.state.replace(' ', '-')}`}>
          <div class="lc-line-head"><b>{l.label}</b><span class="lc-state">{l.state}</span></div>
          <div class="small">Plan: <span class="lc-val">{l.plan}</span></div>
          <div class="small">Chain: <span class="lc-val">{l.chain}</span></div>
          <div class="small muted">Source: {l.source}</div>
        </li>)}</ul>
      </section>}
      {o && <section>
        <h2>What the AI warned about</h2>
        {o.rounds.length ? o.rounds.map((r, i) => <article key={i} class="lc-round">
          <div class="small muted">Review {i + 1} · {r.model} · {day(r.reviewedAt)}</div>
          {r.question && <p class="small lc-q">The creator asked: {r.question}</p>}
          <Markdown text={r.review} />
        </article>) : <p class="small">{o.closed ? `The creator did not open the drafts and reviews (${o.closed / 2} review${o.closed === 2 ? '' : 's'} before the final plan).` : 'The plan was sealed without a review.'}</p>}
      </section>}
      {o && o.rounds.length > 0 && <section>
        <h2>What the creator changed after the reviews</h2>
        {o.changes.length ? <ul class="lc-changes small">{o.changes.map((c) => <li key={c.field}><b>{c.field}</b>: <span class="lc-val">{c.from}</span> → <span class="lc-val">{c.to}</span></li>)}</ul> : <p class="small">Nothing: the final plan is the first draft.</p>}
      </section>}
      {o && <section class="share-limits small">
        <h2>What this card shows</h2>
        <p>It shows whether a plan was kept, not whether the token is good. It has no score, no price and no advice. The AI's review is not an audit.</p>
        <p>It shows only what the creator chose to show. A creator can make several plans with other wallets and show one; tokens can leave a wallet in ways this card cannot see; a lock contract's own rules are not read.</p>
        <p>Plans come from chats with open models in sealed hardware, with fixed instructions. r0 and the enclave saw only encrypted bytes; the receipts prove which text the creator's app recorded and when.</p>
      </section>}
      {res && res.checks.length > 0 && <section><h2>Checks on this device</h2><PlainChecks checks={res.checks} /></section>}
      {!fromLink && <section>
        <p>Open a launch card file. It is checked on this device and not sent anywhere.</p>
        <FilePick label="Choose launch card file" accept="application/json,.json" onFile={(f) => void run(async () => { if (f.size > 2_000_000) throw new Error('This file is larger than any r0 launch card.'); return parseCard(await f.text()); })} />
      </section>}
      <p class="small muted share-foot">r0 runs open models in sealed hardware that your device checks before anything is sent. <a href="/">r0</a></p>
    </div>
  );
}
