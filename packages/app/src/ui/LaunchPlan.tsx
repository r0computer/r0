// LCARD: the creator's side of a launch card (#/launch, unlisted). The plan is written in a form and reviewed in a
// Verified chat with fixed instructions; the final plan is sent once and read back, and that answer's receipt covers it.
// The chat is kept in the encrypted vault on this device only (one plan at a time). r0 never creates, sells, promotes
// or trades a token here and never signs anything: the creator's own wallet signs one message at launch.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Markdown } from './md.tsx';
import { Mark } from './Brand.tsx';
import { Icon } from './icons.tsx';
import type { Config } from '../lib/api.ts';
import { startModel } from '../lib/api.ts';
import * as vault from '../lib/vault.ts';
import { newChat, type Chat, type Msg } from '../lib/chats.ts';
import { runTurn } from '../lib/send.ts';
import { openModelsOnly } from '../../../attest/src/modelPolicy.ts';
import { LCARD_SYSTEM, LIMITS, planError, reviewMessage, finalMessage, parsePlanMessage, readbackMatches, makeCard, withToken, encodeCard, signText, MAX_CARD_LINK, type Plan } from '../../../attest/src/launchCard.ts';
import { saveFile, sizeLabel } from '../lib/download.ts';

const KEY = 'lcard-v1';
interface Stored { chat: Chat }

interface Form { wallet: string; name: string; ticker: string; image: string; links: string; supply: string; share: string; shareAt: string; lockPct: string; lockUntil: string; lockAt: string; fees: string; promises: string }
const EMPTY: Form = { wallet: '', name: '', ticker: '', image: '', links: '', supply: '', share: '', shareAt: '', lockPct: '', lockUntil: '', lockAt: '', fees: '', promises: '' };
const lines = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/** The form as a plan, or the first thing wrong with it in plain words. */
export function formPlan(f: Form): { plan?: Plan; why?: string } {
  const num = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace('%', '')));
  const p: any = { v: 1, wallet: f.wallet.trim().toLowerCase(), name: f.name.trim(), ticker: f.ticker.trim().replace(/^\$/, ''), links: lines(f.links),
    share: { percent: num(f.share), at: lines(f.shareAt).map((a) => a.toLowerCase()) }, fees: f.fees.trim(), promises: f.promises.trim() };
  if (f.image.trim()) p.image = f.image.trim();
  if (f.supply.trim()) p.supply = f.supply.trim().replace(/[,_ ]/g, '');
  if (f.lockPct.trim() || f.lockUntil.trim() || f.lockAt.trim()) p.lock = { percent: num(f.lockPct), until: f.lockUntil.trim(), at: f.lockAt.trim().toLowerCase() };
  const why = planError(p);
  return why ? { why: why.charAt(0).toUpperCase() + why.slice(1) + '.' } : { plan: p as Plan };
}
const formOf = (p: Plan): Form => ({ wallet: p.wallet, name: p.name, ticker: p.ticker, image: p.image ?? '', links: p.links.join('\n'), supply: p.supply ?? '', share: String(p.share.percent),
  shareAt: p.share.at.join('\n'), lockPct: p.lock ? String(p.lock.percent) : '', lockUntil: p.lock?.until ?? '', lockAt: p.lock?.at ?? '', fees: p.fees, promises: p.promises });

/** The plan chat's state: rounds of draft + review, and the sealed read-back (last pair) if there is one. */
function stateOf(chat: Chat | undefined) {
  const ms = chat?.messages ?? [];
  const rounds: { plan: Plan; question?: string; review: Msg }[] = [];
  let sealed: { plan: Plan; msg: Msg } | undefined;
  for (let i = 0; i + 1 < ms.length; i += 2) {
    const q = parsePlanMessage(ms[i].content ?? ''), a = ms[i + 1];
    if (!q || a.role !== 'assistant') continue;
    if (q.kind === 'review') rounds.push({ plan: q.plan, ...(q.question ? { question: q.question } : {}), review: a });
    else if (a.receipt && readbackMatches(a.content, q.plan)) sealed = { plan: q.plan, msg: a };
  }
  return { rounds, sealed };
}

