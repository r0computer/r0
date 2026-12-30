import { CODE_FIELD } from '../lib/typing.ts';
import { Mark } from './Brand.tsx';
import { Icon } from './icons.tsx';
import { FilePick } from './FilePick.tsx';
import { useState } from 'preact/hooks';
import { verifyReceipt } from '../lib/receiptVerify.ts';
import { Checks } from './Badge.tsx';
import type { Check, VerificationResult } from '../../../attest/src/types.ts';
import type { Evidence } from '../../../attest/src/evidence.ts';
import { auditSummary, type AnswerResult } from '../../../attest/src/chatProof.ts';
import { parseCheckedList, validChecked, type Receipt } from '../../../attest/src/receipt.ts';
import { localDateTime } from '../lib/localTime.ts';
import { PageRows, usePageRow } from './PageParts.tsx';

export function VerifyPage() {
  const [open, setOpen] = usePageRow('verify', ['paste', 'other', 'download']);
  const [res, setRes] = useState<Awaited<ReturnType<typeof verifyReceipt>>>();
  const [r, setR] = useState<Receipt>();
  const [ev, setEv] = useState<{ e: Evidence; v: VerificationResult; bind?: Check }>();
  const [audit, setAudit] = useState<{ ok: boolean; answers: AnswerResult[] }>();
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [dl, setDl] = useState<{ name: string; sha256: string; checks: Check[] }>();
  const checkFile = async (f: File) => {
    setErr(''); setDl(undefined); setRes(undefined); setEv(undefined); setAudit(undefined); setBusy(true);
    try {
      const { checkDownload } = await import('../lib/downloadCheck.ts');
      setDl({ name: f.name, ...(await checkDownload(f.name, new Uint8Array(await f.arrayBuffer()))) });
    } catch (e: any) { setErr('Could not check this file: ' + (e?.message ?? e)); } finally { setBusy(false); }
  };
  const check = async (text: string) => {
    setErr(''); setRes(undefined); setEv(undefined); setAudit(undefined); setBusy(true);
    try {
      const j = JSON.parse(text);
      if (j?.kind === 'r0-attestation-evidence') {
        const { replayEvidence } = await import('../../../attest/src/evidence.ts');
        setEv({ e: j, v: await replayEvidence(j) });
      } else if (j?.kind === 'r0-chat-proof') {
        const { isChatProof, checkChatProof } = await import('../../../attest/src/chatProof.ts');
        if (!isChatProof(j)) throw new Error('incomplete audit file');
        setAudit(await checkChatProof(j, async (r) => (await verifyReceipt(r)).checks));
      } else if (j?.kind === 'r0-answer-proof') {
        const { isBundle, checkBundleEvidence } = await import('../../../attest/src/proofBundle.ts');
        if (!isBundle(j)) throw new Error('incomplete proof file');
        const [rr, eb] = await Promise.all([verifyReceipt(j.receipt), checkBundleEvidence(j)]);
        setR(j.receipt); setRes(rr); setEv({ e: j.evidence, v: eb.attestation, bind: eb.bind });
      } else { setR(j); setRes(await verifyReceipt(j)); }
    } catch (e: any) { setErr('Not a valid receipt or evidence file: ' + e.message); } finally { setBusy(false); }
  };
  return (
    <div class="page">
      <a href="#/" class="back"><Icon name="back" size={14} /><Mark size={16} />r0</a>
      <h1>Verify an answer receipt</h1>
      {/* APP-rest point 2: after a check the result comes first, in one line, its parts below it */}
      {(dl || audit || ev || err || busy || (res && r)) && <div class="verify-result">
      {dl && (
        <div class="download-result">
          <h3>{dl.checks.every((c) => c.status !== 'fail') ? `${dl.name} is a file r0 published` : `${dl.name} is not a file r0 published: do not run it`}</h3>
          <Checks checks={dl.checks} />
        </div>
      )}
      {busy && <p>Checking…</p>}
      {audit && (
        <div class="audit-result">
          {(() => { const [head, ...rest] = auditSummary(audit.answers).split(/(?<=\.) /); return <><h2>{head}</h2>{rest.length > 0 && <p class="callout">{rest.join(' ')}</p>}</>; })()}
          <p class="small">Each answer: its receipt, the attestation evidence behind it (checked offline, as at the time of the answer) and that the two belong together. Answers whose evidence was no longer kept are checked by receipt only.</p>
          <ol class="audit-list">{audit.answers.map((a) => (
            <li key={a.index} class={a.ok ? 'pass' : 'fail'}>
              <details><summary>{a.ok ? 'Valid' : 'Failed'}: {a.model}, {localDateTime(a.answeredAt)}{a.receiptOnly ? ' (receipt only: evidence not kept)' : ''}</summary>
                <Checks checks={[...a.receipt, ...(a.bind ? [a.bind] : []), ...(a.attestation?.checks ?? [])]} />
              </details>
            </li>
          ))}</ol>
        </div>
      )}
      {ev && (
        <div class="evidence-result">
          <h2>{ev.bind && ev.bind.status === 'fail' ? 'Evidence does not match the receipt' : ev.v.state === 'failed' ? 'Evidence failed a check' : ev.v.state === 'demo' ? 'Evidence checks out (demo enclave)' : 'Evidence checks out'}</h2>
          <p class="small">Model <b>{ev.e.model}</b> · provider {ev.e.provider} · checked {localDateTime(ev.e.capturedAt)} · nonce <span class="mono">{ev.e.nonce.slice(0, 16)}…</span></p>
          {ev.bind && <Checks checks={[ev.bind]} />}
          <Checks checks={ev.v.checks} />
          {ev.v.identity?.measurement && <p class="small mono">measurement {ev.v.identity.measurement}</p>}
          <p class="small">To apply revocations Intel published after the answer, run <span class="mono">r0 verify-evidence FILE --fresh</span> on a computer (see the command line docs).</p>
        </div>
      )}
      {err && <p class="error">{err}</p>}
      {res && r && (
        <div>
          <h2>{res.ok ? 'Receipt is valid' : 'Receipt failed a check'}</h2>
          <p class="small">Model <b>{r.core.model}</b> · provider {r.core.provider} · answered {localDateTime(r.core.answeredAt)}</p>
          <Checks checks={res.checks} />
          {validChecked(r.core.checked) && (
            <details class="checked-list"><summary class="small">Checks recorded before sending ({r.core.checked.state})</summary>
              <ul class="small mono">{parseCheckedList(r.core.checked.checks).map((x) => <li key={x.id}>{x.id}: {x.status}</li>)}</ul>
              {r.core.checked.engine && <p class="small">Inference software: {r.core.checked.engine}</p>}
            </details>
          )}
          {res.explorer && <p><a href={res.explorer} target="_blank" rel="noopener noreferrer">Anchoring transaction on {res.anchor?.state === 'anchored' && res.anchor.chainId === 84532 ? 'Base Sepolia (testnet)' : 'Base'}</a></p>}
          <p class="small mono">measurement {r.core.measurement}</p>
        </div>
      )}
      </div>}
      <p class="page-sub">Choose the file. Your device does the checking.</p>
      <FilePick primary label="Choose receipt file" accept="application/json,.json" onFile={async (f) => { setOpen(''); await check(await f.text()); }} />
      <PageRows open={open} setOpen={setOpen} pages={{
        paste: { title: 'Paste it instead', body: () => <>
          <textarea class="paste" {...CODE_FIELD} aria-label="Receipt JSON" onChange={(e) => { const t = (e.target as HTMLTextAreaElement).value; setOpen(''); void check(t); }} />
          <p class="small muted">Paste the receipt's JSON; the check runs when you leave the box.</p>
        </> },
        other: { title: 'Other files you can check', body: () => <>
      <p>Drop a receipt file from r0. Everything is checked on your device: the r0 signature, the enclave signature, the conversation hash (if the file includes it), what your device had checked before sending, and the Merkle proof against the root anchored onchain.</p>
      <p class="small">You can also drop a chat's audit file (every answer of a chat, from the chat's menu), a full proof file (receipt and evidence, from an answer's receipt) or an attestation evidence file (from an answer's checks). Your device then redoes that attestation check offline, as at the time of the answer, using only what is in the file.</p>
        </> },
        download: { title: 'Check a downloaded r0 file', body: () => <>
      <p class="small">The command line (<code>r0.mjs</code>), the relay (<code>r0-relay.mjs</code>) and the two files of the npm package <code>@r0computer/sdk</code> (<code>node.mjs</code>, <code>browser.mjs</code>) are listed by SHA-256 in r0's public key log. Choose the file you have: your device computes its hash, checks the log, and looks for the hash there. The file does not leave this device.</p>
          <FilePick label="Choose downloaded r0 file" accept=".mjs,text/javascript,application/javascript" onFile={async (f) => { setOpen(''); await checkFile(f); }} />
        </> },
      }} rows={[{ id: 'paste', name: 'Paste it instead' }, { id: 'other', name: 'Other files you can check' }, { id: 'download', name: 'Check a downloaded r0 file' }]} />
    </div>
  );
}

