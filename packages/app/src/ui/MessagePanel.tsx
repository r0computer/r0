// Per-answer verification: the answer's action row (APP-look: Receipt, copy, ask again, More) and the plain-sentence
// checks it expands into (More > Show checks).
import { relayLabel, lastRelayCheck } from '../lib/relayChoice.ts';
import { RelayCodeLines } from './RelayCodeLines.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { RowMenu } from './RowMenu.tsx';
import type { ComponentChildren } from 'preact';
import type { Msg } from '../lib/chats.ts';
import type { Config } from '../lib/api.ts';
import type { Check } from '../../../attest/src/types.ts';
import { verifyReceiptLocal, checkOnBase } from '../lib/receiptVerify.ts';
import { messageRows, overall, anchorResult, type AnchorResult } from '../lib/messagePanel.ts';
import { stateLabel, DocLink } from './Badge.tsx';
import { answerDoc } from '../../../attest/src/checkDocs.ts';
import { relaySeen } from '../lib/relaySeen.ts';
import { Icon, type IconName } from './icons.tsx';
import { loadEvidence, evidenceFileName } from '../lib/evidence.ts';
import { recheckState, type RecheckResult } from '../lib/revocation.ts';
import type { Evidence } from '../../../attest/src/evidence.ts';
import { saveFile } from '../lib/download.ts';
import { localDateTime } from '../lib/localTime.ts';

const ICON: Record<string, IconName> = { pass: 'check', fail: 'cross', warn: 'alert', skip: 'dash' };
const WORD: Record<string, string> = { pass: 'passed', fail: 'failed', warn: 'warning', skip: 'not checked' };

/** APP-look: the actions under an answer. Receipt, copy and ask again are always there; the rest waits behind More. */
export interface AnswerActions {
  copy?: () => void; copyLabel?: string;
  again?: { label: string; text?: string; run: () => void };
  share?: () => void; shareLabel?: string;
  think?: () => void;
  remember?: () => void;
  print?: () => void;
  /** ReadAloud: kept mounted (it holds the player); its button shows in the row only while it reads */ read?: ComponentChildren;
  /** compare: "Continue with this" stays visible */ cont?: ComponentChildren;
}

export function AnswerRow({ receipt, children, a, checks }: { receipt: ComponentChildren; children?: ComponentChildren; a: AnswerActions; /** "Checks" in More */ checks?: { open: boolean; toggle: () => void } }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null), row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.row-menu, .answer-more, .menu-backdrop')) setMenu(false); };
    addEventListener('pointerdown', close, true);
    return () => removeEventListener('pointerdown', close, true);
  }, [menu]);
  const pick = (f: () => void) => () => { setMenu(false); f(); };
  const readBtn = () => row.current?.querySelector<HTMLButtonElement>('.read-aloud');
  const [readLabel, setReadLabel] = useState('');
  useLayoutEffect(() => { if (menu) setReadLabel(readBtn()?.getAttribute('aria-label') ?? ''); }, [menu]);
  return (
    <div class="answer-row" ref={row}>
      {receipt}
      {a.copy && <button class="act icon-act" onClick={a.copy} aria-label={a.copyLabel ?? 'Copy answer'} title="Copy"><Icon name="copy" size={20} w={1.35} /></button>}
      {a.again && (a.again.text
        ? <button class="act" onClick={a.again.run} aria-label={a.again.label}><Icon name="redo" size={20} w={1.35} />{a.again.text}</button>
        : <button class="act icon-act" onClick={a.again.run} aria-label={a.again.label} title="Ask again"><Icon name="redo" size={20} w={1.35} /></button>)}
      <span class="read-slot">{a.read}</span>
      {a.cont}
      {children}
      <button ref={more} class="act icon-act answer-more" aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="dots" size={20} w={2} /></button>
      {menu && (
        <RowMenu anchor={more.current} title="More for this answer" onClose={() => { setMenu(false); more.current?.focus(); }}>
          {readLabel && <button role="menuitem" onClick={pick(() => readBtn()?.click())}><Icon name="speaker" size={15} />{readLabel}</button>}
          {a.share && <button role="menuitem" onClick={pick(a.share)}><Icon name="share" size={15} />{a.shareLabel ?? 'Share answer'}</button>}
          {a.print && <button role="menuitem" onClick={pick(a.print)}><Icon name="doc" size={15} />Print this chat</button>}
          {a.think && <button role="menuitem" class="think-longer" onClick={pick(a.think)} title="This answer used short thinking. Ask the same question again and let the model think as long as it wants: slower, often better on hard questions."><Icon name="bolt" size={15} />Think longer</button>}
          {a.remember && <button role="menuitem" onClick={pick(a.remember)}><Icon name="memory" size={15} />Remember this</button>}
          {checks && <button role="menuitem" aria-expanded={checks.open} onClick={pick(checks.toggle)}><Icon name="check" size={15} />{checks.open ? 'Hide checks' : 'Show checks'}</button>}
        </RowMenu>
      )}
    </div>
  );
}

