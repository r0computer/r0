// LCARD v2: the public side of a launch card (#/lc/<data>, the compact view #/lc/~<data>, the sample #/lc/sample, or
// #/lc to open a file). Like a shared answer it opens its own small page: no account, no vault. The card is hostile
// input: it is decoded with hard limits, every receipt is checked here, the chain is read here through r0's relay, and
// the plan is drawn only after the checks passed. Text from the creator and from the token is drawn as text; links are
// not made clickable and pictures are never loaded.
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useState } from 'preact/hooks';
import { Mark } from './Brand.tsx';
import { FilePick } from './FilePick.tsx';
import { CardView, day } from './LaunchCardView.tsx';
import type { Config } from '../lib/api.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import type { Check } from '../../../attest/src/types.ts';
import { checkCard, asShare, decodeCard, parseCard, earlier, SAMPLE_HASH, type LaunchCard, type Opened } from '../../../attest/src/launchCard.ts';
import type { Line, ChainFacts } from '../lib/launchChain.ts';

export interface LaunchResult { verdict: 'verified' | 'partly' | 'failed' | 'unchecked'; why: string; checks: Check[]; opened?: Opened; lines?: Line[]; facts?: ChainFacts; anchored?: string; token?: string; created?: string }

const by = 'your device';

/** Every check a viewer runs: the card's own messages, the receipts (r0's keys, the enclave, the anchor), and with a
 *  token the chain: the plan's wallet signed, it launched or administers the token, and the plan is older than it. */
export async function checkLaunch(card: LaunchCard, cfg?: Config): Promise<LaunchResult> {
  const off = checkCard(card, by);
  if (!off.opened) return { verdict: 'failed', why: off.checks.at(-1)?.detail ?? 'the card does not hold together', checks: off.checks };
  const [{ verifyReceipt }, { shareVerdict }] = await Promise.all([import('../lib/receiptVerify.ts'), import('../../../attest/src/share.ts')]);
  if (!cfg) return { verdict: 'unchecked', why: "r0's signing keys could not be loaded, so nothing could be checked. Try again in a moment.", checks: off.checks };
  const checks: Check[] = [...off.checks];
  let anchored: string | undefined;
  const parts = [card.lock, ...card.turns];
  const bad: string[] = [], partly: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = asShare(parts[i]);
    const res = await verifyReceipt(p.receipt as Receipt);
    const v = shareVerdict(p, res.checks, { id: 'shown', label: 'shown', status: 'pass', by }, cfg);
    const ok = v.verdict === 'verified' || (v.verdict === 'demo' && cfg.mode === 'demo');
    if (i === 0) {
      checks.push({ id: 'lcard-receipt', label: "The plan's receipt is r0's, for an answer from a checked enclave", status: ok ? 'pass' : v.verdict === 'partly' ? 'warn' : 'fail', detail: v.why.replace(/\.$/, ''), by });
      if (res.anchor?.state === 'anchored') anchored = new Date(res.anchor.time * 1000).toISOString();
    } else if (!ok) (v.verdict === 'partly' ? partly : bad).push(`answer ${i}: ${v.why.replace(/\.$/, '')}`);
  }
  if (card.turns.length) checks.push({ id: 'lcard-turns', label: "Every AI answer on the card has r0's receipt from a checked enclave", status: bad.length ? 'fail' : partly.length ? 'warn' : 'pass', detail: bad.length ? bad[0] : partly.length ? partly[0] : `${card.turns.length} answer${card.turns.length === 1 ? '' : 's'}`, by });
  const plan = off.opened.plan;
  checks.push(anchored
    ? { id: 'lcard-anchor', label: "The plan's receipt is anchored on Base", status: 'pass', detail: `in a batch at ${day(anchored)}`, by }
    : { id: 'lcard-anchor', label: "The plan's receipt is anchored on Base", status: 'warn', detail: 'not yet (r0 usually anchors receipts within a minute); the time signed by r0 is used meanwhile', by });
  let lines: Line[] | undefined, facts: ChainFacts | undefined, created: string | undefined;
  if (card.token) {
    const [{ relayReader }, chain] = await Promise.all([import('../lib/walletInsight.ts'), import('../lib/launchChain.ts')]);
    const read = relayReader(cfg);
    try {
      facts = await chain.readToken(read, card.token.address, plan);
      const s = await chain.signedByPlanWallet(read, plan, card.token.address, card.lock.receipt.receiptHash, card.token.sig);
      checks.push({ id: 'lcard-sig', label: "The plan's launch wallet signed for this token", status: s.ok ? 'pass' : 'fail', detail: s.ok ? `${s.how}, wallet ${plan.wallet}` : s.why, by });
      const role = chain.walletRole(plan, facts);
      checks.push({ id: 'lcard-role', label: 'The launch wallet launched this token or is its admin', status: role ? 'pass' : 'fail', detail: role ? `${plan.wallet} ${role}` : facts.code ? `${plan.wallet} did not deploy this token and no admin getter on it names that wallet: this may be someone else's token` : 'there is no contract at this address on Base', by });
      const t = chain.timeLine(off.opened.lockedAt, facts);
      checks.push({ id: 'lcard-time', label: 'The plan is older than the token', status: t.status, detail: t.detail, by });
      lines = chain.compareLines(plan, facts);
      if (facts.created && 'block' in facts.created) created = new Date(facts.created.time * 1000).toISOString();
    } catch (e: any) {
      checks.push({ id: 'lcard-chain', label: 'Base could be read', status: 'warn', detail: `not now (${String(e?.message ?? e).slice(0, 120)}); the plan is shown, the token is not compared`, by });
    }
  }
  const tk = card.token ? { token: card.token.address } : {};
  const fail = checks.find((c) => c.status === 'fail');
  if (fail) return { verdict: 'failed', why: `${fail.label}: ${fail.detail ?? 'failed'}.`, checks, ...tk };
  const warn = checks.find((c) => c.status === 'warn' && c.id !== 'lcard-anchor');
  return { verdict: warn ? 'partly' : 'verified', why: warn ? `${warn.label}: ${warn.detail}.` : 'Every check passed on this device.', checks, opened: off.opened, lines, facts, anchored, created, ...tk };
}

