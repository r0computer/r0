// U-share: share one verified answer with one link, and the page that checks such a link on the viewer's device.
// The content travels after the # (browsers never send it to a server); r0 stores nothing. The page treats the link as
// hostile: it is decoded with hard limits (attest/src/share.ts) and its text is drawn only after every check passed.
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { Mark } from './Brand.tsx';
import { Markdown } from './md.tsx';
import { FilePick } from './FilePick.tsx';
import { PlainChecks } from './Badge.tsx';
import { LinkSheet } from './LinkSheet.tsx';
import type { Receipt } from '../../../attest/src/receipt.ts';
import type { Check } from '../../../attest/src/types.ts';
import type { Use } from '../../../attest/src/parts.ts';
import { cannotShare, questionIndex, makeShare, withReply, checkReply, encodeShare, decodeShare, parseShare, checkParts, shareVerdict, MAX_LINK_CHARS, type ShareMode, type SharePayload, type Opened, type Verdict } from '../../../attest/src/share.ts';
import { sizeLabel, saveFile } from '../lib/download.ts';
import { canShareLink, canShareFile, shareLink, shareFile, shareNote } from '../lib/nativeShare.ts';

const SHARE_TITLE = 'r0 · shared answer';
/** The made file as a File for the share sheet (it needs a name and type). */
const asFile = (f: { name: string; blob: Blob } | undefined): File | undefined => f && typeof File === 'function' ? new File([f.blob], f.name, { type: f.blob.type || 'application/json' }) : undefined;
const USE_WORDS: Record<Use, string> = {
  persona: 'a persona (its text is not shown)', notes: 'memory notes (not shown)', document: 'an attached document', record: "a keldrin record (live data on a tokenized stock)",
  image: 'a picture', search: 'web search', tools: 'tools offered to the model',
};
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** "Not shown: 1 instruction, 2 questions and 1 answer." (empty when everything is shown) */
export function hiddenLine(h: Opened['hidden']): string {
  const xs = [h.system && n(h.system, 'instruction', 'instructions'), h.user && n(h.user, 'question', 'questions'), h.assistant && n(h.assistant, 'earlier answer', 'earlier answers'), h.tool && n(h.tool, 'tool result', 'tool results')].filter(Boolean) as string[];
  return xs.length ? `Not shown: ${list(xs)}. Only their number is in the link, not their text.` : '';
}
export const usesLine = (u: Use[]) => (u.length ? `Sent with this question: ${list(u.map((x) => USE_WORDS[x]))}.` : '');

const KEEP_WORDS = '7 days';
const X_TEXT = 'An AI answer checked in hardware, with its receipt:';
const xHref = (link: string) => `https://x.com/intent/post?text=${encodeURIComponent(X_TEXT)}&url=${encodeURIComponent(link)}`;

