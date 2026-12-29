// LCARD v2: the creator's side of a launch card (#/launch, unlisted). One box ("What's your token about?"), then the
// AI suggests each part of the plan as a tile: use it, change it, or ask for another. On a change the AI may warn once,
// in one sentence; the creator can keep the change. Launch wallet and links come last, then an optional check of the
// whole plan, then "Lock in this plan": the final record (per field what the AI suggested, what the creator chose, the
// warning) is read back once and that answer's receipt covers it. Every AI answer is its own small chat with its own
// receipt; all of it stays in the encrypted vault on this device (one plan at a time). r0 never creates, sells,
// promotes or trades a token here and never signs anything: the creator's own wallet signs one message at launch.
import { useTextField } from './useTyping.ts';
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Mark } from './Brand.tsx';
import { Icon } from './icons.tsx';
import { CardView } from './LaunchCardView.tsx';
import type { Config } from '../lib/api.ts';
import { startModel } from '../lib/api.ts';
import * as vault from '../lib/vault.ts';
import { newChat, type Chat } from '../lib/chats.ts';
import { runTurn } from '../lib/send.ts';
import { openModelsOnly } from '../../../attest/src/modelPolicy.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import {
  LCARD_SYSTEM, LIMITS, FIELDS, FIELD_LABEL, NOTHING_PROMISED, SAMPLE_HASH, planError, valError, saysNothing, showVal, planSentences,
  suggestMessage, anotherMessage, changedMessage, checkMessage, lockMessage, parseSuggest, parseAnother, parseWarning, parseCheck, readbackMatches,
  parseLockMessage, makeCard, withToken, encodeCard, checkCard, signText, MAX_CARD_LINK, CARD_PREFIX, EMBED_MARK,
  type FieldKey, type Vals, type Plan, type Point, type Pick,
} from '../../../attest/src/launchCard.ts';
import { saveFile, sizeLabel } from '../lib/download.ts';
import { useBrowserEth, browserEth } from '../lib/browserWallet.ts';
import { latinDigits } from '../lib/digits.ts';

const KEY = 'lcard-v2';
/** The default model for plans, picked by the LCARD-review test (research/lcard/review-test.md); the first one this
 *  app lists wins, else the app's own default. */
export const LCARD_MODELS: string[] = ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'tinfoil/deepseek-v4-1-flash', 'tinfoil/deepseek-v4-1-flash-1214'];

interface Sug<K extends FieldKey> { v: Vals[K]; why: string; r: string }
interface FState<K extends FieldKey> { sug?: Sug<K>; shown: Vals[K][]; chosen?: Vals[K]; warn?: { text: string; on: Vals[K]; wr: string } }
type Fs = { [K in FieldKey]: FState<K> };
interface St {
  model: string; idea: string;
  names: Sug<'name'>[];
  f: Fs;
  wallet: string; links: string; image: string; shareAt: string; lockAt: string; promises: string;
  receipts: Record<string, Receipt>;
  check?: { r: string; sentences: string; points: Point[]; ok: string };
  showCheck: boolean;
  lock?: Receipt;
}
const emptyFs = (): Fs => Object.fromEntries(FIELDS.map((k) => [k, { shown: [] }])) as unknown as Fs;
const words = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The draft values the model reads (plain sentences) and the plan, or the first thing missing in plain words. */
function draftOf(st: St) {
  const d: any = {};
  for (const k of FIELDS) if (st.f[k].chosen !== undefined) d[k] = st.f[k].chosen;
  if (st.promises) d.promises = st.promises;
  d.links = words(st.links);
  d.shareAt = words(st.shareAt).map((a) => a.toLowerCase());
  if (st.lockAt.trim()) d.lockAt = st.lockAt.trim().toLowerCase();
  return d;
}
export function planOf(st: St): { plan?: Plan; why?: string } {
  const miss = FIELDS.find((k) => st.f[k].chosen === undefined);
  if (miss) return { why: `Choose the ${FIELD_LABEL[miss].toLowerCase()} first.` };
  if (!st.promises) return { why: 'Say what you tell buyers, or tap "Nothing promised".' };
  const picks: any = {};
  for (const k of FIELDS) {
    const s = st.f[k] as FState<any>;
    const p: Pick<any> = { chosen: s.chosen };
    if (s.sug) Object.assign(p, { ai: s.sug.v, why: s.sug.why, r: s.sug.r });
    if (s.warn && (!s.sug || !same(s.warn.on, s.sug.v))) Object.assign(p, { warn: s.warn.text, on: s.warn.on, wr: s.warn.wr });
    picks[k] = p;
  }
  const d = draftOf(st);
  const check = st.check && st.showCheck && st.check.sentences === planSentences(d) ? { check: st.check.r } : {};
  const p: any = { v: 2, wallet: st.wallet.trim().toLowerCase(), promises: st.promises, links: d.links, shareAt: d.shareAt, ...picks, ...check };
  if (st.image.trim()) p.image = st.image.trim();
  if (d.lockAt) p.lockAt = d.lockAt;
  const why = planError(p);
  return why ? { why: why.charAt(0).toUpperCase() + why.slice(1) + '.' } : { plan: p as Plan };
}

