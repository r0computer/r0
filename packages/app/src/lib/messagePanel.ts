// Verification panel for one answer: model, enclave measurement, chip vendor checks, encryption, enclave signature,
// receipt. Each row is green (pass), red (fail), amber (warn) or grey (skip) with one plain sentence.
// Pure function of what is stored with the message plus local receipt checks, so it is testable and needs no network.
import type { Check, CheckStatus } from '../../../attest/src/types.ts';
import type { Msg } from './chats.ts';
import { anchorWords, explorerTx, type AnchorOutcome } from '../../../attest/src/anchorCheck.ts';

export interface Row { id: string; title: string; status: CheckStatus; sentence: string; detail?: string; href?: string; hrefText?: string }

/** C1, X2: result of the on-demand check against r0's contract on Base (Base Sepolia for older receipts). */
export interface AnchorResult { status: CheckStatus; sentence: string; detail?: string; explorer?: string }
export function anchorResult(o: AnchorOutcome): AnchorResult {
  const w = anchorWords(o);
  return { status: o.state === 'anchored' ? 'pass' : o.state === 'mismatch' ? 'fail' : 'warn', sentence: `${w.title}. ${w.text}`,
    ...(o.state === 'anchored' ? { detail: `root ${o.proof.root}`, explorer: o.proof.tx ? explorerTx(o.chainId, o.proof.tx) : undefined } : {}) };
}

const short = (h?: string, n = 16) => (h ? (h.length > n + 2 ? h.slice(0, n) + '…' : h) : '');

/** Worst status of the given check ids; undefined if none of them were recorded. */
function worst(checks: { id: string; status: CheckStatus }[], ids: string[]): { status: CheckStatus; failed?: { id: string; status: CheckStatus; label?: string; detail?: string } } | undefined {
  const hit = checks.filter((c) => ids.includes(c.id));
  if (!hit.length) return undefined;
  for (const s of ['fail', 'warn'] as const) {
    const f = hit.find((c) => c.status === s);
    if (f) return { status: s, failed: f };
  }
  return { status: hit.every((c) => c.status === 'skip') ? 'skip' : 'pass' };
}

const INTEL = ['report', 'quote', 'intel', 'debug', 'fresh', 'eventlog', 'mrtd', 'compose'];
const NVIDIA = ['gpu', 'gpu-nonce'];

/** U-identity: the Model row when no measured or signed configuration names the weights. */
export const NAMED_NOT_PROVEN = 'Named by the provider, not proven: the report proves the enclave, not which weights run.';
/** "<repo> at <rev7>, named in ... configuration." from the weights check (the caveats stay in the check's details). */
function weightsLine(detail = ''): string {
  const m = detail.match(/^(\S+) at revision (\w+), served as \S+ by \S+ in (the compose file measured at boot|\S+)/);
  return m ? `${m[1]} at ${m[2]}, named in ${m[3] === 'the compose file measured at boot' ? 'measured' : 'signed'} configuration.` : detail;
}

