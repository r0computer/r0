// TRACK-zk (experimental, unlisted): #/track makes a track card, #/tc/<data> (or #/tc with a file) checks one.
// Small pages like a shared answer: no account, no vault, no credits, no model. The proof is made and checked on
// the device; the old wallet's address, public key and signature stay in this tab. Network: only this origin's
// static files under /track/ (the same bytes for everyone), never anything about a wallet.
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useState } from 'preact/hooks';
import type { Hex } from 'viem';
import { Mark } from './Brand.tsx';
import { FilePick } from './FilePick.tsx';
import { PlainChecks } from './Badge.tsx';
import { saveFile, sizeLabel } from '../lib/download.ts';
import type { Check } from '../../../attest/src/types.ts';
import { decodeTrackCard, encodeTrackCard, newWalletSigned, newWalletText, oldWalletText, parseList, parseTrackCard, proofToB64, sha256Hex, type ListInfo, type TrackCard } from '../lib/trackCard.ts';
import { TRACK_PINS } from '../lib/trackPins.ts';
import { walletPersonalSign } from '../lib/walletAsk.ts';
import { useBrowserEth, browserEth } from '../lib/browserWallet.ts';

const by = 'your device';
const short = (a: string) => a.slice(0, 8) + '…' + a.slice(-6);
const MAX_LINK = 32_000;

interface Index { test?: boolean; source: { factory: string; fixedBlock: number; firstBlock: number; chainId: number }; minSize: number; lists: (ListInfo & { published: boolean; sha256: string | null; nodesSha256: string | null })[] }

async function sha(b: Uint8Array) { return (await sha256Hex(b)).slice(2); }
/** Browser tests only: on this computer's own address (never on app.r0.computer) a test list index may be pinned in
 *  localStorage, so a test can hold keys of a list. The page then says "test list". */
function testPin(): string | undefined {
  if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return undefined;
  try { return localStorage.getItem('r0.trackTestPin') ?? undefined; } catch { return undefined; }
}
async function loadIndex(): Promise<Index> {
  const r = await fetch('/track/lists/index.json', { credentials: 'omit' });
  if (!r.ok) throw new Error('The list index could not be loaded.');
  const b = new Uint8Array(await r.arrayBuffer());
  const h = await sha(b);
  if (h !== TRACK_PINS.lists && h !== testPin()) throw new Error('The list index is not the one this app was built with.');
  return { ...JSON.parse(new TextDecoder().decode(b)), test: h !== TRACK_PINS.lists };
}
async function pinnedFile(path: string, pin: string | null): Promise<Uint8Array> {
  const r = await fetch(path, { credentials: 'omit' });
  if (!r.ok) throw new Error('The list could not be loaded.');
  const b = new Uint8Array(await r.arrayBuffer());
  if (!pin || await sha(b) !== pin) throw new Error('The list file is not the one the index names.');
  return b;
}
/** The whole list and its whole tree: the same two files for everyone who picks this list. */
async function loadList(l: Index['lists'][number]): Promise<{ addresses: string[]; nodes: Uint8Array }> {
  const [a, nodes] = await Promise.all([pinnedFile(`/track/lists/${l.id}.json`, l.sha256), pinnedFile(`/track/lists/${l.id}.nodes`, l.nodesSha256)]);
  return { addresses: parseList(new TextDecoder().decode(a), l), nodes };
}
async function walletSign(message: string, want?: string): Promise<{ sig: string; addr: string }> {
  const eth = browserEth();
  if (!eth) throw new Error('This browser has no wallet. Sign the message in your wallet app and paste the signature.');
  // FIX-wallet4100: one permission prompt more on 4100, plain errors
  const { address, sig } = await walletPersonalSign(eth, message, want ? { want, wrong: (a) => `This browser's wallet is ${short(a)}, not ${short(want)}. Switch accounts in the wallet, or paste a signature.` } : {});
  return { sig, addr: address.toLowerCase() };
}

function Experimental({ test }: { test?: boolean }) {
  return <p class="track-exp small" role="note">{test && <b>Test list on this computer only. </b>}<b>Experimental, not reviewed by anyone outside.</b> The proof system and this page are new. Do not rely on a card for anything that matters.</p>;
}

