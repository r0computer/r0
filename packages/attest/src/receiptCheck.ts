// Public receipt verification: anyone can check a receipt file. Shared by the web app (in the browser) and the r0 CLI.
import { receiptHash, verifyEnclaveSig, contentHash, reasoningHash, validChecked, parseCheckedList, type Receipt, type CheckedState } from './receipt.ts';
import { anchorWords, checkAnchor, directRpc, explorerTx, ANCHOR_CHAINS, BASE_MAINNET, type AnchorOutcome } from './anchorCheck.ts';
import { verifyConsistency, headMessage } from './tlog.ts';
import { hexToBytes } from './bytes.ts';
import { partsOf, partsHash } from './parts.ts';

export const CHECKED_LABEL = 'What was checked before sending';
export const CHECKED_LOG_LABEL = "The key log state in the receipt is part of r0's public key log today";

/** One-line summary of the recorded state, e.g. "verified: 9 pass, 1 skip; key log of 9 entries; software vLLM …". */
export function describeChecked(c: CheckedState): string {
  const n: Record<string, number> = {};
  for (const x of parseCheckedList(c.checks)) n[x.status] = (n[x.status] ?? 0) + 1;
  const counts = (['pass', 'warn', 'skip', 'fail'] as const).filter((k) => n[k]).map((k) => `${n[k]} ${k}`).join(', ');
  return `as reported by the sending app: ${c.state}; ${counts}${c.keyLog ? `; key log of ${c.keyLog.size} entries, root ${c.keyLog.root.slice(0, 16)}…` : ''}${c.engine ? `; software ${c.engine}` : ''}`;
}

import type { Check } from './types.ts';


/** U-pqstrip: r0's gateway has signed every receipt with ML-DSA-65 since 2026-12-19 17:21 UTC. A receipt that must be
 *  newer has to carry that signature: one dated from 2026-12-20, or one with a field added after it (what was checked
 *  before sending, 2026-12-19 20:18 UTC; the reasoning hash, 2026-12-20). Otherwise whoever could forge the ECDSA
 *  signature (the future attacker the ML-DSA signature is there for) could simply drop it. */
export const PQ_REQUIRED_FROM = '2026-12-20T00:00:00Z';
export function pqExpected(core: Receipt['core']): boolean {
  // SA-receiptfile: a time that does not read as a date counts as new. r0 has always written ISO times, so only a
  // forged core can carry one, and an unreadable date must not turn the missing signature into a skip.
  // Date.parse alone is too loose ('5' reads as 2005), so the exact form r0 writes is required.
  const a = core?.answeredAt as unknown;
  const t = typeof a === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(a) ? Date.parse(a) : NaN;
  return core?.checked !== undefined || core?.reasoningHash !== undefined || !Number.isFinite(t) || t >= Date.parse(PQ_REQUIRED_FROM);
}

/** U-receiptkey: since this time r0's gateway signs a receipt with an enclave signature only if it fetched that exact
 *  signature from the provider itself. Before it, anyone could have had r0 sign a receipt naming a key of their own. */
export const RECEIPT_KEY_RULE = '2026-12-22T10:00:00Z';
export function enclaveKeyNote(core: Receipt['core']): string {
  const t = Date.parse(String(core?.answeredAt ?? ''));
  const after = Number.isFinite(t) && t >= Date.parse(RECEIPT_KEY_RULE);
  return (after ? 'r0 signed this receipt only after fetching this enclave signature from the provider. '
    : 'made before r0 checked where enclave signatures come from, so the key rests on the receipt alone. ')
    + 'Whether the key belongs to the attested enclave is checked by the answer proof file, which carries the evidence.';
}

/** Has the parts every r0 receipt has (nothing is checked yet). Anything else is not a receipt, rather than a bad one. */
export const isReceipt = (r: any): r is Receipt => !!r && typeof r === 'object' && !!r.core && typeof r.core === 'object' && typeof r.receiptHash === 'string'
  && !!r.r0 && typeof r.r0.signer === 'string' && typeof r.r0.signature === 'string';

/** Checks that need no network: receipt hash, r0 signature, enclave signature, conversation hash, demo flag.
 *  receiptSigner: the current r0 receipt key, if known (undefined = cannot compare). */