export function messageRows(m: Msg, receiptChecks?: Check[], anchorNote?: string, later?: { state: 'ok' | 'revoked' | 'unchecked'; at: string; reason?: string }, anchor?: AnchorResult): Row[] {
  const v = m.verify;
  const rows: Row[] = [];
  const demo = v?.state === 'demo';
  const checks = v?.checks ?? [];
  const legacy = !!v && !v.checks; // answers saved before checks were stored with each message

  // 1. Model
  if (!v || !m.model) rows.push({ id: 'model', title: 'Model', status: 'skip', sentence: 'No model was recorded for this answer.' });
  else if (demo) rows.push({ id: 'model', title: 'Model', status: 'warn', sentence: `Answered by ${m.model}, a demo simulator on r0's server. It is not a real model in verified hardware.` });
  else if ((m.error || m.stopped) && !m.content) rows.push({ id: 'model', title: 'Model', status: v.state === 'failed' ? 'fail' : 'skip', sentence: m.stopped ? `No answer from ${m.model}: you stopped it before any text arrived.` : `No answer from ${m.model}: the request did not complete.` });
  else {
    // U-identity: the name is the provider's; only measured or signed configuration can say which weights answer
    const w = checks.find((c) => c.id === 'weights');
    const base = `Answered by ${m.model}, served by ${v.provider}.`;
    if (v.state === 'failed') rows.push({ id: 'model', title: 'Model', status: 'fail', sentence: base });
    else if (w?.status === 'pass') rows.push({ id: 'model', title: 'Model', status: 'pass', sentence: `${base} Weights: ${weightsLine(w.detail)}` });
    else if (w?.status === 'warn') rows.push({ id: 'model', title: 'Model', status: 'warn', sentence: `${base} ${w.detail ?? ''}`.trim() });
    else rows.push({ id: 'model', title: 'Model', status: 'skip', sentence: `${base} ${NAMED_NOT_PROVEN}` });
  }

  // 2. Enclave measurement
  if (v?.measurement) rows.push({ id: 'measurement', title: 'Enclave measurement', status: demo ? 'warn' : 'pass', sentence: demo ? 'Measurement of the simulated enclave. It identifies r0 demo code, not verified hardware.' : 'This hash identifies the exact software the enclave started. Your device checked it before sending.', detail: v.measurement });
  else rows.push({ id: 'measurement', title: 'Enclave measurement', status: v?.state === 'failed' ? 'fail' : 'skip', sentence: 'No enclave measurement was recorded, so nothing was sent to an unverified enclave.' });

  if (v?.kem) {
    // Sealed-body provider (EHBP): CPU confidential VM + signed code release; no GPU evidence of its own.
    const hw = worst(checks, ['quote']);
    if (demo) rows.push({ id: 'hardware', title: 'Hardware report', status: 'warn', sentence: 'Not checked: demo mode has no hardware report.' });
    else if (!hw) rows.push({ id: 'hardware', title: 'Hardware report', status: 'skip', sentence: 'No hardware report was recorded.' });
    else rows.push({ id: 'hardware', title: 'Hardware report', status: hw.status, sentence: hw.status === 'pass' ? `The CPU vendor signed the hardware report${v.teeType ? ` (${v.teeType.replace(/ \(.*/, '')})` : ''}, created fresh for this chat.` : `Hardware check failed: ${hw.failed?.label ?? hw.failed?.id}.` });
    const code = worst(checks, ['provenance', 'policy']);
    if (demo) rows.push({ id: 'code', title: 'Signed code', status: 'warn', sentence: 'Not checked: the simulated enclave runs r0 demo code.' });
    else if (!code) rows.push({ id: 'code', title: 'Signed code', status: 'skip', sentence: 'No code release was recorded.' });
    else rows.push({ id: 'code', title: 'Signed code', status: code.status, sentence: code.status === 'pass' ? 'The enclave runs a code release that is signed and publicly logged, and its measurement matches that release.' : `Code check failed: ${code.failed?.label ?? code.failed?.id}.` });
    const pq = v.kem === 'xwing';
    const scheme = pq ? 'hybrid post-quantum encryption (X25519 + ML-KEM-768)' : 'X25519 encryption';
    const bind = worst(checks, ['policy', 'binding']);
    if (demo) rows.push({ id: 'encryption', title: 'Encryption', status: 'warn', sentence: `Encrypted to the simulated enclave, whose key r0 holds, with ${scheme}.` });
    else rows.push({ id: 'encryption', title: 'Encryption', status: bind?.status ?? 'skip', sentence: bind?.status === 'pass' ? `Your message and the answer were encrypted to a key this enclave's attestation endorses, with ${scheme}.` : 'The encryption key was not proven to belong to this enclave.' });
  } else {
    // 3. CPU vendor: Intel TDX, or AMD SEV-SNP (NEAR models on AMD carry an 'amd' check)
    const isAmd = checks.some((c) => c.id === 'amd');
    const [rid, vendor, title] = isAmd ? ['hardware', 'AMD', 'AMD SEV-SNP'] : ['intel', 'Intel', 'Intel TDX'];
    const cpu = worst(checks, isAmd ? [...INTEL.filter((x) => x !== 'intel'), 'amd'] : INTEL);
    if (demo) rows.push({ id: rid, title, status: 'warn', sentence: `Not checked: demo mode has no ${vendor} hardware report.` });
    else if (legacy || !cpu) rows.push({ id: rid, title, status: 'skip', sentence: legacy ? 'Not recorded for answers saved before this panel existed.' : `No ${vendor} hardware report was recorded.` });
    else if (cpu.status === 'pass') rows.push({ id: rid, title, status: 'pass', sentence: `${vendor} signed the hardware report: a confidential VM, not in debug mode, created fresh for this chat.` });
    else rows.push({ id: rid, title, status: cpu.status, sentence: cpu.status === 'fail' ? `${vendor} check failed: ${cpu.failed?.label ?? cpu.failed?.id}.` : `${vendor} signed the report, with a warning: ${cpu.failed?.detail ?? cpu.failed?.label ?? ''}`.trim() });

    // 4. NVIDIA
    const gpu = worst(checks, NVIDIA);
    const n = v?.gpuCount;
    if (demo) rows.push({ id: 'nvidia', title: 'NVIDIA GPUs', status: 'warn', sentence: 'Not checked: demo mode has no GPU evidence.' });
    else if (legacy || !gpu) rows.push({ id: 'nvidia', title: 'NVIDIA GPUs', status: 'skip', sentence: legacy ? 'Not recorded for answers saved before this panel existed.' : 'No GPU evidence was recorded.' });
    else if (gpu.status === 'pass') rows.push({ id: 'nvidia', title: 'NVIDIA GPUs', status: 'pass', sentence: `NVIDIA confirmed ${n ? `${n} genuine GPU${n > 1 ? 's' : ''}` : 'genuine GPUs'} in confidential mode, for this chat's random nonce.` });
    else rows.push({ id: 'nvidia', title: 'NVIDIA GPUs', status: gpu.status, sentence: gpu.status === 'fail' ? `NVIDIA check failed: ${gpu.failed?.label ?? gpu.failed?.id}.` : `NVIDIA evidence came with a warning: ${gpu.failed?.detail ?? gpu.failed?.label ?? ''}`.trim() });

    // 4b. Inference software (answers verified since this check existed; older answers have no such line)
    const eng = checks.find((c) => c.id === 'engine');
    if (eng && !demo) {
      const what = eng.detail?.replace(/;.*$/, '').replace(/ is blocked:.*$/, '');
      // NIGHT-1ai: a shared machine runs several model servers; the list itself is the sentence, so the detail line keeps
      // only where the block list came from (it repeated the whole list before).
      const several = /[)…], | \+\d|next to \d/.test(what ?? ''), note = eng.detail?.includes(';') ? eng.detail.replace(/^[^;]*;\s*/, '') : '';
      rows.push({ id: 'engine', title: 'Inference software', status: eng.status,
        sentence: eng.status === 'pass' ? `The enclave runs ${what}. ${several ? 'None of them is' : 'It is not'} on r0's list of known-vulnerable builds.`
          : eng.status === 'fail' ? `Blocked: ${eng.detail}.`
          : 'The attested data does not name the inference software, so r0 could not check it against known-vulnerable builds.',
        detail: eng.status === 'pass' && note ? (note.startsWith('r0') ? note : note[0].toUpperCase() + note.slice(1)) + '.' : undefined });
    }

    // 5. Encryption to the enclave key
    const bind = worst(checks, ['binding']);
    if (demo) rows.push({ id: 'encryption', title: 'Encryption', status: 'warn', sentence: 'Encrypted to the simulated enclave, whose key r0 holds.' });
    else if (legacy || !bind) rows.push({ id: 'encryption', title: 'Encryption', status: 'skip', sentence: 'Not recorded for this answer.' });
    else rows.push({ id: 'encryption', title: 'Encryption', status: bind.status, sentence: bind.status === 'pass' ? `Your message was encrypted${v?.provider === 'chutes' ? ' with post-quantum encryption (ML-KEM-768)' : ''} to a key that only this enclave holds.` : 'The encryption key was not proven to belong to this enclave.' });
    // U-chutesorder: the provider's sealed stream has no chunk numbers (NEAR AI and Tinfoil streams do).
    // U-chutesorder2: since 2026-12-23 every piece carries a sealed running count, which catches a moved piece.
    if (v?.provider === 'chutes' && !legacy && m.counted) rows.push({ id: 'order', title: 'Answer order', status: 'pass',
      sentence: 'Each piece carried an encrypted running count, so a piece moved on the way would have been refused. One removed from the middle would still not show.',
      detail: "This provider's format seals each piece on its own and does not number them. Its front servers or r0's gateway could still drop a whole piece; no one on the way can read or change one." });
    else if (v?.provider === 'chutes' && !legacy) rows.push({ id: 'order', title: 'Answer order', status: 'skip',
      sentence: 'The pieces of this answer carry no numbers: a cut shows as incomplete, but a piece removed or moved on the way would not show.',
      detail: "This provider's format seals each piece on its own. Its front servers or r0's gateway could drop or reorder whole pieces; no one on the way can read or change one." });
  }

  // 6 + 7. Receipt checks (local only: no network call, so r0 cannot link this check to you)
  const rc = (id: string) => receiptChecks?.find((c) => c.id === id);
  if (!m.receipt) {
    rows.push({ id: 'signature', title: 'Enclave signature', status: 'skip', sentence: 'No receipt for this answer, so there is no enclave signature to check.' });
    rows.push({ id: 'receipt', title: 'Receipt', status: 'skip', sentence: m.stopped ? 'No receipt: you stopped this answer.' : m.error ? 'No receipt: the answer did not complete.' : 'No receipt was issued for this answer.' });
  } else if (!receiptChecks) {
    rows.push({ id: 'signature', title: 'Enclave signature', status: 'skip', sentence: 'Checking…' });
    rows.push({ id: 'receipt', title: 'Receipt', status: 'skip', sentence: 'Checking…' });
  } else {
    const es = rc('enclave');
    rows.push({ id: 'signature', title: 'Enclave signature', status: demo && es?.status === 'pass' ? 'warn' : es?.status ?? 'skip',
      sentence: es?.status === 'pass' ? (demo ? 'The simulated enclave signed a hash of this request and answer.' : 'The enclave signed a hash of this exact request and answer, with the key from its attested report.')
        : es?.status === 'fail' ? 'The enclave signature does not match this answer.' : v?.kem ? 'This provider does not sign single answers; the receipt names the attested key the answer was encrypted to.' : 'The provider did not return an enclave signature for this answer.',
      detail: m.receipt.core.enclaveSig?.signing_key });
    // Item 76: the reasoning shown above the answer is covered by its own salted hash (receipts from before then: not).
    const shown = typeof m.reasoning === 'string' && m.reasoning ? m.reasoning : undefined;
    const hashed = !!m.receipt.core.reasoningHash;
    const mismatch: Check | undefined = hashed && shown !== m.receipt.content?.reasoning
      ? { id: 'reasoning', label: "The model's reasoning shown here matches the receipt", status: 'fail', by: 'your device' } : undefined;
    const parts = [rc('hash'), rc('r0sig'), rc('content'), rc('reasoning')?.status === 'fail' ? rc('reasoning') : mismatch, rc('checked')?.status === 'fail' ? rc('checked') : undefined].filter(Boolean) as Check[];
    const bad = parts.find((c) => c.status === 'fail') ?? parts.find((c) => c.status === 'warn');
    const covers = hashed ? ' and of the reasoning shown above' : '';
    rows.push({ id: 'receipt', title: 'Receipt', status: bad?.status ?? 'pass',
      sentence: !bad ? (shown !== undefined && !hashed ? 'r0 signed a receipt for this answer: a salted hash of the chat, never the text. It does not cover the reasoning (older receipt).'
        : `r0 signed a receipt for this answer. It holds a salted hash of the chat${covers}, never the text.`)
        : bad.status === 'fail' ? `Receipt check failed: ${bad.label.toLowerCase()}.` : `Receipt is signed, with a warning: ${bad.detail ?? bad.label}.`,
      detail: m.receipt.receiptHash });
    rows.push(!anchor
      ? { id: 'anchor', title: 'Onchain anchor', status: 'skip', sentence: `Not checked yet. ${anchorNote ? `Receipt hashes are anchored in batches on ${anchorNote}.` : ''}`.trim() }
      : { id: 'anchor', title: 'Onchain anchor', status: anchor.status, sentence: anchor.sentence, detail: anchor.detail, ...(anchor.explorer ? { href: anchor.explorer, hrefText: 'Anchoring transaction on Basescan' } : {}) });
  }
  // 7b. Page watch (item 112): only answers sent since it existed carry it.
  if (m.page) rows.push(!m.page.watched
    ? { id: 'page', title: 'This page', status: 'skip', sentence: 'Changes to this page were not watched when this message was sent.' }
    : m.page.changes === 0
      ? { id: 'page', title: 'This page', status: 'pass', sentence: 'Nothing outside r0 changed this page before this message was sent or while its answer arrived. A browser extension that only reads the page leaves no trace, so this cannot rule one out.' }
      : { id: 'page', title: 'This page', status: 'warn', sentence: `Something outside r0 changed this page before this message was sent or while its answer arrived (${m.page.first ?? 'details not kept'}${m.page.changes > 1 ? `, and ${m.page.changes - 1} more` : ''}). A browser extension, or the browser's translation, may have read this chat in plain text.` });
  // 7c. U-memory: which saved notes went with this request (inside the encrypted body, covered by the receipt's hash)
  if (m.memory?.length) rows.push({ id: 'memory', title: 'Memory', status: 'skip',
    sentence: `${m.memory.length === 1 ? 'One note' : `${m.memory.length} notes`} from your memory went with this request, encrypted like your message. Picked on this device; they are part of what the receipt's hash covers.`,
    detail: m.memory.map((t) => `- ${t}`).join('\n') });
  // 8. Later re-check of the kept evidence with fresh Intel data (lib/revocation.ts)
  if (m.restored) rows.push({ id: 'restored', title: 'Restored from a file', status: 'skip', sentence: `This answer came from ${m.restored.kind === 'backup' ? 'an encrypted backup' : m.restored.kind === 'export' ? 'a readable export' : 'another app'} restored on ${m.restored.at.slice(0, 10)}. The checks shown here were run by the device that made the file, not by this one; anyone who could edit the file could have changed them. A receipt is checked again by this device.` });
  if (later) {
    const day = later.at.slice(0, 10);
    rows.push(later.state === 'revoked'
      ? { id: 'later', title: 'Checked again later', status: 'fail', sentence: `Checked again on ${day} with fresh Intel data: the enclave that wrote this answer no longer passes. Treat this answer as possibly exposed.`, detail: later.reason }
      : later.state === 'ok'
        ? { id: 'later', title: 'Checked again later', status: 'pass', sentence: `Checked again on ${day} with fresh Intel data: still passes. No revocation affects this enclave.` }
        : { id: 'later', title: 'Checked again later', status: 'skip', sentence: `Not checked again: ${later.reason ?? 'no fresh data'}.` });
  }
  return rows;
}

export function overall(rows: Row[]): CheckStatus {
  if (rows.some((r) => r.status === 'fail')) return 'fail';
  if (rows.some((r) => r.status === 'warn')) return 'warn';
  return 'pass';
}

export { short };