function Limits({ idx }: { idx?: Index }) {
  return (
    <section class="share-limits small">
      <h2>What a track card shows</h2>
      <p>Only what its maker chose to prove: that the new wallet's holder also controls one address in one public list. Not which address, and nothing else about it.</p>
      <ul>
        <li>An old wallet can be bought, lent or shared. The card proves control of the key, not who earned the history.</li>
        <li>A maker shows the list that suits them and leaves the rest out. Other wallets of the same person are not seen.</li>
        <li>Repeat tag: the same old wallet and list give the same tag only if the wallet signs the same way each time (most ordinary wallets do). Two cards with one tag come from one old wallet. Different tags do not prove different wallets: someone with the raw key can make a new tag. r0 keeps no list of tags.</li>
        <li>Timing and money can still link wallets: if the new wallet was funded from the old one, anyone can see that on Base.</li>
        <li>The proof uses the BN254 curve, which the Ethereum Foundation advised in December 2026 to treat as weaker than designed. A very well funded attacker might forge a card. The old address stays hidden either way as far as is known, but this is not reviewed.</li>
      </ul>
      {idx && <p class="muted">Lists are read from Base up to block {idx.source.fixedBlock.toLocaleString('en-US')} from the launch logs of contract <span class="mono">{idx.source.factory}</span>, by a public script anyone can rerun to the same root. A list is published only with at least {idx.minSize.toLocaleString('en-US')} addresses.</p>}
    </section>
  );
}