export async function verifyReceiptLocal(r: Receipt, receiptSigner?: string, receiptPqKeyId?: string, me = 'your device'): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Check['status'], detail?: string, by = me) => checks.push({ id, label, status, detail, by });
  const { verifyMessage } = await import('viem');
  const rh = receiptHash(r.core);
  add('hash', 'Receipt fields are unchanged (hash matches)', rh === r.receiptHash ? 'pass' : 'fail', rh);
  let sigOk = false;
  try { sigOk = await verifyMessage({ address: r.r0.signer as any, message: { raw: rh as any }, signature: r.r0.signature as any }); } catch { /* */ }
  const knownSigner = receiptSigner?.toLowerCase() === r.r0.signer.toLowerCase();
  // SA-receiptfile: without r0's current key (config unreachable) a valid signature only shows that someone signed it.
  add('r0sig', 'Signed by the r0 receipt key', sigOk ? (knownSigner ? 'pass' : 'warn') : 'fail',
    `${r.r0.signer}${!receiptSigner ? ' (r0\'s current receipt key could not be loaded to compare)' : !knownSigner ? ' (not the current r0 key)' : ''}`);
  // Post-quantum signature (ML-DSA-65). Receipts from before it existed simply do not have one.
  if (r.r0pq) {
    const { pqVerify, pqKeyId } = await import('./pqsig.ts');
    let ok = false, id = 'unreadable';
    try { ok = pqVerify(rh, r.r0pq); id = pqKeyId(r.r0pq.publicKey); } catch { ok = false; /* malformed */ }
    const known = receiptPqKeyId === id;
    add('r0pq', 'Post-quantum signature by r0 (ML-DSA-65)', ok ? (known ? 'pass' : 'warn') : 'fail', `key ${id}${known ? '' : !receiptPqKeyId ? ' (r0\'s current post-quantum key could not be loaded to compare)' : ' (not the current r0 key)'}`);
  } else if (pqExpected(r.core)) add('r0pq', 'Post-quantum signature by r0 (ML-DSA-65)', 'fail', 'missing: every receipt r0 made since 2026-12-19 carries it, so it was removed (a receipt without it would rest on the ECDSA signature alone)');
  else add('r0pq', 'Post-quantum signature by r0 (ML-DSA-65)', 'skip', 'older receipt, made before r0 added this signature');
  let encOk = false;
  try { encOk = !!r.core.enclaveSig && verifyEnclaveSig(r.core); } catch { /* malformed */ }
  const encText = typeof (r.core.enclaveSig as { text?: unknown } | undefined)?.text === 'string' ? r.core.enclaveSig!.text.slice(0, 90) : 'unreadable';
  // U-receiptkey: this checks the signature against the key the receipt names. That the key belongs to the attested
  // enclave is shown by the answer proof file (its evidence is checked and bound to the receipt); a receipt alone rests
  // on r0's signature for it, and r0 signs only enclave signatures it fetched from the provider (from RECEIPT_KEY_RULE).
  if (r.core.enclaveSig) add('enclave', 'Answer signed by the enclave key named in the receipt (hash of encrypted request and response)', encOk ? 'pass' : 'fail',
    `${encText}…; ${enclaveKeyNote(r.core)}`, `${me} (key from the receipt)`);
  else add('enclave', 'Answer signed inside the enclave', 'warn', 'no enclave signature in this receipt');
  let contentOk = false;
  try { contentOk = !!(r.salt && r.content) && contentHash(hexToBytes(r.salt), r.content!.messages, r.content!.answer) === r.core.contentHash; } catch { /* malformed */ }
  // U-share: the per-message commitment must describe the same conversation (and what went with it).
  let partsOk = true;
  if (contentOk && r.core.partsHash !== undefined) {
    try { partsOk = partsHash(partsOf(hexToBytes(r.salt!), r.content!.messages, r.content!.answer, r.content!.uses)) === r.core.partsHash; } catch { partsOk = false; }
  }
  if (r.salt && r.content) add('content', 'The conversation in this file matches the receipt', contentOk && partsOk ? 'pass' : 'fail', contentOk && !partsOk ? 'the list of messages used for sharing does not match' : undefined);
  else if (r.content) add('content', 'The conversation in this file matches the receipt', 'fail', 'the salt needed to check it was removed');
  else add('content', 'The conversation in this file matches the receipt', 'skip', 'shared without content (only hashes)');
  // Item 76: the model's reasoning. Receipts made before it carry no reasoning hash; then reasoning in the file is
  // shown as not covered, never as checked.
  const REASONING = "The model's reasoning in this file matches the receipt";
  const fileReasoning = r.content && typeof r.content.reasoning === 'string' && r.content.reasoning ? r.content.reasoning : undefined;
  if (r.core.reasoningHash !== undefined) {
    if (!(r.salt && r.content)) add('reasoning', REASONING, 'skip', 'shared without content (only hashes)');
    else {
      let ok = false;
      try { ok = !!fileReasoning && reasoningHash(hexToBytes(r.salt), fileReasoning) === r.core.reasoningHash; } catch { /* malformed */ }
      add('reasoning', REASONING, ok ? 'pass' : 'fail', ok ? undefined : fileReasoning ? 'the reasoning was changed' : 'the receipt covers reasoning that this file does not have');
    }
  } else if (fileReasoning) add('reasoning', REASONING, 'warn', 'this receipt does not cover the reasoning (made before receipts covered it); only the answer is covered');
  const ck = r.core.checked;
  if (ck === undefined) add('checked', CHECKED_LABEL, 'skip', 'older receipt, made before r0 recorded this');
  else if (!validChecked(ck)) add('checked', CHECKED_LABEL, 'fail', 'malformed record');
  else {
    const failed = parseCheckedList(ck.checks).filter((x) => x.status === 'fail').map((x) => x.id);
    add('checked', CHECKED_LABEL, failed.length ? 'fail' : ck.state === 'verified' ? 'pass' : 'warn', (failed.length ? `sent although failed: ${failed.join(', ')}; ` : '') + describeChecked(ck));
  }
  if (r.core.demo) add('demo', 'Answer came from a real enclave', 'warn', 'DEMO MODE receipt: simulated enclave, no hardware guarantees', 'r0');
  return checks;
}

