// Per-answer verification: a status toggle under each answer that expands into plain-sentence checks.
import { relayLabel, lastRelayCheck } from '../lib/relayChoice.ts';
import { RelayCodeLines } from './RelayCodeLines.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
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

export function MessageVerify({ m, cfg, idx, onReceipt, children }: { m: Msg; cfg: Config; idx: number | string; onReceipt: () => void; children?: ComponentChildren }) {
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
      <div class="meta small" ref={metaRef}>
        <button class={`vtoggle pill ${s.cls}`} aria-expanded={open} aria-controls={id} onClick={() => { tapped.current = !open; setOpen(!open); }}>
          {s.text}<span class="muted">{open ? 'Hide checks' : 'Show checks'}</span>
        </button>
        {m.receipt && <button class="link" onClick={onReceipt}>Receipt</button>}
        {children && <span class="msg-actions">{children}</span>}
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