export function MessageVerify({ m, cfg, idx, onReceipt, a }: { m: Msg; cfg: Config; idx: number | string; onReceipt: () => void; a: AnswerActions }) {
  const [open, setOpen] = useState(false);
  const [rc, setRc] = useState<Check[]>();
  const [ev, setEv] = useState<Evidence | null>();
  const [later, setLater] = useState<RecheckResult>();
  const [anchor, setAnchor] = useState<AnchorResult | 'busy'>();
  // NIGHT-1: on a phone the panel opened below the fold, so the tap looked like it did nothing. When it opens low on
  // the screen, its toggle line is brought to the top of the chat (only on the user's tap, never while reading).
  const metaRef = useRef<HTMLDivElement>(null), tapped = useRef(false);
  useEffect(() => {
    if (!open || !tapped.current) return;
    tapped.current = false;
    requestAnimationFrame(() => {
      const sec = document.getElementById(`vp-${idx}`);
      if (!sec || !metaRef.current || sec.getBoundingClientRect().top < innerHeight * 0.6) return;
      metaRef.current.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    if (m.receipt && !rc) verifyReceiptLocal(m.receipt, cfg.receiptSigner, cfg.receiptPqKeyId).then(setRc).catch(() => setRc([]));
    if (m.verify?.nonce) recheckState().then((st) => setLater(st.results[m.verify!.nonce!])).catch(() => {});
    if (ev === undefined) (m.verify?.nonce ? loadEvidence(m.verify.nonce) : Promise.resolve(undefined)).then((e) => setEv(e ?? null)).catch(() => setEv(null));
  }, [open]);
  const saveEv = () => {
    if (!ev) return;
    saveFile(evidenceFileName(ev), new Blob([JSON.stringify(ev)], { type: 'application/json' }));
  };
  // C1, X2: on demand only. r0 is asked for the public list of all batches (the same for everyone) and, through the
  // relay, Base (or Base Sepolia for receipts anchored until 2026-12-21) for the root of its batch. r0 can see which batch is asked for, not from whom.
  const checkAnchor = () => {
    if (!m.receipt) return;
    setAnchor('busy');
    checkOnBase(m.receipt).then((o) => setAnchor(anchorResult(o))).catch((e) => setAnchor(anchorResult({ state: 'unknown', why: String(e?.message ?? e).slice(0, 80) })));
  };
  const s = stateLabel(m.verify);
  const rows = messageRows(m, m.receipt ? rc : undefined, cfg.chain?.network === 'base' ? 'Base' : cfg.chain?.network === 'base-sepolia' ? 'Base Sepolia (testnet)' : undefined, later, anchor === 'busy' ? undefined : anchor);
  const all = overall(rows);
  const id = `vp-${idx}`;
  return (
    <div class="mverify">
      {m.failover && <div class="failover small" role="note"><Icon name="next" size={12} />The first provider could not answer ({m.failover.reason}), {m.content ? 'so another provider running the same open model answered. Its enclave was checked separately; the checks name it.' : 'so r0 tried the same open model at another provider. No answer came from there either.'}</div>}
      <p class="small print-state">{s.text}</p>
      <div class="meta small" ref={metaRef}>
        <AnswerRow a={a} checks={{ open, toggle: () => { tapped.current = !open; setOpen(!open); } }}
          // an answer that never came (error, stopped before any text) has no receipt and gets none: only More (its checks)
          receipt={!m.receipt && !m.content ? <span class="small muted answer-state">{s.text}</span> : <button class={`act receipt-act r-${m.receipt ? s.cls : 'wait'}`} onClick={m.receipt ? onReceipt : () => { tapped.current = !open; setOpen(!open); }}
            aria-label={m.receipt ? `Receipt. ${s.text}` : `${s.text}. ${open ? 'Hide checks' : 'Show checks'}`} aria-expanded={m.receipt ? undefined : open} aria-controls={m.receipt ? undefined : id}>
            <Icon name="receipt" size={20} w={1.35} />Receipt</button>} />
      </div>
      {open && (
        <section id={id} class={`vpanel ${all}`} aria-label="Checks for this answer">
          <ul class="checks vrows">
            {rows.map((r) => (
              <li key={r.id} class={r.status}>
                <span class="ic"><Icon name={ICON[r.status]} size={12} label={WORD[r.status]} /></span>
                <div>
                  <div class="vtitle">{r.title}</div>
                  <div>{r.sentence}</div>
                  {r.detail && <div class={`mono small muted ${r.id === 'memory' ? 'pre-line' : ''}`}>{r.detail}</div>}
                  {r.href && <div class="small"><a href={r.href} target="_blank" rel="noopener noreferrer">{r.hrefText ?? 'Open'}</a></div>}
                  {r.id === 'anchor' && m.receipt && (!anchor || (anchor !== 'busy' && anchor.status !== 'pass')) && <button class="link small" onClick={checkAnchor}>Check on Base</button>}
                  {r.id === 'anchor' && anchor === 'busy' && <div class="small muted" role="status">Checking Base…</div>}
                  <DocLink href={answerDoc(r.id)} what={r.title} />
                </div>
              </li>
            ))}
          </ul>
          {m.relay && <p class="small relay-used">Relay: {relayLabel(m.relay.via ?? 'r0')}.</p>}
          {m.relay?.via === 'enclave' && <RelayCodeLines check={lastRelayCheck()} />}
          {relaySeen(m.relay) && <p class="small relay-seen">{relaySeen(m.relay)}</p>}
          <p class="small muted">Attestation checked by your device {m.verify ? localDateTime(m.verify.verifiedAt) : ''}. Receipt checked just now on this device, with no network request.</p>
          {ev ? <p class="small evidence"><button class="link" onClick={saveEv}>Download attestation evidence</button> <span class="muted">The enclave report and the Intel and NVIDIA material this check used, so anyone can redo it later, offline. It contains no chat text.</span></p>
            : ev === null && m.verify?.nonce ? <p class="small muted evidence">The raw evidence for this check is no longer kept on this device (the newest 20 are kept; incognito chats keep none).</p> : null}
        </section>
      )}
    </div>
  );
}