const TITLE = { verified: 'Checked on this device', partly: 'Partly checked', failed: 'Not verified', unchecked: 'Could not check this card now' } as const;

/** Paste another card that names the same token or name: which plan has the earlier record. Nothing more. */
function Compare({ mine, cfg }: { mine: LaunchResult; cfg?: Config }) {
  const [text, setText] = useState(''); const [out, setOut] = useState(''); const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true); setOut('');
    try {
      const { card } = await decodeCard(text.trim());
      const other = await checkLaunch(card, cfg);
      if (!other.opened) { setOut(`The other card did not pass its checks (${other.why}), so it is not compared.`); return; }
      const a = mine.opened!, b = other.opened;
      const sameName = a.plan.name.chosen.ticker === b.plan.name.chosen.ticker || a.plan.name.chosen.name.toLowerCase() === b.plan.name.chosen.name.toLowerCase();
      const w = earlier(a, b);
      setOut(`${sameName ? 'Both plans use the same name or ticker. ' : 'The two plans have different names and tickers. '}`
        + (w === 'same' ? 'Both records have the same time.' : `This plan's record (${day(a.lockedAt)}) is ${w === 'this' ? 'earlier' : 'later'} than the other (${day(b.lockedAt)}).`)
        + ' That is all this shows: not who had the idea first, and not which token is real.');
    } catch (e: any) { setOut(String(e?.message ?? e)); } finally { setBusy(false); }
  }
  return (
    <details class="lc-compare">
      <summary>Another card uses this name?</summary>
      <p class="small">Paste its link. This device checks it and says which plan has the earlier record, nothing more.</p>
      <div class="lc-field"><label for="lc-other">Other card link</label><input id="lc-other" {...CODE_FIELD} class="mono" enterkeyhint="go" value={text} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && text.trim()) { e.preventDefault(); void run(); } }} onInput={(e) => setText((e.target as HTMLInputElement).value)} autocomplete="off" /></div>
      <button class="btn ghost" disabled={busy || !text.trim()} onClick={run}>{busy ? 'Checking…' : 'Compare records'}</button>
      {out && <p class="small" role="status">{out}</p>}
    </details>
  );
}