export function TrackMakePage() {
  useBrowserEth(); // NIGHT-2d: draw again when a wallet turns up late
  const [idx, setIdx] = useState<Index>(); const [err, setErr] = useState(''); const [pick, setPick] = useState('');
  const [oldSig, setOldSig] = useState(''); const [oldAddr, setOldAddr] = useState<{ addr?: string; inList?: boolean; why?: string }>();
  const [list, setList] = useState<{ addresses: string[]; nodes: Uint8Array }>();
  // NIGHT-2: one wallet request at a time; a line says where to look while it waits; an old error goes on success
  const [asking, setAsking] = useState<'' | 'old' | 'new'>('');
  // the wallet's answer is said under the button that asked (the page's own error line is screens above on a phone)
  const [wErr, setWErr] = useState<{ which: 'old' | 'new'; text: string }>();
  const askWallet = (which: 'old' | 'new', text: string, want: string | undefined, done: (sig: string) => void) => {
    if (asking) return;
    setAsking(which); setWErr(undefined);
    walletSign(text, want).then((r) => done(r.sig), (e) => setWErr({ which, text: e.message })).finally(() => setAsking(''));
  };
  const waitLine = (which: 'old' | 'new') => asking === which ? <p class="small muted" role="status">Waiting for your wallet. Open the wallet app to sign or decline.</p>
    : wErr?.which === which ? <p class="error small" role="alert">{wErr.text}</p> : null;
  const [wallet, setWallet] = useState(''); const [busy, setBusy] = useState(''); const [secs, setSecs] = useState(0);
  const [made, setMade] = useState<{ tag: string; proof: Uint8Array; ms: number; digest: string }>();
  const [newSig, setNewSig] = useState(''); const [card, setCard] = useState<{ link?: string; file: Blob }>(); const [note, setNote] = useState('');
  useEffect(() => { document.title = 'Track card · r0'; loadIndex().then((i) => { setIdx(i); setPick(i.lists.find((l) => l.published)?.id ?? ''); }, (e) => setErr(e.message)); }, []);
  const L = idx?.lists.find((l) => l.id === pick && l.published);
  const msg = L ? oldWalletText(L.root) : '';
  const w = wallet.trim().toLowerCase(); const validW = /^0x[0-9a-f]{40}$/.test(w);
  useEffect(() => { setOldAddr(undefined); setMade(undefined); setCard(undefined); }, [pick, oldSig]);
  useEffect(() => { setMade(undefined); setCard(undefined); }, [wallet]);
  useEffect(() => { setCard(undefined); }, [newSig]);
  useEffect(() => { if (!busy) return; const t0 = Date.now(); const t = setInterval(() => setSecs(Math.round((Date.now() - t0) / 1000)), 500); return () => clearInterval(t); }, [busy]);

  // who signed, worked out here from the signature; the address is shown on this screen only
  useEffect(() => {
    const s = oldSig.trim();
    if (!L || !/^0x[0-9a-fA-F]{130}$/.test(s)) return;
    let live = true;
    (async () => {
      const { recoverMessageAddress } = await import('viem');
      let a: string;
      try { a = (await recoverMessageAddress({ message: msg, signature: s as Hex })).toLowerCase(); } catch { if (live) setOldAddr({ why: 'This is not a signature of the message above.' }); return; }
      const all = list ?? await loadList(L);
      if (!live) return;
      setList(all);
      setOldAddr({ addr: a, inList: all.addresses.includes(a) });
    })().catch((e) => live && setOldAddr({ why: e.message }));
    return () => { live = false; };
  }, [oldSig, L?.id]);
  useEffect(() => { setList(undefined); }, [pick]);

  async function prove() {
    if (!L || !list) return;
    setBusy('Starting…'); setErr('');
    const t0 = performance.now();
    try {
      const { makeProof } = await import('../lib/trackZk.ts');
      const r = await makeProof(list.addresses, list.nodes, L.root, oldSig.trim() as Hex, w, setBusy);
      setMade({ tag: r.tag, proof: r.proof, ms: performance.now() - t0, digest: await sha256Hex(r.proof) });
    } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setBusy(''); }
  }
  const cardText = made && L ? newWalletText({ list: { id: L.id, root: L.root }, tag: made.tag }, made.digest) : '';
  async function makeCard() {
    if (!made || !L) return;
    setErr('');
    try {
      const c: TrackCard = { v: 1, kind: 'r0-track', list: { id: L.id, root: L.root }, wallet: w, tag: made.tag, proof: proofToB64(made.proof), sig: newSig.trim().toLowerCase() };
      parseTrackCard(JSON.stringify(c));
      if (!(await newWalletSigned(c))) throw new Error(`The signature is not from the new wallet ${short(w)} over the card text above. Sign it again with ${short(w)}, or paste a signature from it.`);
      const frag = encodeTrackCard(c);
      setCard({ file: new Blob([JSON.stringify(c)], { type: 'application/json' }), ...(frag.length <= MAX_LINK ? { link: `${location.origin}/${frag}` } : {}) });
    } catch (e: any) { setErr(e?.message ?? String(e)); }
  }

  return (
    <div class="page share-page track-page">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><span class="tag">Track card</span></div>
      <h1>Prove a track record without showing the wallet</h1>
      <Experimental test={idx?.test} />
      <p>Show that your new wallet's holder also controls one wallet in a public list, without saying which one. The proof is made on this device; the old wallet's address and signature are not sent anywhere.</p>
      {err && <p class="error" role="alert">{err}</p>}
      {!idx && !err && <p class="small muted" role="status">Loading the lists…</p>}
      {idx && <>
        <section>
          <h2>1. Choose the list</h2>
          <fieldset class="track-lists"><legend class="small muted">The card names the list, never the address in it</legend>
            {idx.lists.map((l) => <label key={l.id} class={l.published ? '' : 'muted'}>
              <input type="radio" name="track-list" disabled={!l.published || !!busy} checked={pick === l.id} onChange={() => setPick(l.id)} />
              {' '}An address that {l.text} <span class="small muted">({l.size.toLocaleString('en-US')} addresses{l.published ? '' : `; not offered, under ${idx.minSize.toLocaleString('en-US')}`})</span>
            </label>)}
          </fieldset>
        </section>
        {L && <section>
          <h2>2. Sign with the old wallet</h2>
          <p class="small">This is not a transaction and costs nothing. The signature stays on this device. Sign it only on this site.</p>
          <pre class="lc-msg mono small" tabIndex={0}>{msg}</pre>
          <div class="row wrap">
            {browserEth() && <button class="btn" disabled={!!busy || !!asking} onClick={() => askWallet('old', msg, undefined, setOldSig)}>Sign with this browser's wallet: old wallet</button>}
            <button class="btn ghost" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(msg)) ? 'Message copied.' : 'Could not copy.'); }}>Copy message</button>
          </div>
          {waitLine('old')}
          <div class="lc-field"><label for="track-oldsig">Old wallet's signature</label><textarea id="track-oldsig" {...CODE_FIELD} class="mono" rows={3} value={oldSig} disabled={!!busy} onInput={(e) => setOldSig((e.target as HTMLTextAreaElement).value)} placeholder="0x…" /></div>
          {oldAddr?.why && <p class="error small" role="alert">{oldAddr.why}</p>}
          {oldAddr?.addr && <p class={`small ${oldAddr.inList ? '' : 'error'}`} role="status">Signed by {oldAddr.addr} (shown on this screen only). {oldAddr.inList ? 'It is in the list.' : 'It is not in this list, so no proof can be made with it.'}</p>}
        </section>}
        {oldAddr?.inList && <section>
          <h2>3. The new wallet</h2>
          <div class="lc-field"><label for="track-new">New wallet address (shown on the card)</label>
            <input id="track-new" {...CODE_FIELD} class="mono" enterkeyhint="go" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (validW && w !== oldAddr.addr && !busy && !made) void prove(); } }} value={wallet} maxLength={42} disabled={!!busy} placeholder="0x…" autocomplete="off" onInput={(e) => setWallet((e.target as HTMLInputElement).value)} /></div>
          {validW && w === oldAddr.addr && <p class="error small" role="alert">This is the old wallet. The card would show it.</p>}
          <button class="btn block" disabled={!validW || w === oldAddr.addr || !!busy || !!made} onClick={prove}>{busy ? `${busy} ${secs} s` : made ? 'Proof made' : 'Make the proof on this device'}</button>
          {!busy && !made && <p class="small muted">About 10 to 30 seconds on a phone; it downloads about 12 MB the first time.</p>}
          {made && <p class="small" role="status">Proof made and checked on this device in {(made.ms / 1000).toFixed(1)} s. Repeat tag <span class="mono">{short(made.tag)}</span>.</p>}
        </section>}
        {made && <section>
          <h2>4. Sign the card with the new wallet</h2>
          <p class="small">It shows that the new wallet's holder publishes this card.</p>
          <pre class="lc-msg mono small" tabIndex={0}>{cardText}</pre>
          <div class="row wrap">
            {browserEth() && <button class="btn" disabled={!!asking} onClick={() => askWallet('new', cardText, w, setNewSig)}>Sign with this browser's wallet: new wallet</button>}
            <button class="btn ghost" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(cardText)) ? 'Message copied.' : 'Could not copy.'); }}>Copy message</button>
          </div>
          {waitLine('new')}
          <div class="lc-field"><label for="track-newsig">New wallet's signature</label><textarea id="track-newsig" {...CODE_FIELD} class="mono" rows={3} value={newSig} onInput={(e) => setNewSig((e.target as HTMLTextAreaElement).value)} placeholder="0x…" /></div>
          <button class="btn block" disabled={!/^0x[0-9a-fA-F]{130}$/.test(newSig.trim())} onClick={makeCard}>Make the track card</button>
        </section>}
        {note && <p class="small" role="status">{note}</p>}
        {card && <div class="share-made">
          {card.link
            ? <><label class="small muted" for="track-link">Link ({sizeLabel(card.link.length)})</label>
                <input id="track-link" {...CODE_FIELD} class="share-link mono" readOnly value={card.link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
                <div class="row wrap">
                  <button class="btn" onClick={async () => { const { copyChatText } = await import('../lib/clipboard.ts'); setNote((await copyChatText(card.link!)) ? 'Link copied.' : 'Could not copy: select the link and copy it.'); }}>Copy link</button>
                  <a class="btn ghost" href={card.link} target="_blank" rel="noopener noreferrer">Open</a>
                </div></>
            : <p class="small">This card is too long for a link. Save it as a file; anyone can check it at {location.host}/#/tc.</p>}
          <button class="btn ghost" onClick={() => saveFile('r0-track-card.json', card.file)}>Save as file</button>
          <p class="small muted">r0's server never receives the card: it travels after the # in the link, or in the file.</p>
        </div>}
        <Limits idx={idx} />
      </>}
    </div>
  );
}