/** The sheet under an answer: pick what to share, see exactly what becomes public, then make the link. */
export function ShareSheet({ receipt, onCopy }: { receipt?: Receipt; onCopy: (text: string) => Promise<boolean> }) {
  const why = cannotShare(receipt);
  const roles = useMemo(() => (receipt?.content ? [...receipt.content.messages.map((m) => m.role), 'assistant'] : []), [receipt]);
  const hasQ = questionIndex(roles) >= 0;
  const [mode, setMode] = useState<ShareMode>('answer');
  const [made, setMade] = useState<{ link?: string; file?: { name: string; blob: Blob }; withProof?: boolean }>();
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [note, setNote] = useState('');
  // U-share-proof-b: the enclave's reply kept for this answer (NEAR, last 7 days) can go with the share.
  const [canProve, setCanProve] = useState(false), [proof, setProof] = useState(false);
  useEffect(() => {
    let live = true;
    if (receipt?.core.enclaveSig) void import('../lib/replies.ts').then((m) => m.hasReply(receipt.receiptHash)).then((ok) => { if (live) { setCanProve(ok); setProof(ok && !receipt.core.reasoningHash); } }).catch(() => {});
    return () => { live = false; };
  }, [receipt]);
  useEffect(() => { setMade(undefined); setNote(''); }, [mode, proof]);
  if (why || !receipt) return <p class="share-why">{why}</p>;
  let payload: SharePayload;
  try { payload = makeShare(receipt, mode); } catch (e: any) { return <p class="share-why">{String(e?.message ?? e)}</p>; }
  const opened = checkParts(payload).opened;
  const make = async () => {
    setBusy(true); setErr('');
    try {
      let full = payload;
      if (proof && canProve) {
        const kept = await (await import('../lib/replies.ts')).loadReply(receipt.receiptHash);
        if (!kept) throw new Error("the enclave's reply is no longer kept on this device; turn off the proof to share without it");
        full = await withReply(payload, kept.stream, kept.key);
      }
      const frag = await encodeShare(full);
      const file = { name: `r0-shared-answer-${receipt.core.answeredAt.slice(0, 10)}.json`, blob: new Blob([JSON.stringify(full)], { type: 'application/json' }) };
      if (frag.length <= MAX_LINK_CHARS) setMade({ link: `${location.origin}/${frag}` });
      else if (full !== payload) {
        // The proof rarely fits in a link: the file carries it, and a link without it is offered beside.
        const plain = await encodeShare(payload);
        setMade({ file, withProof: true, ...(plain.length <= MAX_LINK_CHARS ? { link: `${location.origin}/${plain}` } : {}) });
      } else setMade({ file });
    } catch (e: any) { setErr(`Could not make the link: ${e?.message ?? e}`); } finally { setBusy(false); }
  };
  return (
    <div class="share-sheet">
      <fieldset class="share-mode">
        <legend class="small muted">What to share</legend>
        <label><input type="radio" name="share-mode" checked={mode === 'answer'} onChange={() => setMode('answer')} /> Answer only</label>
        <label class={hasQ ? '' : 'muted'}><input type="radio" name="share-mode" checked={mode === 'qa'} disabled={!hasQ} onChange={() => setMode('qa')} /> Question and answer</label>
      </fieldset>
      <h3 class="small">This becomes public</h3>
      <div class="share-preview" tabIndex={0} aria-label="Text that will be public">
        {mode === 'qa' && opened?.question !== undefined && <><div class="small muted">Question</div><pre class="share-text">{opened.question}</pre></>}
        {/* drawn as the shared page draws it, so the preview looks like what viewers see */}
        <div class="small muted">Answer</div>{opened && <div class="share-text share-md"><Markdown text={opened.answer} /></div>}
      </div>
      <ul class="small share-also">
        <li>Also in the link: the model ({receipt.core.model}), the provider, the time of the answer, the hardware checks your device recorded and the receipt's signatures.</li>
        {opened && hiddenLine(opened.hidden) && <li>{hiddenLine(opened.hidden)}</li>}
        {opened && usesLine(opened.uses) && <li>{usesLine(opened.uses)} The page says so.</li>}
        {proof && canProve && <li>With the proof: the enclave's encrypted reply and the one key that opens it, so anyone can check that the enclave sent these words. The key does not open your question.{receipt.core.reasoningHash ? " It does open the model's reasoning for this answer, which becomes readable too." : ''} The reply also shows how long the conversation sent was, in tokens.</li>}
        <li>Not in the link: the text of other messages, your other chats, your credits or anything that names you.</li>
        <li>Anyone with the link can read it. It cannot be taken back. r0's server never receives it: the text travels after the # in the link.</li>
      </ul>
      {canProve
        ? <label class="share-proof small"><input type="checkbox" checked={proof} onChange={(e) => setProof((e.target as HTMLInputElement).checked)} /> Add proof that the enclave wrote this answer{receipt.core.reasoningHash ? " (its reasoning becomes readable)" : ''}. Longer answers then need a file instead of a link.</label>
        : <p class="small muted share-noproof">The share proves the text your app recorded. Proof that the enclave wrote the words is kept for {KEEP_WORDS} after an answer, for models whose enclave signs its reply.</p>}
      {!made && <button class="btn block" disabled={busy} onClick={make}><Icon name="share" size={14} />{busy ? 'Making the link…' : mode === 'qa' ? 'Make link with question and answer' : 'Make link with the answer'}</button>}
      {err && <p class="error" role="alert">{err}</p>}
      {made?.withProof && made.file && <div class="share-made">
        <p class="small">With the proof this answer is too long for a link ({sizeLabel(made.file.blob.size)}). Save the file with the proof and send it; anyone can check it at {location.host}/#/s.{made.link ? ' Or share the link below, without the proof.' : ''}</p>
        <div class="row wrap"><button class="btn" onClick={() => saveFile(made.file!.name, made.file!.blob)}>Save file with proof</button>
          {canShareFile(asFile(made.file)) && <button class="btn ghost" onClick={async () => setNote(shareNote(await shareFile(asFile(made.file)!, SHARE_TITLE), 'file'))}><Icon name="share" size={14} />Share file…</button>}</div>
        {!made.link && note && <p class="small" role="status">{note}</p>}
      </div>}
      {made?.link && <div class="share-made">
        <label class="small muted" for="share-link">{made.withProof ? 'Link without the proof' : 'Link'} ({sizeLabel(made.link.length)})</label>
        <input id="share-link" {...CODE_FIELD} class="share-link mono" readOnly value={made.link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <div class="row wrap">
          <button class="btn" onClick={async () => setNote((await onCopy(made.link!)) ? 'Link copied.' : 'Could not copy: select the link and copy it.')}><Icon name="copy" size={14} />Copy link</button>
          {canShareLink(made.link) && <button class="btn ghost" onClick={async () => setNote(shareNote(await shareLink(made.link!, SHARE_TITLE), 'link'))}><Icon name="share" size={14} />Share…</button>}
          <a class="btn ghost" href={xHref(made.link)} target="_blank" rel="noopener noreferrer"><Icon name="x" size={14} />Post on X</a>
          <a class="btn ghost" href={made.link} target="_blank" rel="noopener noreferrer">Open</a>
        </div>
        {note && <p class="small" role="status">{note}</p>}
      </div>}
      {made?.file && !made.withProof && <div class="share-made">
        <p class="small">This answer is too long for a link ({sizeLabel(made.file.blob.size)}). Save it as a file and send the file instead; anyone can check it at {location.host}/#/s.</p>
        <div class="row wrap"><button class="btn" onClick={() => saveFile(made.file!.name, made.file!.blob)}>Save file</button>
          {canShareFile(asFile(made.file)) && <button class="btn ghost" onClick={async () => setNote(shareNote(await shareFile(asFile(made.file)!, SHARE_TITLE), 'file'))}><Icon name="share" size={14} />Share file…</button>}</div>
        {!made.link && note && <p class="small" role="status">{note}</p>}
      </div>}
    </div>
  );
}

const TITLE: Record<Verdict, string> = { verified: 'Verified answer', partly: 'Partly verified answer', demo: 'Demo answer (test server)', failed: 'Not verified', unchecked: 'Could not check this link now' };

type Result = { p?: SharePayload; verdict: Verdict; why: string; checks: Check[]; opened?: Opened; onBase?: string; explorer?: string; fromEnclave?: boolean };

async function checkShared(p: SharePayload): Promise<Result> {
  const [{ verifyReceipt }, { API }] = await Promise.all([import('../lib/receiptVerify.ts'), import('../lib/api.ts')]);
  let cfg: any;
  try { const r = await fetch(API + '/config', { credentials: 'omit' }); if (r.ok) cfg = await r.json(); } catch { /* offline */ }
  const bind = checkParts(p);
  if (!cfg) return { p, verdict: 'unchecked', why: "r0's signing keys could not be loaded, so nothing could be checked. Try again in a moment.", checks: [] };
  const res = await verifyReceipt(p.receipt as Receipt);
  const reply = await checkReply(p);
  const checks = [bind.check, ...(reply ? [reply] : []), ...res.checks.filter((c) => c.id !== 'content' && c.id !== 'reasoning')];
  const v = shareVerdict(p, reply ? [...res.checks, reply] : res.checks, bind.check, cfg);
  const { anchorWords } = await import('../../../attest/src/anchorCheck.ts');
  const onBase = res.anchor ? (res.anchor.state === 'pending' ? 'Not on Base yet: waiting for the next batch (r0 usually anchors receipts within a minute).' : `${anchorWords(res.anchor).title}.`) : undefined;
  return { p, ...v, checks, onBase, explorer: res.explorer, fromEnclave: reply?.status === 'pass', ...(v.verdict === 'verified' || v.verdict === 'partly' || v.verdict === 'demo' ? { opened: bind.opened } : {}) };
}

/** #/s/<data>: a shared answer, checked here. #/s: open a shared file. Needs no account and opens no vault. */
export function SharePage() {
  const [res, setRes] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const fromLink = /^#\/s\/./.test(location.hash);
  const run = async (get: () => Promise<SharePayload>) => {
    setBusy(true); setRes(undefined);
    try { setRes(await checkShared(await get())); }
    catch (e: any) { setRes({ verdict: 'failed', why: String(e?.message ?? e), checks: [] }); }
    finally { setBusy(false); }
  };
  useEffect(() => { document.title = 'Shared answer · r0'; if (fromLink) void run(() => decodeShare(location.hash)); }, []);
  const o = res?.opened, c = res?.p?.receipt.core;
  return (
    <div class="page share-page">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><a class="btn" href="/">Ask your own</a></div>
      <h1>Shared answer</h1>
      {busy && <p class="small muted" role="status">Checking on this device…</p>}
      {res && <div class={`share-verdict ${res.verdict}`} role="status">
        <h2>{TITLE[res.verdict]}</h2>
        <p>{res.why}</p>
        {(res.verdict === 'failed') && <p class="small">The text is not shown: it could not be checked, so it may be made up.</p>}
        {res.verdict === 'unchecked' && <button class="btn ghost" onClick={() => void run(async () => res.p ?? decodeShare(location.hash))}>Try again</button>}
        {c && o && <p class="small muted">{c.model} at {c.provider}, answered {c.answeredAt.slice(0, 16).replace('T', ' ')} UTC.</p>}
        {o && res.onBase && <p class="small share-base">{res.onBase}{res.explorer && /^https:\/\//.test(res.explorer) && <> <a href={res.explorer} target="_blank" rel="noopener noreferrer">See it on the chain</a></>}</p>}
      </div>}
      {o && <article class="share-body">
        {o.question !== undefined && <div class="shared-q"><div class="small muted">Question</div><p class="share-qtext">{o.question}</p></div>}
        <div class="small muted">Answer</div>
        <Markdown text={o.answer} />
        {(hiddenLine(o.hidden) || usesLine(o.uses)) && <p class="small muted share-hidden">{[usesLine(o.uses), hiddenLine(o.hidden)].filter(Boolean).join(' ')}</p>}
      </article>}
      {o && res?.p && <section class="share-limits small">
        <h2>What this check shows</h2>
        <p>r0 signed this receipt, the enclave signed the encrypted exchange, and the sender's device recorded which hardware checks passed before the question left it. The {res.p.mode === 'qa' ? 'question and answer' : 'answer'} above {res.p.mode === 'qa' ? 'are' : 'is'} the text the sender's app recorded in that receipt when the answer arrived.</p>
        {res.fromEnclave
          ? <p>The answer was also decrypted on this device from the reply the enclave signed, so the enclave sent these words, not only the sender's app. What it cannot show: {res.p.mode === 'answer' ? 'what the model was asked (the question was not shared and stays encrypted) or ' : ''}whether earlier messages steered the answer.</p>
          : <p>What it cannot show: r0 and the enclave saw only encrypted bytes, so neither can confirm the words themselves; a changed app on the sender's side could have recorded other words.{res.p.mode === 'answer' ? ' The question was not shared, so you cannot see what the model was asked.' : ''}</p>}
      </section>}
      {res && res.checks.length > 0 && <section><h2>Checks on this device</h2><PlainChecks checks={res.checks} /></section>}
      {o && fromLink && <div class="row wrap share-acts">
        <button class="btn ghost" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(location.href)) ? 'Link copied.' : 'Could not copy.'); }}><Icon name="copy" size={14} />Copy link</button>
        {canShareLink(location.href) && <button class="btn ghost" onClick={async () => setNote(shareNote(await shareLink(location.href, SHARE_TITLE), 'link'))}><Icon name="share" size={14} />Share…</button>}
        <a class="btn ghost" href={xHref(location.href)} target="_blank" rel="noopener noreferrer"><Icon name="x" size={14} />Post on X</a>
      </div>}
      {note && <p class="small" role="status">{note}</p>}
      {!fromLink && <section>
        <p>Open a shared answer file (made when an answer was too long for a link). It is checked on this device and not sent anywhere.</p>
        <FilePick label="Choose shared answer file" accept="application/json,.json" onFile={(f) => void run(async () => { if (f.size > 2_000_000) throw new Error('This file is larger than any r0 share.'); return parseShare(await f.text()); })} />
      </section>}
      <p class="small muted share-foot">r0 runs open models in verified hardware that your device checks before anything is sent. <a href="/">Ask your own question</a> · <a href="https://docs.r0.computer/receipts.html#shared-answers" target="_blank" rel="noopener noreferrer">How shared answers are checked</a></p>
      <LinkSheet />
    </div>
  );
}