export function LaunchPlan({ cfg }: { cfg: Config }) {
  const models = useMemo(() => openModelsOnly(cfg.models), [cfg]);
  const [chat, setChat] = useState<Chat>();
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [question, setQuestion] = useState('');
  const [model, setModel] = useState(() => startModel(cfg, openModelsOnly(cfg.models))?.id ?? '');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [live, setLive] = useState('');
  const [noCredits, setNoCredits] = useState(false);
  useEffect(() => { void import('../lib/credits.ts').then((c) => c.balance(cfg)).then((n) => setNoCredits(n === 0)).catch(() => {}); }, [chat]);
  useEffect(() => {
    document.title = 'Launch card · r0';
    void vault.get<Stored>(KEY).then((s) => {
      if (s?.chat) { setChat(s.chat); setModel(s.chat.model); const st = stateOf(s.chat); const last = st.sealed?.plan ?? st.rounds.at(-1)?.plan; if (last) setForm(formOf(last)); }
      setLoaded(true);
    }).catch((e) => { setErr(`Could not read the plan on this device: ${e?.message ?? e}`); setLoaded(true); });
  }, []);
  const st = stateOf(chat);
  const set = (k: keyof Form) => (e: Event) => { setForm({ ...form, [k]: (e.target as HTMLInputElement).value }); setErr(''); };

  async function send(text: string, final: boolean) {
    const base = chat ?? { ...newChat(model, null), title: 'Launch plan', persona: { id: 'lcard', name: 'Launch plan review', prompt: LCARD_SYSTEM } };
    // A failed read-back is not kept: the next request must not carry it.
    const c: Chat = { ...base, model, messages: [...base.messages, { role: 'user', content: text, at: new Date().toISOString() }] };
    setBusy(final ? 'Sealing the final plan…' : 'The model is reviewing your plan…'); setErr(''); setLive('');
    let ans: Msg;
    try { ans = await runTurn(cfg, c, { onVerified: () => {}, onDelta: (t) => setLive(t) }); }
    catch (e: any) { ans = { role: 'assistant', content: '', at: new Date().toISOString(), error: e?.message ?? String(e) }; }
    setBusy(''); setLive('');
    if (ans.error || !ans.receipt) { setErr(ans.error ? `Nothing was kept: ${ans.error}` : 'The answer came without a receipt, so it cannot go on a card. Try again.'); return; }
    const plan = parsePlanMessage(text)!.plan;
    if (final && !readbackMatches(ans.content, plan)) { setErr("The model did not read the plan back exactly, so it was not sealed. Try again (another model may do better)."); return; }
    const next = { ...c, messages: [...c.messages, ans] };
    try { await vault.put(KEY, { chat: next } satisfies Stored); } catch (e: any) { setErr(`Could not keep the plan on this device: ${e?.message ?? e}`); }
    setChat(next); if (!final) setQuestion('');
  }
  const review = () => { const r = formPlan(form); if (!r.plan) { setErr(r.why!); return; } void send(reviewMessage(r.plan, question), false); };
  const seal = () => { const r = formPlan(form); if (!r.plan) { setErr(r.why!); return; } void send(finalMessage(r.plan), true); };
  async function startOver() {
    if (!confirm('Delete this plan, its reviews and its receipts from this device? Cards you already made keep working.')) return;
    await vault.del(KEY).catch(() => {}); setChat(undefined); setForm(EMPTY); setQuestion(''); setErr('');
  }
  async function useBrowserWallet() {
    try { const eth = (window as any).ethereum; if (!eth) throw new Error('This browser has no wallet. Type the address instead.'); const [a] = await eth.request({ method: 'eth_requestAccounts' }); setForm({ ...form, wallet: String(a).toLowerCase() }); }
    catch (e: any) { setErr(e?.message ?? String(e)); }
  }
  if (!loaded) return <div class="page launch-page"><p class="small muted" role="status">Opening the plan…</p></div>;
  const locked = !!st.sealed || !!busy;
  const field = (k: keyof Form, label: string, o: { help?: string; area?: boolean; ph?: string; mono?: boolean; max?: number; mode?: string } = {}) => (
    <div class="lc-field">
      <label for={`lc-${k}`}>{label}</label>
      {o.area
        ? <textarea id={`lc-${k}`} rows={3} value={form[k]} disabled={locked} maxLength={o.max} placeholder={o.ph} class={o.mono ? 'mono' : ''} onInput={set(k)} />
        : <input id={`lc-${k}`} value={form[k]} disabled={locked} maxLength={o.max} placeholder={o.ph} class={o.mono ? 'mono' : ''} inputMode={o.mode as any} autocomplete="off" onInput={set(k)} />}
      {o.help && <p class="small muted">{o.help}</p>}
    </div>
  );
  return (
    <div class="page launch-page">
      <div class="share-top"><a href="#/" class="back"><Mark size={16} />r0</a><span class="tag">Preview</span></div>
      <h1>Launch card</h1>
      <p>Plan a token with an open model in sealed hardware before you launch it yourself. You get a card that anyone can check: the plan, what the AI warned about, what you changed, and later whether the plan was kept.</p>
      <ul class="small lc-rules">
        <li>r0 never creates, sells, promotes or trades a token, and never signs anything for you.</li>
        <li>The card shows whether a plan was kept, not whether a token is good. It has no score and no price.</li>
        <li>The plan stays on this device until you make a card. You can also write a plan and never show it.</li>
      </ul>

      <h2>1. Your plan</h2>
      {field('wallet', 'Launch wallet', { help: 'The wallet that will launch the token or become its admin. Only this wallet can tie a token to the plan.', ph: '0x…', mono: true, max: 42 })}
      {!locked && (window as any).ethereum && <button class="link small" onClick={useBrowserWallet}>Use this browser's wallet</button>}
      <div class="lc-two">{field('name', 'Name', { max: LIMITS.name })}{field('ticker', 'Ticker', { max: 17, ph: 'ABC' })}</div>
      {field('image', 'Picture address (optional)', { help: 'https:// or ipfs://. Compared as text; the card never loads the picture.', mono: true, max: 300 })}
      {field('links', 'Links (optional, one per line)', { area: true, mono: true, ph: 'https://…' })}
      {field('supply', 'Total supply in whole tokens (optional)', { mode: 'numeric' })}
      <div class="lc-two">{field('share', 'Share you keep, % of supply', { mode: 'decimal', ph: '0' })}{field('shareAt', 'Where it sits (addresses, optional)', { area: true, mono: true })}</div>
      <fieldset class="lc-lock"><legend class="small">Lock (optional)</legend>
        <div class="lc-two">{field('lockPct', '% of supply locked', { mode: 'decimal' })}{field('lockUntil', 'Locked until', { ph: 'YYYY-MM-DD' })}</div>
        {field('lockAt', 'Lock address', { mono: true, max: 42, ph: '0x…' })}
      </fieldset>
      {field('fees', 'What the fees are used for', { area: true, max: LIMITS.fees })}
      {field('promises', 'What you tell buyers (promises)', { area: true, max: LIMITS.promises })}

      {!st.sealed && <>
        <h2>2. Ask the AI to review it</h2>
        <div class="lc-field"><label for="lc-q">Your question (optional)</label><textarea id="lc-q" rows={2} value={question} maxLength={LIMITS.question} disabled={!!busy} onInput={(e) => setQuestion((e.target as HTMLTextAreaElement).value)} /></div>
        <div class="lc-field"><label for="lc-model">Model</label>
          <select id="lc-model" value={model} disabled={!!busy || !!chat?.messages.length} onChange={(e) => setModel((e.target as HTMLSelectElement).value)}>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <p class="small muted">Open models in Verified mode only. One plan uses one model.</p>
        </div>
        <button class="btn block" disabled={!!busy} onClick={review}>{busy && !busy.startsWith('Seal') ? busy : 'Ask the AI to review'}</button>
      </>}
      {noCredits && !st.sealed && <p class="small callout" role="status">You have no credits on this device. <a href="#/">Open the chat</a> once (it asks for today's free credits), then come back to this page. Each review is one message.</p>}
      {err && <p class="error" role="alert">{err}</p>}
      {busy && live && <div class="lc-live share-preview" aria-live="off"><Markdown text={live} /></div>}

      {st.rounds.length > 0 && <section class="lc-rounds">
        <h2>Reviews</h2>
        {st.rounds.map((r, i) => <article key={i} class="lc-round">
          <div class="small muted">Draft {i + 1} · {r.review.model} · {r.review.at.slice(0, 16).replace('T', ' ')} UTC</div>
          {r.question && <p class="small lc-q">You asked: {r.question}</p>}
          <Markdown text={r.review.content} />
        </article>)}
        {!st.sealed && <p class="small muted">Change the plan above and ask again, or seal it when it is final.</p>}
      </section>}

      {!st.sealed && st.rounds.length > 0 && <>
        <h2>3. Seal the final plan</h2>
        <p class="small">The model gets the plan above once more and reads it back. The receipt of that answer covers your final plan and its time, and is anchored on Base with the next hourly batch. The plan itself is not published.</p>
        <button class="btn block" disabled={!!busy} onClick={seal}>{busy.startsWith('Seal') ? busy : 'Seal the final plan'}</button>
      </>}

      {st.sealed && <MakeCard cfg={cfg} chat={chat!} sealed={st.sealed} rounds={st.rounds.length} />}
      {chat && !busy && <p class="small lc-over"><button class="link danger" onClick={startOver}>Start a new plan</button></p>}
    </div>
  );
}

function MakeCard({ cfg, chat, sealed, rounds }: { cfg: Config; chat: Chat; sealed: { plan: Plan; msg: Msg }; rounds: number }) {
  const [token, setToken] = useState(''); const [sig, setSig] = useState(''); const [open, setOpen] = useState<'all' | 'plan'>('all');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [made, setMade] = useState<{ link?: string; file: Blob; name: string }>();
  const [note, setNote] = useState('');
  const r = sealed.msg.receipt!;
  const tk = token.trim().toLowerCase(), validToken = /^0x[0-9a-f]{40}$/.test(tk);
  const message = validToken ? signText(tk, r.receiptHash) : '';
  useEffect(() => { setMade(undefined); }, [token, sig, open]);
  async function signHere() {
    setErr('');
    try {
      const eth = (window as any).ethereum;
      if (!eth) throw new Error('This browser has no wallet. Sign the message in your wallet app and paste the signature.');
      const [a] = await eth.request({ method: 'eth_requestAccounts' });
      if (String(a).toLowerCase() !== sealed.plan.wallet) throw new Error(`This browser's wallet is ${String(a).toLowerCase()}, not the plan's launch wallet ${sealed.plan.wallet}.`);
      const hexMsg = '0x' + Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, '0')).join('');
      setSig(String(await eth.request({ method: 'personal_sign', params: [hexMsg, a] })));
    } catch (e: any) { setErr(e?.message ?? String(e)); }
  }
  async function make() {
    setBusy(true); setErr('');
    try {
      const reviews = chat.messages.filter((m, i) => i % 2 === 1 && m.receipt && m !== sealed.msg).map((m) => m.receipt!);
      let card = makeCard(r, reviews, { review: open === 'all' });
      if (tk) {
        if (!validToken) throw new Error('The token address must be 0x and 40 hex characters.');
        if (!/^0x[0-9a-fA-F]{130,}$/.test(sig.trim())) throw new Error('Paste the signature from the launch wallet (0x and at least 130 hex characters).');
        card = withToken(card, tk, sig.trim());
        // the same checks a viewer runs, before anything is shared
        const { checkLaunch } = await import('./LaunchCard.tsx');
        const res = await checkLaunch(card, cfg);
        const bad = res.checks.find((c) => c.status === 'fail');
        if (bad) throw new Error(`${bad.label}: ${bad.detail}.`);
      }
      const frag = await encodeCard(card);
      const file = new Blob([JSON.stringify(card)], { type: 'application/json' });
      setMade({ file, name: `r0-launch-card-${sealed.plan.ticker.toLowerCase()}.json`, ...(frag.length <= MAX_CARD_LINK ? { link: `${location.origin}/${frag}` } : {}) });
    } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setBusy(false); }
  }
  return (
    <section class="lc-make">
      <h2>Sealed</h2>
      <p class="small">Your final plan was sealed {r.core.answeredAt.slice(0, 16).replace('T', ' ')} UTC by {r.core.model}. It cannot be changed any more; to change it, start a new plan.</p>
      <h2>4. Make the card</h2>
      <fieldset class="share-mode"><legend class="small muted">What to open</legend>
        <label><input type="radio" name="lc-open" checked={open === 'all'} disabled={!rounds} onChange={() => setOpen('all')} /> Plan, drafts and AI reviews</label>
        <label><input type="radio" name="lc-open" checked={open === 'plan'} onChange={() => setOpen('plan')} /> Final plan only</label>
      </fieldset>
      <div class="lc-field"><label for="lc-token">Token address on Base (after launch)</label>
        <input id="lc-token" class="mono" value={token} maxLength={42} placeholder="0x…  (leave empty for a plan card before launch)" autocomplete="off" onInput={(e) => setToken((e.target as HTMLInputElement).value)} />
      </div>
      {validToken && <div class="lc-sign">
        <p class="small">Sign this message with the launch wallet {sealed.plan.wallet}. It ties the token to this plan; it is not a transaction and costs nothing.</p>
        <pre class="lc-msg mono small" tabIndex={0}>{message}</pre>
        <div class="row wrap">
          {(window as any).ethereum && <button class="btn" onClick={signHere}>Sign with this browser's wallet</button>}
          <button class="btn ghost" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(message)) ? 'Message copied.' : 'Could not copy.'); }}><Icon name="copy" size={14} />Copy message</button>
        </div>
        <div class="lc-field"><label for="lc-sig">Signature</label><textarea id="lc-sig" class="mono" rows={3} value={sig} onInput={(e) => setSig((e.target as HTMLTextAreaElement).value)} placeholder="0x…" /></div>
      </div>}
      {note && <p class="small" role="status">{note}</p>}
      <ul class="small share-also">
        <li>The card holds the opened messages and their receipts. Anyone with it can read them. It cannot be taken back.</li>
        <li>r0's server never receives it: the content travels after the # in the link, or in the file.</li>
      </ul>
      <button class="btn block" disabled={busy || (!!token.trim() && !validToken)} onClick={make}>{busy ? 'Checking on this device…' : tk ? 'Check and make the launch card' : 'Make the plan card'}</button>
      {err && <p class="error" role="alert">{err}</p>}
      {made && <div class="share-made">
        {made.link
          ? <><label class="small muted" for="lc-link">Link ({sizeLabel(made.link.length)})</label>
              <input id="lc-link" class="share-link mono" readOnly value={made.link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
              <div class="row wrap">
                <button class="btn" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(made.link!)) ? 'Link copied.' : 'Could not copy: select the link and copy it.'); }}><Icon name="copy" size={14} />Copy link</button>
                <a class="btn ghost" href={made.link} target="_blank" rel="noopener noreferrer">Open</a>
              </div></>
          : <p class="small">This card is too long for a link ({sizeLabel(made.file.size)}). Save it as a file; anyone can check it at {location.host}/#/lc.</p>}
        <button class="btn ghost" onClick={() => saveFile(made.name, made.file)}>Save as file</button>
      </div>}
    </section>
  );
}
