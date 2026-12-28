// X2: the receipt checker. The file is read and checked here; requests go to public nodes, and to this site for two
// files that are the same for everyone (/batches-8453.json for Base, /batches.json for the Base Sepolia history).
import { checkAnchor, anchorWords, explorerTx, parseList, CURRENT_CHAIN, type AnchorOutcome, type AnchorList } from '../../attest/src/anchorCheck.ts';
import { watchUntil, waitingWords, type WatchOpts } from '../../attest/src/anchorWatch.ts';
import type { Receipt } from '../../attest/src/receipt.ts';
import { netOf, type Reader } from './chain.ts';
import { h, out } from './dom.ts';
import { utc } from './format.ts';
import { receiptFromHash } from '../../attest/src/receiptLink.ts';

const MAX = 20_000_000;

/** The receipt in a receipt file or a full proof file; throws a sentence for anything else. */
export function receiptIn(text: string): Receipt {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('This is not a receipt file: it is not JSON.'); }
  if (j?.kind === 'r0-answer-proof') j = j.receipt;
  if (j?.kind === 'r0-chat-proof') throw new Error('This file covers a whole chat. Open it on the verify page of the app, which checks every answer in it.');
  if (j?.core?.kind !== 'r0-answer-receipt') throw new Error('This is not an r0 receipt. Download one from an answer in the app: Receipt, then Download.');
  return j;
}