export interface TrackResult { ok: boolean; why: string; checks: Check[]; list?: ListInfo; card?: TrackCard }

/** Every check a viewer runs, on the viewer's device. */
export async function checkTrack(c: TrackCard, idx: Index): Promise<TrackResult> {
  const checks: Check[] = [];
  const L = idx.lists.find((l) => l.id === c.list.id && l.root === c.list.root && l.published);
  checks.push(L ? { id: 'track-list', label: 'The list is one this app publishes', status: 'pass', detail: `${L.size.toLocaleString('en-US')} addresses, root ${short(L.root)}`, by }
    : { id: 'track-list', label: 'The list is one this app publishes', status: 'fail', detail: 'no published list has this name and root', by });
  const signed = await newWalletSigned(c);
  checks.push({ id: 'track-sig', label: 'The new wallet signed this card', status: signed ? 'pass' : 'fail', detail: signed ? `${c.wallet}, an ordinary wallet signature` : 'the signature is not from the card\'s wallet over this card (smart wallets are not read in this preview)', by });
  let proof = false;
  if (L) { const { checkProof } = await import('../lib/trackZk.ts'); proof = await checkProof(c); }
  checks.push({ id: 'track-proof', label: 'The proof checks', status: proof ? 'pass' : 'fail', detail: proof ? 'zero-knowledge proof against the pinned circuit key: someone with a key in the list signed for this list, and the proof names this new wallet and this repeat tag' : L ? 'the proof does not fit this list, wallet and tag' : 'not checked: unknown list', by });
  const ok = !!L && signed && proof;
  return { ok, why: ok ? `The holder of ${c.wallet} also controls one address that ${L!.text}.` : (checks.find((x) => x.status === 'fail')?.detail ?? 'the card does not check'), checks, list: L, card: c };
}

