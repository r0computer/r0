// The documents attached to the message being written (U-manyfiles: up to MAX_DOCS), with what was hidden in each.
import { SHIELDED_TRAVEL } from '../lib/shieldTurn.ts';
import { useMemo, useState } from 'preact/hooks';
import { docSummary } from '../lib/docs.ts';
import { findInstructions } from '../lib/docInstructions.ts';
import { KIND_TEXT, stripInvisible, type HiddenReport } from '../lib/hiddenText.ts';
import { visible as visibleChars } from '../lib/linkCheck.ts';
import { Icon } from './icons.tsx';
import { Sheet } from './Sheet.tsx';

export interface AttachedDoc { id: number; name: string; text: string; truncated?: boolean; pages?: number; sheets?: number; slides?: number; notes?: number; encoding?: string; hidden?: HiddenReport; fullText?: string; putBack?: boolean; /** the text without what was hidden, for "Remove again" */ visibleText?: string; /** W1: a wallet report made on this device */ wallet?: string }
let ids = 0;
export const attached = (d: Omit<AttachedDoc, 'id'>): AttachedDoc => ({ visibleText: d.text, ...d, id: ++ids });

/** SVAG-in: a record r0 attaches (d.wallet) ends with r0's own lines to the model; only the data above them is checked. */
const ownLinesOut = (t: string) => t.split('\n').filter((l) => !/^(?:How to answer:|End with this line:)/.test(l)).join('\n');

/** Item 138: lines in the attached document that address an AI model, quoted; nothing removed. */
function DocInstructions({ text, name }: { text: string; name?: string }) {
  const r = useMemo(() => findInstructions(stripInvisible(text).clean), [text]);
  if (!r.total) return null;
  return <details class="chip notice doc-instructions">
    <summary>{name ?? 'This document'} seems to have {r.total === 1 ? 'a line' : `${r.total} lines`} written to an AI model. The model may follow {r.total === 1 ? 'it' : 'them'}; read the answer with that in mind.</summary>
    <ul class="small">{r.hits.map((h) => <li key={h.at} class="mono wrap">{visibleChars(h.line)}</li>)}</ul>
    {r.total > r.hits.length && <p class="small muted">and {r.total - r.hits.length} more.</p>}
    <p class="small muted">Nothing was removed. Found on this device by common English phrases, so an ordinary sentence can match now and then; other wording and other languages are not recognised.</p>
  </details>;
}

export function DocChips({ docs, shielded, reading, onStop, onChange }: { docs: AttachedDoc[]; /** APP-words: a Shielded model is picked */ shielded?: boolean; reading: string; onStop: () => void; onChange: (f: (l: AttachedDoc[]) => AttachedDoc[]) => void }) {
  const [show, setShow] = useState<number>();
  if (!docs.length && !reading) return null;
  const many = docs.length > 1;
  const shown = docs.find((d) => d.id === show && d.hidden);
  const put = (d: AttachedDoc) => onChange((l) => l.map((x) => (x.id === d.id ? d : x)));
  return <>
    <div class={`doc-chips ${many ? 'many' : ''}`}>
      {docs.map((d, i) => <div key={d.id} class="doc-item">
        <div class="chip doc-chip">
          <span><Icon name={d.wallet ? 'wallet' : 'doc'} size={14} /><span><b>{d.name}</b> <span class="muted">· {d.wallet ?? docSummary(d)}</span>
            {i === docs.length - 1 && <><br /><span class="small muted">{many ? 'Read on this device. ' : d.wallet ? 'Public data read through r0\'s relay (read-only). ' : 'Read on this device. '}{shielded ? `${SHIELDED_TRAVEL}.` : 'Sent only inside the encrypted message to the enclave; never stored by r0.'}</span></>}</span></span>
          <button class="x" onClick={() => onChange((l) => l.filter((x) => x.id !== d.id))} aria-label={many ? `Remove document ${d.name}` : 'Remove document'}><Icon name="close" size={14} /></button>
        </div>
        {d.hidden && (
          <div class="chip notice hidden-text" role="status">
            <span>{d.putBack
              ? <>Hidden text put back: the model will read {d.hidden.chars.toLocaleString('en')} characters you cannot see in {many ? d.name : 'this document'}.</>
              : <>Removed {d.hidden.chars.toLocaleString('en')} hidden character{d.hidden.chars === 1 ? '' : 's'}{many ? ` from ${d.name}` : ''} ({d.hidden.kinds.map((k) => KIND_TEXT[k]).join(', ')}). Hidden text is a known way to give a model instructions you do not see.</>}</span>
            <button class="link" onClick={() => setShow(d.id)}>Show</button>
            {d.putBack
              ? <button class="link" onClick={() => put({ ...d, text: d.visibleText ?? d.text, putBack: false })}>Remove again</button>
              : <button class="link" onClick={() => put({ ...d, text: d.fullText ?? d.text, putBack: true })}>Put back</button>}
          </div>
        )}
        <DocInstructions text={d.wallet ? ownLinesOut(d.text) : d.text} name={many ? d.name : undefined} />
      </div>)}
      {reading && <div class="chip doc-reading" role="status"><span><Icon name="doc" size={14} /><span>Reading <b>{reading}</b> on this device…</span></span><button class="x" onClick={onStop} aria-label="Stop reading"><Icon name="close" size={14} /></button></div>}
    </div>
    {shown?.hidden && (
      <Sheet title="Hidden text in this document" onClose={() => setShow(undefined)}>
        <p class="small">Found on this device when {many ? shown.name : 'the file'} was attached: {shown.hidden.kinds.map((k) => KIND_TEXT[k]).join(', ')}. Invisible Unicode tag characters are shown as the letters they encode.</p>
        <pre class="mono hidden-dump">{visibleChars(shown.hidden.text) || '(only invisible formatting characters)'}</pre>
      </Sheet>
    )}
  </>;
}