/** readers: one per chain id (8453 Base, 84532 Base Sepolia). `watch`: timers and visibility for tests. */
export function mountCheck(box: HTMLElement, readers: Record<number, Reader>, opts: { watch?: Partial<WatchOpts<AnchorOutcome>>; now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  // The browser's own file button speaks the device language, so the input is only visually hidden and the label is the button.
  const file = h('input', { type: 'file', id: 'rc-file', class: 'sr-only', accept: 'application/json,.json', 'aria-describedby': 'rc-name' }) as HTMLInputElement;
  const name = h('bdi', {}, 'No file chosen');
  const pick = h('div', { class: 'filepick' }, file, h('label', { for: 'rc-file', class: 'pick' }, 'Choose receipt file'), h('span', { id: 'rc-name', class: 'name', role: 'status' }, name), h('span', { class: 'hint', 'aria-hidden': 'true' }, 'or drop it here'));
  const paste = h('textarea', { id: 'rc-text', rows: '4', spellcheck: 'false', autocomplete: 'off' }) as HTMLTextAreaElement;
  const go = h('button', { type: 'button' }, 'Check on Base') as HTMLButtonElement;
  const res = h('div', { class: 'result', role: 'status' });
  const form = h('div', { class: 'form' }, pick, h('label', { for: 'rc-text' }, 'or paste its text'), paste, go);
  // BOX-base: a receipt opened from a link comes first; the form waits closed under "Check another receipt".
  const another = h('details', { class: 'another' }, h('summary', {}, 'Check another receipt')) as HTMLDetailsElement;
  // One quiet sentence for screen readers when the state changes (not every time the page looks again).
  const say = h('p', { class: 'sr-only', role: 'status', id: 'rc-say' });
  box.append(form, res, say);
  const layout = (link: boolean) => {
    if (link) { another.append(form); box.replaceChildren(res, another, say); res.removeAttribute('role'); }
    else if (form.parentElement !== box) { box.replaceChildren(form, res, say); res.setAttribute('role', 'status'); }
  };

  let run = 0, watch: { stop: () => void } | undefined;
  const show = (cls: string, ...kids: (Node | string)[]) => { res.className = 'result ' + cls; res.replaceChildren(...kids); };
  const lists: Record<number, AnchorList | undefined> = {};
  const source = { rpc: (m: string, p: unknown[], id: number) => readers[id].rpc(m, p), list: async (id: number) => {
    const f = await fetch(netOf(id).batchesFile, { credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(20_000) }); // ANCHOR-1min: asks the server each time (304 when unchanged), never keeps "not yet"
    if (!f.ok) throw new Error(`status ${f.status}`);
    const j = await f.json();
    lists[id] = parseList(j);
    return j;
  }, now };
  const outcome = async (r: Receipt): Promise<AnchorOutcome> => {
    try { return await checkAnchor(r, source); } catch (e: any) { return { state: 'unknown', why: String(e?.message ?? e).slice(0, 100) }; }
  };
  const words = (o: AnchorOutcome) => { const w = anchorWords(o); return [h('h3', {}, w.title), h('p', {}, w.text)]; };
  const check = async (text: string, viaLink = false) => {
    const me = ++run;
    watch?.stop(); watch = undefined;
    layout(viaLink);
    let r: Receipt;
    try { r = receiptIn(text); } catch (e: any) { show('warn', h('h3', {}, viaLink ? 'Cannot read this link' : 'Cannot read this file'), h('p', {}, e.message)); if (viaLink) another.open = true; return; }
    if (viaLink) { watchLink(r, me); return; }
    show('', h('p', {}, 'Checking Base…'));
    const o = await outcome(r);
    if (me !== run) return; // another file was chosen meanwhile
    show(o.state === 'anchored' ? 'ok' : o.state === 'mismatch' ? 'bad' : 'warn', ...words(o), ...(o.state === 'anchored' ? [h('dl', { class: 'kv' },
      h('dt', {}, 'Model'), h('dd', {}, String(r.core.model).slice(0, 128)),
      h('dt', {}, 'Stored'), h('dd', {}, utc(o.time)),
      h('dt', {}, 'Root hash'), h('dd', { class: 'mono' }, o.proof.root),
      h('dt', {}, 'Proof'), h('dd', {}, o.proof.proof.length ? `${o.proof.proof.length} ${o.proof.proof.length === 1 ? 'step' : 'steps'} from the receipt to the root` : 'the only receipt in its batch'),
      ...(o.proof.tx ? [h('dt', {}, 'Transaction'), h('dd', {}, out(explorerTx(o.chainId, o.proof.tx)!, 'Open on Basescan'))] : []))] : []));
  };

  /** BOX-base: the result of a receipt from a link, three rows that turn to yes while the page is open. */
  const watchLink = (r: Receipt, me: number) => {
    const heading = h('h3', {}, 'Checking Base…'), onBase = h('dd', {}, 'Reading Base…'), note = h('p', { class: 'note-line' });
    const rows = h('dl', { class: 'kv rows' },
      h('dt', {}, 'Made'), h('dd', {}, `${utc(Date.parse(r.core.answeredAt) / 1000)}, ${String(r.core.model).slice(0, 128)}`),
      h('dt', {}, 'Unchanged since then'), h('dd', {}, 'Yes: your device computed its fingerprint again.'),
      h('dt', {}, 'On Base'), onBase);
    let state = '', spoken = '';
    // Once per state, not at every look (the minutes in the heading change without a word).
    const speak = (key: string, t: string) => { if (key !== spoken) { spoken = key; say.textContent = t; } };
    const set = (el: HTMLElement, t: string) => { if (el.textContent !== t) el.textContent = t; };
    const render = (o: AnchorOutcome) => {
      if (me !== run) return;
      if (o.state === 'pending' || o.state === 'unknown') {
        if (state !== 'rows') { state = 'rows'; show('warn watch', heading, rows, note); }
        if (o.state === 'pending') {
          const w = waitingWords(lists[CURRENT_CHAIN], now());
          set(heading, w.heading); set(onBase, w.onBase); set(note, 'Leave this page open.');
          speak('pending', `${w.heading}. Leave this page open.`);
        } else {
          set(heading, 'Checking whether it is on Base'); set(onBase, `Could not tell just now: ${o.why}. Looking again.`); set(note, 'Leave this page open.');
          speak('unknown', 'Could not tell yet whether it is on Base. Looking again.');
        }
        return;
      }
      if (o.state === 'anchored') {
        state = 'done';
        heading.textContent = 'This receipt is on Base';
        onBase.replaceChildren(`Yes: ${o.batch !== undefined ? `batch ${o.batch}, ` : ''}${utc(o.time)}${o.chainId !== CURRENT_CHAIN ? ' (Base Sepolia, a test network)' : ''}. `, ...(o.proof.tx ? [out(explorerTx(o.chainId, o.proof.tx)!, 'Transaction on Basescan')] : []));
        rows.append(h('dt', {}, 'Root hash'), h('dd', { class: 'mono' }, o.proof.root),
          h('dt', {}, 'Proof'), h('dd', {}, o.proof.proof.length ? `${o.proof.proof.length} ${o.proof.proof.length === 1 ? 'step' : 'steps'} from the receipt to the root` : 'the only receipt in its batch'));
        show('ok watch', heading, rows);
        speak('anchored', 'This receipt is on Base.');
        return;
      }
      state = 'done';
      show(o.state === 'mismatch' ? 'bad' : 'warn', ...words(o));
      speak('other', anchorWords(o).title);
      another.open = true;
    };
    show('', h('p', {}, 'Checking Base…'));
    watch = watchUntil<AnchorOutcome>({
      poll: () => outcome(r), done: (o) => o.state !== 'pending' && o.state !== 'unknown', onResult: render,
      onExpire: () => { if (me !== run) return; set(note, 'Still not on Base after 10 minutes of looking. Open the link again later: it checks again.'); speak('expired', 'Still not on Base after 10 minutes. Open the link again later.'); },
      visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
      onVisibility: (cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb); },
      ...opts.watch,
    });
  };
  const take = async (f?: File) => {
    if (!f) return;
    if (f.size > MAX) { show('warn', h('h3', {}, 'Cannot read this file'), h('p', {}, 'It is larger than 20 MB, so it is not a receipt.')); return; }
    let text: string;
    try { text = await f.text(); } catch { name.textContent = 'This file could not be read'; return; } // e.g. a dropped folder
    name.textContent = f.name; paste.value = ''; await check(text, false);
  };
  file.addEventListener('change', () => { take(file.files?.[0]); file.value = ''; });
  go.addEventListener('click', () => { if (paste.value.trim()) { name.textContent = 'No file chosen'; check(paste.value); } else show('warn', h('p', {}, 'Choose a receipt file or paste its text first.')); });
  // NIGHT-1: a receipt link from the app (#r=...) is checked at once. The hash stays, so opening the link again later
  // checks again (a fresh receipt is usually stored on Base within a minute); it holds only the shareable form.
  const fromLink = () => {
    let text: string | undefined;
    try { text = receiptFromHash(location.hash); } catch (e: any) { ++run; watch?.stop(); layout(true); name.textContent = 'Receipt from the link'; show('warn', h('h3', {}, 'Cannot read this link'), h('p', {}, e.message)); another.open = true; return; }
    if (text === undefined) return;
    name.textContent = 'Receipt from the link'; paste.value = ''; check(text, true);
  };
  fromLink();
  addEventListener('hashchange', fromLink);
  // text dragged into the text field stays the browser's business
  const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  box.addEventListener('dragover', (e) => { if (files(e)) { e.preventDefault(); pick.classList.add('over'); } });
  box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget as Node | null)) pick.classList.remove('over'); });
  box.addEventListener('drop', (e) => { if (files(e)) { e.preventDefault(); pick.classList.remove('over'); take(e.dataTransfer?.files?.[0]); } });
}