export function LaunchPlan({ cfg }: { cfg: Config }) {
  useBrowserEth(); // NIGHT-2d: draw again when a wallet turns up late
  const tf = useTextField();
  const models = useMemo(() => openModelsOnly(cfg.models), [cfg]);
  const defModel = LCARD_MODELS.find((id) => models.some((m) => m.id === id)) ?? startModel(cfg, models)?.id ?? '';
  const [st, setSt] = useState<St>();
  const [started, setStarted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [idea, setIdea] = useState('');
  const [model, setModel] = useState(defModel);
  const [pickModel, setPickModel] = useState(false);
  const [busy, setBusy] = useState<string>(''); const [err, setErr] = useState('');
  const [noCredits, setNoCredits] = useState(false);
  useEffect(() => { void import('../lib/credits.ts').then((c) => c.balance(cfg)).then((n) => setNoCredits(n === 0)).catch(() => {}); }, [st?.receipts]);
  useEffect(() => {
    // SA-routes: this page lives inside the chat app, so the chat's tab title comes back when the user leaves it.
    const before = document.title;
    document.title = 'Launch card · r0';
    void vault.get<St>(KEY).then((s) => { if (s?.f) { setSt(s); setStarted(true); setModel(s.model); } setLoaded(true); })
      .catch((e) => { setErr(`Could not read the plan on this device: ${e?.message ?? e}`); setLoaded(true); });
    return () => { document.title = before; };
  }, []);
  async function save(next: St) {
    setSt(next);
    try { await vault.put(KEY, next); } catch (e: any) { setErr(`Could not keep the plan on this device: ${e?.message ?? e}`); }
  }

  /** One AI answer: its own chat (the fixed instructions and one message), its own receipt. */
  async function ask(text: string, what: string): Promise<{ a: string; r: Receipt } | undefined> {
    const m = st?.model ?? model;
    const c: Chat = { ...newChat(m, null), title: 'Launch plan', persona: { id: 'lcard', name: 'Launch plan', prompt: LCARD_SYSTEM }, messages: [{ role: 'user', content: text, at: new Date().toISOString() }] };
    setBusy(what); setErr('');
    try {
      const ans = await runTurn(cfg, c, { onVerified: () => {}, onDelta: () => {} });
      if (ans.error) { setErr(`Nothing was kept: ${ans.error}`); return; }
      if (!ans.receipt?.salt || !ans.receipt.content) { setErr('The answer came without a receipt, so it cannot go on a card. Try again.'); return; }
      if (ans.receipt.core.model !== m) { setErr('Another model answered (the first one was busy), so this answer cannot go on this plan. Try again in a moment.'); return; }
      return { a: ans.content, r: ans.receipt };
    } catch (e: any) { setErr(`Nothing was kept: ${e?.message ?? e}`); }
    finally { setBusy(''); }
  }
  const keep = (s: St, r: Receipt): St => ({ ...s, receipts: { ...s.receipts, [r.receiptHash]: r } });

  async function suggest() {
    const t = idea.trim();
    if (saysNothing(t)) { setErr('Write one or two plain sentences about the token: what it is for and who it is for.'); return; }
    const res = await ask(suggestMessage(t), 'The AI is writing suggestions…');
    if (!res) return;
    const s = parseSuggest(res.a);
    if (!s) { setErr('The answer could not be used (it did not follow the fixed form). Try again, or change the model.'); return; }
    const r = res.r.receiptHash;
    const f = emptyFs();
    const put = <K extends FieldKey>(k: K, x?: { v: Vals[K]; why: string }) => { if (x) f[k] = { sug: { ...x, r }, shown: [x.v] } as any; };
    put('about', s.about); put('picture', s.picture); put('share', s.share); put('lock', s.lock); put('fees', s.fees);
    f.name = { shown: s.names.map((n) => n.v) };
    await save(keep({ model, idea: t, names: s.names.map((n) => ({ ...n, r })), f, wallet: '', links: '', image: '', shareAt: '', lockAt: '', promises: '', receipts: {}, showCheck: true }, res.r));
  }
  async function another<K extends FieldKey>(k: K) {
    if (!st) return;
    const shown = k === 'name' ? st.names.map((n) => n.v) : st.f[k].shown;
    const res = await ask(anotherMessage(k, st.idea, shown as Vals[K][]), `The AI is thinking of another ${FIELD_LABEL[k].toLowerCase()}…`);
    if (!res) return;
    const x = parseAnother(k, res.a);
    if (!x || (k === 'share' && (x.v as number) < (st.f.lock.chosen?.percent ?? 0))) { setErr('That answer could not be used (it broke a rule of the fixed form). Ask again, or write your own.'); return; }
    const sug = { v: x.v, why: x.why, r: res.r.receiptHash } as Sug<K>;
    const next = keep(st, res.r);
    if (k === 'name') next.names = [...st.names, sug as Sug<'name'>];
    else next.f = { ...st.f, [k]: { sug, shown: [...st.f[k].shown, x.v] } };
    await save(next);
  }
  function use<K extends FieldKey>(k: K, sug: Sug<K>) {
    if (!st) return;
    if (k === 'lock' && (sug.v as any).percent > (st.f.share.chosen ?? 100)) { setErr('This lock is larger than the creator share you chose. Change the share first, or change the lock.'); return; }
    if (k === 'share' && (sug.v as number) < (st.f.lock.chosen?.percent ?? 0)) { setErr('This share is smaller than the lock you chose. Change the lock first.'); return; }
    setErr('');
    void save({ ...st, f: { ...st.f, [k]: { ...st.f[k], sug, chosen: sug.v, warn: undefined } } });
  }
  async function change<K extends FieldKey>(k: K, v: Vals[K]): Promise<boolean> {
    if (!st) return false;
    const ve = valError(k, v);
    if (ve) { setErr(ve.charAt(0).toUpperCase() + ve.slice(1) + '.'); return false; }
    if (typeof v === 'string' && saysNothing(v)) { setErr('Write one plain sentence, so a buyer understands it.'); return false; }
    if (k === 'lock' && (v as any).percent > (st.f.share.chosen ?? 100)) { setErr('The locked part cannot be larger than the creator share.'); return false; }
    if (k === 'share' && (v as number) < (st.f.lock.chosen?.percent ?? 0)) { setErr('The creator share cannot be smaller than the locked part.'); return false; }
    // A name typed over the options changes the last one shown, so the card can show what the AI had suggested.
    const sug = (st.f[k].sug ?? (k === 'name' ? st.names.at(-1) : undefined)) as Sug<K> | undefined;
    if (sug && same(sug.v, v)) { use(k, sug); return true; }
    const rest = planSentences({ ...draftOf(st), [k]: v });
    const msg = changedMessage(k, sug?.v, v, rest);
    const res = await ask(msg, 'The AI is looking at your change…');
    if (!res) return false;
    const w = parseWarning(res.a, msg);
    let next: St = { ...st, f: { ...st.f, [k]: { ...st.f[k], ...(sug ? { sug } : {}), chosen: v, warn: undefined } } };
    if (w) next = keep({ ...next, f: { ...next.f, [k]: { ...next.f[k], warn: { text: w, on: v, wr: res.r.receiptHash } } } }, res.r);
    await save(next);
    return true;
  }
  async function check() {
    if (!st) return;
    const sentences = planSentences(draftOf(st));
    const msg = checkMessage(sentences);
    const res = await ask(msg, 'The AI is checking the whole plan…');
    if (!res) return;
    const c = parseCheck(res.a, msg);
    if (!c) { setErr('The check could not be used (it did not follow the fixed form). Try again, or change the model.'); return; }
    await save(keep({ ...st, check: { r: res.r.receiptHash, sentences, points: c.points, ok: c.ok } }, res.r));
  }
  async function lock() {
    if (!st) return;
    const p = planOf(st);
    if (!p.plan) { setErr(p.why!); return; }
    const res = await ask(lockMessage(p.plan), 'Locking in your plan…');
    if (!res) return;
    if (!readbackMatches(res.a, p.plan)) { setErr('The model did not read the plan back exactly, so it was not locked. Try again (another model may do better).'); return; }
    await save({ ...st, lock: res.r });
  }
  async function startOver() {
    if (!confirm('Delete this plan, its suggestions and its receipts from this device? Cards you already made keep working.')) return;
    await vault.del(KEY).catch(() => {}); setSt(undefined); setIdea(''); setErr(''); setStarted(false);
  }

  if (!loaded) return <div class="page launch-page"><p class="small muted" role="status">Opening the plan…</p></div>;
  const head = <div class="share-top"><a href="#/" class="back"><Mark size={16} />r0</a><span class="tag">Preview</span></div>;
  if (!started) return <Landing head={head} onStart={() => setStarted(true)} />;
  const locked = !!st?.lock;
  const free = !busy && !locked;
  const chosenAll = !!st && FIELDS.every((k) => st.f[k].chosen !== undefined);
  const cur = st ? planSentences(draftOf(st)) : '';
  const checkFresh = !!st?.check && st.check.sentences === cur;
  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id;

  return (
    <div class="page launch-page">
      {head}
      <h1>Plan a token</h1>
      <p class="small muted">An open model in a checked enclave suggests each part. You decide. Later anyone can see what the AI suggested, what it warned about, what you chose, and whether the plan was kept.</p>

      {!st && <section class="lc-start">
        <div class="lc-field"><label for="lc-idea">What's your token about?</label>
          <textarea id="lc-idea" {...tf} rows={3} maxLength={LIMITS.idea} value={idea} placeholder="One or two sentences: what it is for, and who it is for." disabled={!!busy} onInput={(e) => { setIdea((e.target as HTMLTextAreaElement).value); setErr(''); }} />
        </div>
        <button class="btn block" disabled={!!busy || !idea.trim()} onClick={() => void suggest()}>{busy || 'Suggest a plan'}</button>
        <p class="small muted lc-model">Model: {modelName(model)} · <button class="link small" onClick={() => setPickModel(!pickModel)} aria-expanded={pickModel}>Change model</button></p>
        {pickModel && <div class="lc-field"><label for="lc-model">Model</label>
          <select id="lc-model" value={model} onChange={(e) => setModel((e.target as HTMLSelectElement).value)}>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <p class="small muted">Open models in Verified mode only. One plan uses one model.</p>
        </div>}
        <p class="small muted">Each suggestion, warning and check is one message from your credits. Your words stay on this device; the card never shows them.</p>
      </section>}

      {noCredits && !locked && <p class="small callout" role="status">You have no credits on this device. <a href="#/">Open the chat</a> once (it asks for today's free credits), then come back to this page.</p>}
      {err && <p class="error" role="alert">{err}</p>}
      {busy && st && <p class="small muted" role="status">{busy}</p>}

      {st && <>
        <p class="small lc-idea">Your idea: <span class="lc-val">{st.idea}</span> <span class="muted">· {modelName(st.model)}</span></p>
        <ul class="lc-tiles">
          <NameTile st={st} free={free} use={(s) => use('name', s)} another={() => void another('name')} change={(v) => change('name', v)} />
          {(['about', 'picture', 'share', 'lock', 'fees'] as const).map((k) => <Tile key={k} k={k} s={st.f[k] as FState<any>} free={free} ro={locked} use={(s) => use(k, s)} another={() => void another(k)} change={(v) => change(k, v)} />)}
        </ul>

        {chosenAll && <section class="lc-last">
          <h2>Last details</h2>
          <div class="lc-field"><label for="lc-promises">What do you tell buyers?</label>
            <textarea id="lc-promises" {...tf} rows={2} maxLength={LIMITS.promises} disabled={!free} value={st.promises === NOTHING_PROMISED ? '' : st.promises} placeholder={st.promises === NOTHING_PROMISED ? 'Nothing promised.' : 'For example: monthly updates on where the fees went.'}
              onChange={(e) => { const v = (e.target as HTMLTextAreaElement).value.trim(); if (v && saysNothing(v)) { setErr('Write one plain sentence, or tap "Nothing promised".'); return; } setErr(''); void save({ ...st, promises: v }); }} />
            <button class={`btn sm ${st.promises === NOTHING_PROMISED ? '' : 'ghost'}`} disabled={!free} aria-pressed={st.promises === NOTHING_PROMISED} onClick={() => void save({ ...st, promises: NOTHING_PROMISED })}>Nothing promised</button>
          </div>
          <Text st={st} save={save} free={free} k="wallet" label="Launch wallet" help="The wallet that will launch the token or become its admin. Only this wallet can tie a token to the plan." ph="0x…" />
          {free && browserEth() && <button class="link small" onClick={async () => { try { const { walletAccount } = await import('../lib/walletAsk.ts'); const a = await walletAccount(browserEth()); setErr(''); void save({ ...st, wallet: a.toLowerCase() }); } catch (e: any) { setErr(e?.message ?? String(e)); } }}>Use this browser's wallet</button>}
          <Text st={st} save={save} free={free} k="links" label="Links (optional, one per line)" area ph="https://…" />
          <Text st={st} save={save} free={free} k="image" label="Picture address (optional)" help="https:// or ipfs://, if the picture already exists. Compared as text; the card never loads it." />
          <Text st={st} save={save} free={free} k="shareAt" label="Where your share sits (optional)" help="Addresses, if not the launch wallet." area />
          {(st.f.lock.chosen?.percent ?? 0) > 0 && <Text st={st} save={save} free={free} k="lockAt" label="Lock address (optional)" help="Without it, the card says the lock is unknown after launch." ph="0x…" />}
        </section>}

        {chosenAll && !locked && <section class="lc-check">
          <h2>Check the whole plan</h2>
          {st.check && <CheckView c={st.check} fresh={checkFresh} />}
          <button class="btn ghost block" disabled={!!busy} onClick={() => void check()}>{busy.startsWith('The AI is checking') ? busy : st.check ? 'Check again' : 'Ask the AI to check it'}</button>
          {checkFresh && <label class="small lc-showcheck"><input type="checkbox" checked={st.showCheck} onChange={(e) => void save({ ...st, showCheck: (e.target as HTMLInputElement).checked })} /> Show this check on the card</label>}
        </section>}

        {chosenAll && !locked && <section class="lc-lockin">
          <button class="btn block" disabled={!!busy} onClick={() => void lock()}>{busy.startsWith('Locking') ? busy : 'Lock in this plan'}</button>
          <p class="small">After this, the plan gets a time on Base that nobody can change; the plan itself stays on your device.</p>
        </section>}

        {locked && <MakeCard cfg={cfg} st={st} />}
        {!busy && <p class="small lc-over"><button class="link danger" onClick={startOver}>Start a new plan</button></p>}
      </>}
    </div>
  );
}

function Landing({ head, onStart }: { head: any; onStart: () => void }) {
  const [smp, setSmp] = useState<typeof import('../lib/launchSample.ts').SAMPLE>();
  useEffect(() => { void import('../lib/launchSample.ts').then((m) => setSmp(m.SAMPLE)); }, []);
  return (
    <div class="page launch-page">
      {head}
      <h1>Launch card</h1>
      <p>Plan your token with an AI before you launch it. Later anyone can see what the AI suggested, what it warned about, what you chose, and whether you kept your word.</p>
      <button class="btn block" onClick={onStart}>Plan a token</button>
      <p class="small muted lc-sample-note">A finished card looks like this. <a href={SAMPLE_HASH}>Open the sample</a></p>
      {smp && <CardView o={smp.o} lines={smp.lines} anchored={smp.anchored} token={smp.token} created={smp.created} sample />}
      <ul class="small lc-rules">
        <li>r0 never creates, sells, promotes or trades a token, and never signs anything for you.</li>
        <li>The card shows whether a plan was kept, not whether a token is good. It has no score and no price.</li>
        <li>Before launch only a fingerprint and a time are public. You can also plan and never show it.</li>
      </ul>
    </div>
  );
}

function Text({ st, save, free, k, label, help, ph, area }: { st: St; save: (s: St) => Promise<void>; free: boolean; k: 'wallet' | 'links' | 'image' | 'shareAt' | 'lockAt'; label: string; help?: string; ph?: string; area?: boolean }) {
  const on = (e: Event) => void save({ ...st, [k]: (e.target as HTMLInputElement).value });
  return (
    <div class="lc-field">
      <label for={`lc-${k}`}>{label}</label>
      {area ? <textarea id={`lc-${k}`} {...CODE_FIELD} rows={2} class="mono" value={st[k]} disabled={!free} placeholder={ph} onChange={on} />
        : <input id={`lc-${k}`} {...CODE_FIELD} class="mono" value={st[k]} disabled={!free} placeholder={ph} autocomplete="off" maxLength={k === 'image' ? 300 : 42} onChange={on} />}
      {help && <p class="small muted">{help}</p>}
    </div>
  );
}

function CheckView({ c, fresh }: { c: NonNullable<St['check']>; fresh: boolean }) {
  return (
    <div class={`lc-points ${fresh ? '' : 'stale'}`}>
      {!fresh && <p class="small muted">The plan changed after this check. Check again to show a check on the card.</p>}
      {c.points.length ? <ol>{c.points.map((p, i) => <li key={i}>
        <b>{p.title}</b> <span class="small muted">· {p.part === 'promises' ? 'what you tell buyers' : p.part === 'links' ? 'links' : FIELD_LABEL[p.part].toLowerCase()}</span>
        <p class="small">{p.why}</p><p class="small"><span class="muted">Suggestion:</span> {p.fix}</p>
      </li>)}</ol> : <p class="small">{c.ok}</p>}
    </div>
  );
}

function Editor<K extends FieldKey>({ k, init, onSave, onCancel }: { k: K; init?: Vals[K]; onSave: (v: Vals[K]) => Promise<boolean>; onCancel: () => void }) {
  const tf = useTextField();
  const [a, setA] = useState(() => (init === undefined ? '' : k === 'name' ? (init as any).name : k === 'lock' ? String((init as any).percent) : String(init)));
  const [b, setB] = useState(() => (init === undefined ? '' : k === 'name' ? (init as any).ticker : k === 'lock' ? String((init as any).months) : ''));
  const [saving, setSaving] = useState(false);
  const num = (s: string) => (s.trim() === '' ? NaN : Number(latinDigits(s).trim().replace('%', '').replace(',', '.')));
  const val = (): Vals[K] => (k === 'name' ? { name: a.trim(), ticker: b.trim().replace(/^\$/, '').toUpperCase() } : k === 'share' ? num(a) : k === 'lock' ? (num(a) === 0 ? { percent: 0, months: 0 } : { percent: num(a), months: num(b) }) : a.trim()) as Vals[K];
  const id = `lc-ed-${k}`;
  const doSave = async () => { if (saving) return; setSaving(true); const ok = await onSave(val()); setSaving(false); if (ok) onCancel(); };
  // NIGHT-53b: Return/Go/Done on a phone keyboard saves a one-line field, as the Save button does.
  const ret = { enterkeyhint: 'done' as const, onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void doSave(); } } };
  return (
    <div class="lc-editor">
      {k === 'name' ? <div class="lc-two">
          <div class="lc-field"><label for={id}>Name</label><input id={id} {...tf} {...ret} value={a} maxLength={LIMITS.name} onInput={(e) => setA((e.target as HTMLInputElement).value)} /></div>
          <div class="lc-field"><label for={`${id}-t`}>Ticker</label><input id={`${id}-t`} {...tf} {...ret} autocapitalize="characters" spellcheck={false} value={b} maxLength={11} onInput={(e) => setB((e.target as HTMLInputElement).value)} /></div>
        </div>
        : k === 'share' ? <div class="lc-field"><label for={id}>Share you keep, % of supply</label><input id={id} {...CODE_FIELD} {...ret} inputMode="decimal" value={a} onInput={(e) => setA((e.target as HTMLInputElement).value)} /></div>
        : k === 'lock' ? <div class="lc-two">
          <div class="lc-field"><label for={id}>% of supply locked (0 for none)</label><input id={id} {...CODE_FIELD} {...ret} inputMode="decimal" value={a} onInput={(e) => setA((e.target as HTMLInputElement).value)} /></div>
          <div class="lc-field"><label for={`${id}-m`}>Months, from launch</label><input id={`${id}-m`} {...CODE_FIELD} {...ret} inputMode="numeric" value={b} onInput={(e) => setB((e.target as HTMLInputElement).value)} /></div>
        </div>
        : <div class="lc-field"><label for={id}>{FIELD_LABEL[k]}</label><textarea id={id} {...tf} rows={2} maxLength={(LIMITS as any)[k]} value={a} onInput={(e) => setA((e.target as HTMLTextAreaElement).value)} /></div>}
      <div class="row wrap">
        <button class="btn" disabled={saving} onClick={() => void doSave()}>{saving ? 'Saving…' : 'Save'}</button>
        <button class="btn ghost" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Warning<K extends FieldKey>({ k, s, free, use }: { k: K; s: FState<K>; free: boolean; use: (s: Sug<K>) => void }) {
  if (!s.warn || !s.chosen || !same(s.warn.on, s.chosen)) return null;
  return (
    <div class="lc-warn" role="note">
      <p class="small"><b>AI:</b> {s.warn.text}</p>
      <p class="small muted">You can keep your choice; the card will show this warning next to it.</p>
      {s.sug && <button class="link small" disabled={!free} onClick={() => use(s.sug!)}>Use the suggestion instead ({showVal(k, s.sug.v)})</button>}
    </div>
  );
}

function NameTile({ st, free, use, another, change }: { st: St; free: boolean; use: (s: Sug<'name'>) => void; another: () => void; change: (v: Vals['name']) => Promise<boolean> }) {
  const [edit, setEdit] = useState(false);
  const s = st.f.name;
  return (
    <li class="lc-tile">
      <h3>{FIELD_LABEL.name}</h3>
      {st.names.length === 0 && <p class="small muted">No usable name came back. Ask for another, or write your own.</p>}
      <ul class="lc-opts">{st.names.slice(-3).map((n, i) => {
        const on = s.chosen !== undefined && s.sug && same(s.sug.v, n.v);
        return <li key={i} class={on ? 'on' : ''}>
          <div><b>{n.v.name}</b> <span class="muted">${n.v.ticker}</span><p class="small muted">{n.why}</p></div>
          {!locked(st) && <button class={`btn ${on && same(s.chosen, n.v) ? '' : 'ghost'} sm`} disabled={!free} aria-pressed={!!on && same(s.chosen, n.v)} onClick={() => use(n)}>{on && same(s.chosen, n.v) ? 'Used' : 'Use it'}</button>}
        </li>;
      })}</ul>
      {s.chosen && s.sug && !same(s.chosen, s.sug.v) && <p class="small lc-mine">Your choice: <b>{showVal('name', s.chosen)}</b></p>}
      <Warning k="name" s={s} free={free} use={use} />
      {edit ? <Editor k="name" init={s.chosen ?? st.names.at(-1)?.v} onSave={change} onCancel={() => setEdit(false)} />
        : !locked(st) && <div class="row wrap lc-acts">
          <button class="btn ghost sm" disabled={!free} onClick={() => setEdit(true)}>Change it</button>
          <button class="btn ghost sm" disabled={!free} onClick={another}>Ask for another</button>
        </div>}
    </li>
  );
}
const locked = (st: St) => !!st.lock;

function Tile<K extends Exclude<FieldKey, 'name'>>({ k, s, free, ro, use, another, change }: { k: K; s: FState<K>; free: boolean; ro: boolean; use: (s: Sug<K>) => void; another: () => void; change: (v: Vals[K]) => Promise<boolean> }) {
  const [edit, setEdit] = useState(false);
  const usedSug = s.chosen !== undefined && s.sug && same(s.chosen, s.sug.v);
  return (
    <li class={`lc-tile ${s.chosen !== undefined ? 'done' : ''}`}>
      <h3>{FIELD_LABEL[k]}</h3>
      {s.sug ? <div class="lc-sug"><p>{showVal(k, s.sug.v)}</p><p class="small muted">{s.sug.why}</p></div>
        : <p class="small muted">No usable suggestion came back. Ask for another, or write your own.</p>}
      {s.chosen !== undefined && !usedSug && <p class="small lc-mine">Your choice: <b>{showVal(k, s.chosen)}</b></p>}
      <Warning k={k} s={s} free={free} use={use} />
      {edit ? <Editor k={k} init={s.chosen ?? s.sug?.v} onSave={change} onCancel={() => setEdit(false)} />
        : !ro ? <div class="row wrap lc-acts">
          {s.sug && <button class={`btn ${usedSug ? '' : 'ghost'} sm`} disabled={!free} aria-pressed={!!usedSug} onClick={() => use(s.sug!)}>{usedSug ? 'Used' : 'Use it'}</button>}
          <button class="btn ghost sm" disabled={!free} onClick={() => setEdit(true)}>Change it</button>
          <button class="btn ghost sm" disabled={!free} onClick={another}>Ask for another</button>
        </div> : null}
    </li>
  );
}

function MakeCard({ cfg, st }: { cfg: Config; st: St }) {
  useBrowserEth(); // NIGHT-2d: draw again when a wallet turns up late
  const [token, setToken] = useState(''); const [sig, setSig] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [made, setMade] = useState<{ link?: string; embed?: string; file: Blob; name: string }>();
  const [note, setNote] = useState('');
  const r = st.lock!;
  const plan = parseLockMessage(r.content!.messages[1].content)!;
  const preview = useMemo(() => { try { return checkCard(makeCard(r, Object.values(st.receipts))).opened; } catch { return undefined; } }, [r]);
  const tk = token.trim().toLowerCase(), validToken = /^0x[0-9a-f]{40}$/.test(tk);
  const message = validToken ? signText(tk, r.receiptHash) : '';
  useEffect(() => { setMade(undefined); }, [token, sig]);
  const copy = async (t: string, ok: string) => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(t)) ? ok : 'Could not copy: select it and copy it.'); };
  const [asking, setAsking] = useState(false); const [wErr, setWErr] = useState('');
  async function signHere() {
    if (asking) return; // NIGHT-2: one wallet request at a time; its answer is said under the button
    setWErr(''); setAsking(true);
    try {
      const eth = browserEth();
      if (!eth) throw new Error('This browser has no wallet. Sign the message in your wallet app and paste the signature.');
      // FIX-wallet4100: one permission prompt more on 4100, plain errors
      const { walletPersonalSign } = await import('../lib/walletAsk.ts');
      const { sig: got } = await walletPersonalSign(eth, message, { want: plan.wallet, wrong: (a) => `This browser's wallet is ${a}, not the plan's launch wallet ${plan.wallet}. Switch accounts in the wallet, or sign in the launch wallet's app and paste the signature.` });
      // NIGHT-43b: a wallet can switch accounts while its prompt is open and sign with the other one. Check the
      // signature here (the same check a viewer runs), so the creator hears it at once and what to do, not after Make.
      // A failed lookup leaves it to the check under Make.
      const [{ relayReader }, chain] = await Promise.all([import('../lib/walletInsight.ts'), import('../lib/launchChain.ts')]);
      const s = await chain.signedByPlanWallet(relayReader(cfg), plan, tk, r.receiptHash, got).catch(() => ({ ok: true }) as { ok: boolean; why?: string });
      if (!s.ok) {
        const by = await chain.messageSigner(message, got);
        throw new Error(`${by ? `The wallet signed with ${by}, not` : 'The signature is not from'} the plan's launch wallet ${plan.wallet}. Nothing was sent. Switch to ${plan.wallet} in the wallet, then tap Sign again.`);
      }
      setSig(got);
    } catch (e: any) { setWErr(e?.message ?? String(e)); } finally { setAsking(false); }
  }
  async function make() {
    setBusy(true); setErr('');
    try {
      let card = makeCard(r, Object.values(st.receipts));
      if (tk) {
        if (!validToken) throw new Error('The token address must be 0x and 40 hex characters.');
        if (!/^0x[0-9a-fA-F]{130,}$/.test(sig.trim())) throw new Error('Paste the signature from the launch wallet (0x and at least 130 hex characters).');
        card = withToken(card, tk, sig.trim());
      }
      // the same checks a viewer runs, before anything is shared
      const { checkLaunch } = await import('./LaunchCard.tsx');
      const res = await checkLaunch(card, cfg);
      const bad = res.checks.find((c) => c.status === 'fail');
      if (bad) throw new Error(`${bad.label}: ${bad.detail}.${bad.id === 'lcard-sig' ? ` Sign the message above again with ${plan.wallet}, or paste a signature from it.` : ''}`);
      const frag = await encodeCard(card);
      const file = new Blob([JSON.stringify(card)], { type: 'application/json' });
      const link = frag.length <= MAX_CARD_LINK ? `${location.origin}/${frag}` : undefined;
      setMade({ file, name: `r0-launch-card-${plan.name.chosen.ticker.toLowerCase()}.json`, ...(link ? { link, embed: link.replace(CARD_PREFIX, CARD_PREFIX + EMBED_MARK) } : {}) });
    } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setBusy(false); }
  }
  async function picture() {
    if (!preview) return;
    try { const { cardPicture } = await import('../lib/cardPicture.ts'); saveFile(`r0-launch-card-${plan.name.chosen.ticker.toLowerCase()}.png`, await cardPicture(preview, made?.link)); }
    catch (e: any) { setErr(`The picture could not be made: ${e?.message ?? e}`); }
  }
  return (
    <section class="lc-make">
      <h2>Locked</h2>
      <p class="small">Your plan was locked {r.core.answeredAt.slice(0, 16).replace('T', ' ')} UTC. Its time goes on Base with the next batch, usually within a minute. It cannot be changed any more; to change it, start a new plan.</p>
      {preview && <CardView o={preview} draft />}
      <h2>Make the card</h2>
      <p class="small">Before launch, keep it to yourself if you like: until you share a card, only a fingerprint and a time are public. Sharing it before launch shows the name.</p>
      <div class="lc-field"><label for="lc-token">Token address on Base (after launch)</label>
        <input id="lc-token" {...CODE_FIELD} class="mono" value={token} maxLength={42} placeholder="0x…  (leave empty for a card before launch)" autocomplete="off" onInput={(e) => setToken((e.target as HTMLInputElement).value)} />
      </div>
      {validToken && <div class="lc-sign">
        <p class="small">Sign this message with the launch wallet {plan.wallet}. It ties the token to this plan; it is not a transaction and costs nothing.</p>
        <pre class="lc-msg mono small" tabIndex={0}>{message}</pre>
        <div class="row wrap">
          {browserEth() && <button class="btn" disabled={asking} onClick={signHere}>Sign with this browser's wallet</button>}
          <button class="btn ghost" onClick={() => void copy(message, 'Message copied.')}><Icon name="copy" size={14} />Copy message</button>
        </div>
        {asking ? <p class="small muted" role="status">Waiting for your wallet. Open the wallet app to sign or decline.</p> : wErr && <p class="error small" role="alert">{wErr}</p>}
        <div class="lc-field"><label for="lc-sig">Signature</label><textarea id="lc-sig" {...CODE_FIELD} class="mono" rows={3} value={sig} onInput={(e) => setSig((e.target as HTMLTextAreaElement).value)} placeholder="0x…" /></div>
      </div>}
      {note && <p class="small" role="status">{note}</p>}
      <ul class="small share-also">
        <li>The card holds the plan, the AI's answers it cites and their receipts. Anyone with it can read them. It cannot be taken back.</li>
        <li>Your idea and the rest of your words to the AI are not on it. r0's server never receives the card: it travels after the # in the link, or in the file.</li>
      </ul>
      <button class="btn block" disabled={busy || (!!token.trim() && !validToken)} onClick={make}>{busy ? 'Checking on this device…' : tk ? 'Check and make the launch card' : 'Make the card'}</button>
      {err && <p class="error" role="alert">{err}</p>}
      {made && <div class="share-made">
        {made.link
          ? <><label class="small muted" for="lc-link">Link ({sizeLabel(made.link.length)})</label>
              <input id="lc-link" {...CODE_FIELD} class="share-link mono" readOnly value={made.link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
              <div class="row wrap">
                <button class="btn" onClick={() => void copy(made.link!, 'Link copied.')}><Icon name="copy" size={14} />Copy link</button>
                <button class="btn ghost" onClick={() => void copy(`<iframe src="${made.embed}" width="380" height="640" style="border:0" title="Launch card"></iframe>`, 'Embed code copied: the card alone, about 360 px wide.')}>Copy embed code</button>
                <a class="btn ghost" href={made.link} target="_blank" rel="noopener noreferrer">Open</a>
              </div></>
          : <p class="small">This card is too long for a link ({sizeLabel(made.file.size)}). Save it as a file; anyone can check it at {location.host}/#/lc.</p>}
        <div class="row wrap">
          <button class="btn ghost" onClick={() => saveFile(made.name, made.file)}>Save as file</button>
          <button class="btn ghost" onClick={() => void picture()}>Save as picture</button>
        </div>
        <p class="small muted">A picture cannot be checked. Post the link with it.</p>
      </div>}
    </section>
  );
}
