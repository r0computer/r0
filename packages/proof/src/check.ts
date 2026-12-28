// X2: the receipt checker. The file is read and checked here; requests go to public nodes, and to this site for two
// files that are the same for everyone (/batches-8453.json for Base, /batches.json for the Base Sepolia history).
import { checkAnchor, anchorWords, explorerTx, type AnchorOutcome } from '../../attest/src/anchorCheck.ts';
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

/** readers: one per chain id (8453 Base, 84532 Base Sepolia). */
export function mountCheck(box: HTMLElement, readers: Record<number, Reader>) {
  // The browser's own file button speaks the device language, so the input is only visually hidden and the label is the button.
  const file = h('input', { type: 'file', id: 'rc-file', class: 'sr-only', accept: 'application/json,.json', 'aria-describedby': 'rc-name' }) as HTMLInputElement;
  const name = h('bdi', {}, 'No file chosen');
  const pick = h('div', { class: 'filepick' }, file, h('label', { for: 'rc-file', class: 'pick' }, 'Choose receipt file'), h('span', { id: 'rc-name', class: 'name', role: 'status' }, name), h('span', { class: 'hint', 'aria-hidden': 'true' }, 'or drop it here'));
  const paste = h('textarea', { id: 'rc-text', rows: '4', spellcheck: 'false', autocomplete: 'off' }) as HTMLTextAreaElement;
  const go = h('button', { type: 'button' }, 'Check on Base') as HTMLButtonElement;
  const res = h('div', { class: 'result', role: 'status' });
  box.append(pick, h('label', { for: 'rc-text' }, 'or paste its text'), paste, go, res);

  let run = 0;
  const show = (cls: string, ...kids: (Node | string)[]) => { res.className = 'result ' + cls; res.replaceChildren(...kids); };
  const check = async (text: string, viaLink = false) => {
    const me = ++run;
    let r: Receipt;
    try { r = receiptIn(text); } catch (e: any) { show('warn', h('h3', {}, 'Cannot read this file'), h('p', {}, e.message)); return; }
    show('', h('p', {}, 'Checking Base…'));
    let o: AnchorOutcome;
    try {
      o = await checkAnchor(r, { rpc: (m, p, id) => readers[id].rpc(m, p), list: async (id) => {
        const f = await fetch(netOf(id).batchesFile, { credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(20_000) }); // ANCHOR-1min: asks the server each time (304 when unchanged), never keeps "not yet"
        if (!f.ok) throw new Error(`status ${f.status}`);
        return f.json();
      } });
    } catch (e: any) { o = { state: 'unknown', why: String(e?.message ?? e).slice(0, 100) }; }
    if (me !== run) return; // another file was chosen meanwhile
    const w = anchorWords(o);
    show(o.state === 'anchored' ? 'ok' : o.state === 'mismatch' ? 'bad' : 'warn', h('h3', {}, w.title), h('p', {}, w.text), ...(viaLink && o.state === 'pending' ? [h('p', {}, 'Keep this page or its link: opening it again checks again. The link holds only the shareable receipt, no chat text.')] : []), ...(o.state === 'anchored' ? [h('dl', { class: 'kv' },
      h('dt', {}, 'Model'), h('dd', {}, String(r.core.model).slice(0, 128)),
      h('dt', {}, 'Stored'), h('dd', {}, utc(o.time)),
      h('dt', {}, 'Root hash'), h('dd', { class: 'mono' }, o.proof.root),
      h('dt', {}, 'Proof'), h('dd', {}, o.proof.proof.length ? `${o.proof.proof.length} ${o.proof.proof.length === 1 ? 'step' : 'steps'} from the receipt to the root` : 'the only receipt in its batch'),
      ...(o.proof.tx ? [h('dt', {}, 'Transaction'), h('dd', {}, out(explorerTx(o.chainId, o.proof.tx)!, 'Open on Basescan'))] : []))] : []));
  };
  const take = async (f?: File) => {
    if (!f) return;
    if (f.size > MAX) { show('warn', h('h3', {}, 'Cannot read this file'), h('p', {}, 'It is larger than 20 MB, so it is not a receipt.')); return; }
    let text: string;
    try { text = await f.text(); } catch { name.textContent = 'This file could not be read'; return; } // e.g. a dropped folder
    name.textContent = f.name; paste.value = ''; await check(text);
  };
  file.addEventListener('change', () => { take(file.files?.[0]); file.value = ''; });
  go.addEventListener('click', () => { if (paste.value.trim()) { name.textContent = 'No file chosen'; check(paste.value); } else show('warn', h('p', {}, 'Choose a receipt file or paste its text first.')); });
  // NIGHT-1: a receipt link from the app (#r=...) is checked at once. The hash stays, so opening the link again later
  // checks again (a fresh receipt is usually stored on Base within a minute); it holds only the shareable form.
  const fromLink = () => {
    let text: string | undefined;
    try { text = receiptFromHash(location.hash); } catch (e: any) { name.textContent = 'Receipt from the link'; show('warn', h('h3', {}, 'Cannot read this link'), h('p', {}, e.message)); return; }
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