export function LaunchCardPage() {
  const [res, setRes] = useState<LaunchResult>();
  const [busy, setBusy] = useState(false);
  const [embed, setEmbed] = useState(false);
  const [cfg, setCfg] = useState<Config>();
  const sample = location.hash === SAMPLE_HASH;
  const fromLink = !sample && /^#\/lc\/./.test(location.hash);
  const run = async (get: () => Promise<{ card: LaunchCard; embed: boolean }>) => {
    setBusy(true); setRes(undefined);
    try {
      const { card, embed: e } = await get();
      setEmbed(e);
      let c: Config | undefined;
      try { const { loadConfig } = await import('../lib/api.ts'); c = await loadConfig(); setCfg(c); } catch { /* offline */ }
      setRes(await checkLaunch(card, c));
    } catch (e: any) { setRes({ verdict: 'failed', why: String(e?.message ?? e), checks: [] }); }
    finally { setBusy(false); }
  };
  const [smp, setSmp] = useState<typeof import('../lib/launchSample.ts').SAMPLE>();
  useEffect(() => {
    document.title = 'Launch card · r0';
    if (sample) void import('../lib/launchSample.ts').then((m) => setSmp(m.SAMPLE));
    else if (fromLink) void run(() => decodeCard(location.hash));
  }, []);
  const o = res?.opened;
  if (sample) return (
    <div class="page share-page launch-card">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><span class="tag">Launch card</span></div>
      <h1 class="sr-only">Sample launch card</h1>
      <p class="small callout" role="note">Sample: an invented token. Nothing on this card was checked; a real card is checked on your device when it opens.</p>
      {smp && <CardView o={smp.o} lines={smp.lines} anchored={smp.anchored} token={smp.token} created={smp.created} sample />}
      <p><a class="btn" href="#/launch">Plan a token</a></p>
    </div>
  );
  const verdict = res && <div class={`share-verdict ${res.verdict === 'verified' ? 'verified' : res.verdict}`} role="status">
    <h2>{TITLE[res.verdict]}</h2>
    <p>{res.why}</p>
    {res.verdict === 'failed' && <p class="small">The plan is not shown: it could not be checked, so it may be made up.</p>}
    {res.verdict === 'unchecked' && <button class="btn ghost" onClick={() => void run(() => decodeCard(location.hash))}>Try again</button>}
  </div>;
  if (embed && o) return (
    <div class="lc-embed">
      <h1 class="sr-only">Launch card</h1>
      <CardView o={o} lines={res!.lines} anchored={res!.anchored} token={res!.token} created={res!.created} checks={res!.checks} />
      <p class="small muted lc-embed-foot">{TITLE[res!.verdict]} by this device · <a href={location.href.replace('#/lc/~', '#/lc/')} target="_blank" rel="noopener noreferrer">open on r0</a></p>
    </div>
  );
  return (
    <div class="page share-page launch-card">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><span class="tag">Launch card</span></div>
      {fromLink && <h1 class="sr-only">Launch card</h1>}
      {busy && <p class="small muted" role="status">Checking on this device…</p>}
      {(!o || res?.verdict !== 'verified') && verdict}
      {o && res?.verdict === 'verified' && <p class="small lc-ok" role="status">Checked on this device: the receipts, the AI's answers{res.token ? ', the launch wallet and the chain' : ''}.</p>}
      {o && <CardView o={o} lines={res!.lines} anchored={res!.anchored} token={res!.token} created={res!.created} checks={res!.checks} />}
      {o && <Compare mine={res!} cfg={cfg} />}
      {!fromLink && <section>
        <h1>Launch card</h1>
        <p>Open a launch card file. It is checked on this device and not sent anywhere.</p>
        <FilePick label="Choose launch card file" accept="application/json,.json" onFile={(f) => void run(async () => { if (f.size > 2_000_000) throw new Error('This file is larger than any r0 launch card.'); return { card: parseCard(await f.text()), embed: false }; })} />
        <p class="small"><a href={SAMPLE_HASH}>See a sample card</a></p>
      </section>}
      <p class="small muted share-foot">r0 runs open models in hardware enclaves that your device checks before anything is sent. <a href="/">r0</a></p>
    </div>
  );
}