export async function verifyReceipt(r: Receipt, o: { api: string; me?: string; fetchImpl?: typeof fetch; /** Base Sepolia node */ rpc?: string; /** Base mainnet node */ rpcBase?: string; /** W3: a chain read (the app reads through r0's relay) */ read?: (method: string, params: unknown[], chainId: number) => Promise<unknown> }): Promise<{ checks: Check[]; ok: boolean; explorer?: string; anchor?: AnchorOutcome }> {
  const me = o.me ?? 'your device', f = o.fetchImpl ?? fetch, API = o.api;
  let cfg: any;
  try { cfg = await (await f(API + '/config', { credentials: 'omit' })).json(); } catch { /* offline */ }
  const checks = await verifyReceiptLocal(r, cfg?.receiptSigner, cfg?.receiptPqKeyId, me);
  const add = (id: string, label: string, status: Check['status'], detail?: string, by = me) => checks.push({ id, label, status, detail, by });
  const rh = receiptHash(r.core);
  // The key log head the browser accepted must be a prefix of today's signed log.
  const kl = validChecked(r.core.checked) ? r.core.checked.keyLog : undefined;
  if (kl) {
    // Only a network failure is a warning. Anything r0 answers that does not verify (unsigned or malformed head,
    // malformed proof) fails: this check exists to catch r0 rewriting its own log.
    // r0's current key from its config; failing that, the key that signed this receipt (its signature was checked above).
    const signer: string | undefined = cfg?.receiptSigner ?? (checks.find((c) => c.id === 'r0sig')?.status !== 'fail' ? r.r0.signer : undefined);
    let h: any, net = true;
    try {
      const { verifyMessage } = await import('viem');
      const res = await f(API + '/keylog/head', { credentials: 'omit' });
      if (res.ok === false) throw new Error(`HTTP ${res.status}`); // busy or down: not an answer about the log
      net = false;
      h = await res.json().catch(() => undefined);
      const signerOk = !!signer && !!h && typeof h.signer === 'string' && String(h.signer).toLowerCase() === signer.toLowerCase()
        && Number.isSafeInteger(h.size) && typeof h.root === 'string' && /^[0-9a-f]{64}$/.test(h.root)
        && await verifyMessage({ address: h.signer, message: headMessage(h), signature: h.signature }).catch(() => false);
      if (!signer) add('checkedlog', CHECKED_LOG_LABEL, 'warn', 'could not load r0\'s signing key to check today\'s log head');
      else if (!signerOk) add('checkedlog', CHECKED_LOG_LABEL, 'fail', 'today\'s log head is not signed by r0\'s receipt key');
      else if (kl.size > h.size) add('checkedlog', CHECKED_LOG_LABEL, 'fail', `receipt saw ${kl.size} entries, the log now has ${h.size}: the log shrank`);
      else if (kl.size === h.size) add('checkedlog', CHECKED_LOG_LABEL, h.root === kl.root ? 'pass' : 'fail', h.root === kl.root ? `same log of ${h.size} entries` : 'same size, different root: the log was rewritten');
      else {
        net = true;
        const pr = await f(`${API}/keylog/consistency?first=${kl.size}&second=${h.size}`, { credentials: 'omit' });
        if (pr.ok === false && pr.status !== 400) throw new Error(`HTTP ${pr.status}`);
        net = false;
        const p = await pr.json().catch(() => undefined);
        let ok = false;
        try { ok = Array.isArray(p?.proof) && p.proof.every((x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)) && verifyConsistency(kl.size, h.size, hexToBytes(kl.root), hexToBytes(h.root), p.proof.map((x: string) => hexToBytes(x))); } catch { ok = false; }
        add('checkedlog', CHECKED_LOG_LABEL, ok ? 'pass' : 'fail', ok ? `${kl.size} entries then, ${h.size} now; consistency proof checked` : 'the log was rewritten after this receipt');
      }
    } catch (e: any) { add('checkedlog', CHECKED_LOG_LABEL, net ? 'warn' : 'fail', (net ? 'could not reach r0: ' : 'could not check r0\'s answer: ') + e.message); }
  }
  // inclusion (X2): worked out here from the public list or the proof in the file; the root is read from the contract.
  let explorer: string | undefined, anchor: AnchorOutcome | undefined;
  const LABEL = 'Receipt hash is anchored onchain (Base)';
  try {
    const sepolia = directRpc(o.rpc ?? 'https://sepolia.base.org', f), mainnet = directRpc(o.rpcBase ?? 'https://mainnet.base.org', f);
    anchor = await checkAnchor(r, {
      rpc: o.read ?? ((m, p, id) => (id === BASE_MAINNET ? mainnet : sepolia)(m, p)),
      list: async (id) => { const res = await f(`${API}/receipts/batches?chain=${id}`, { credentials: 'omit' }); if (res.ok === false) throw new Error(`HTTP ${res.status}`); return res.json(); },
    });
    const w = anchorWords(anchor);
    if (anchor.state === 'anchored') {
      if (anchor.proof.tx) explorer = explorerTx(anchor.chainId, anchor.proof.tx);
      add('anchor', LABEL, 'pass', `${w.title}; root ${anchor.proof.root.slice(0, 18)}… read from the contract`, `${me} + ${ANCHOR_CHAINS[anchor.chainId].name}`);
    } else if (anchor.state === 'mismatch' && anchor.file && checks.some((c) => c.status === 'fail')) {
      // NIGHT-4h: the file contradicts itself and a row above already says so: the chain was not read, not failed
      add('anchor', LABEL, 'skip', 'not read: this file was changed (see the failed check above), and a changed file cannot match the chain');
    } else add('anchor', LABEL, anchor.state === 'mismatch' ? 'fail' : 'warn', `${w.title}${anchor.state === 'pending' ? '' : `: ${w.text}`}`);
  } catch (e: any) { add('anchor', LABEL, 'warn', 'could not be checked: ' + String(e?.message ?? e).slice(0, 120)); }
  return { checks, ok: !checks.some((c) => c.status === 'fail'), explorer, anchor };
}