export function TrackCheckPage() {
  const fromLink = /^#\/tc\//.test(location.hash);
  const [res, setRes] = useState<TrackResult>(); const [busy, setBusy] = useState(false); const [idx, setIdx] = useState<Index>();
  const run = async (get: () => TrackCard | Promise<TrackCard>) => {
    setBusy(true); setRes(undefined);
    try { const i = idx ?? await loadIndex(); setIdx(i); setRes(await checkTrack(await get(), i)); }
    catch (e: any) { setRes({ ok: false, why: String(e?.message ?? e), checks: [] }); } finally { setBusy(false); }
  };
  useEffect(() => { document.title = 'Track card · r0'; if (fromLink) void run(() => decodeTrackCard(location.hash)); else loadIndex().then(setIdx, () => {}); }, []);
  return (
    <div class="page share-page track-page">
      <div class="share-top"><a href="/" class="back"><Mark size={16} />r0</a><span class="tag">Track card</span></div>
      <h1>Track card</h1>
      <Experimental test={idx?.test} />
      {busy && <p class="small muted" role="status">Checking on this device…</p>}
      {res && <div class={`share-verdict ${res.ok ? 'verified' : 'failed'}`} role="status">
        <h2>{res.ok ? 'Checked on this device' : 'Does not check'}</h2>
        <p>{res.why}</p>
        {res.ok && res.card && <p class="small">Repeat tag <span class="mono">{res.card.tag}</span>. Another card with this tag for the same list comes from the same old wallet.</p>}
      </div>}
      {res && res.checks.length > 0 && <section><h2>Checks on this device</h2><PlainChecks checks={res.checks} /></section>}
      {!fromLink && <section>
        <p>Open a track card file. It is checked on this device and not sent anywhere.</p>
        <FilePick label="Choose track card file" accept="application/json,.json" onFile={(f) => void run(async () => { if (f.size > 100_000) throw new Error('This file is larger than any r0 track card.'); return parseTrackCard(await f.text()); })} />
      </section>}
      <Limits idx={idx} />
      <p class="small muted share-foot">r0 runs open models in verified hardware that your device checks before anything is sent. <a href="/">r0</a></p>
    </div>
  );
}
