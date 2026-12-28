// BOX-page: the check that runs on the visitor's device. Loaded only when a record is shown (it holds the hash and
// signature code, the only third-party code of the agents host: @noble/hashes and @noble/curves, MIT).
// What it checks, in this order: the text in the record against the fingerprint in the receipt (salted SHA-256), the
// receipt fields against their hash and r0's signature (secp256k1, the key r0 publishes), the enclave's signature,
// and, once r0 has anchored it, the path from the receipt to the batch root that r0's contract on Base holds.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { contentHash, reasoningHash, receiptHash, verifyEnclaveSig, type Receipt } from '../../attest/src/receipt.ts';
import { checkAnchor, directRpc, explorerTx, chainText, BASE_MAINNET, type AnchorOutcome } from '../../attest/src/anchorCheck.ts';
import { hexToBytes, bytesToHex, enc, concat } from '../../attest/src/bytes.ts';

export interface Line { id: 'text' | 'sig' | 'enclave'; ok: boolean; text: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const utc = (iso: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : iso);

/** The address that made an Ethereum personal signature over a 32-byte hash, or undefined. */
export function signerOf(hash32: string, sig: string): string | undefined {
  try {
    const s = hexToBytes(sig);
    if (s.length !== 65) return undefined;
    const v = s[64] >= 27 ? s[64] - 27 : s[64];
    if (v !== 0 && v !== 1) return undefined;
    const rec = new Uint8Array(65); rec[0] = v; rec.set(s.subarray(0, 64), 1);
    const msg = keccak_256(concat(enc.encode('\x19Ethereum Signed Message:\n32'), hexToBytes(hash32)));
    const pub = secp256k1.Point.fromBytes(secp256k1.recoverPublicKey(rec, msg, { prehash: false })).toBytes(false);
    return '0x' + bytesToHex(keccak_256(pub.subarray(1)).subarray(12));
  } catch { return undefined; }
}

/** The checks that need no network. `r0Key`: r0's receipt key as the API publishes it. */
export function checkRecord(r: Receipt, r0Key: string): Line[] {
  let same = false;
  try {
    same = !!r.salt && !!r.content && contentHash(hexToBytes(r.salt), r.content.messages, r.content.answer) === r.core.contentHash;
    if (same && r.core.reasoningHash !== undefined) same = !!r.content!.reasoning && reasoningHash(hexToBytes(r.salt!), r.content!.reasoning) === r.core.reasoningHash;
  } catch { same = false; }
  const rh = (() => { try { return receiptHash(r.core); } catch { return ''; } })();
  const who = rh && rh === r.receiptHash ? signerOf(rh, r.r0?.signature ?? '') : undefined;
  const sigOk = !!who && who === String(r.r0?.signer).toLowerCase() && who === r0Key.toLowerCase();
  let encOk = false;
  try { encOk = verifyEnclaveSig(r.core); } catch { encOk = false; }
  return [
    same ? { id: 'text', ok: true, text: 'What the agent was told and what it decided are exactly what the receipt was made for: their fingerprint matches.' }
      : { id: 'text', ok: false, text: `This record was changed. What it says now does not match the fingerprint r0 signed at ${utc(r.core.answeredAt)}, so it is not what the agent was told or what it decided.` },
    sigOk ? { id: 'sig', ok: true, text: `The receipt is unchanged and signed by r0's receipt key (${short(who!)}).` }
      : { id: 'sig', ok: false, text: rh !== r.receiptHash ? 'The receipt itself was changed after r0 signed it.' : "The receipt is not signed by r0's current receipt key." },
    encOk ? { id: 'enclave', ok: true, text: `The model's enclave signed the answer it sent (key ${short(r.core.enclaveSig!.signing_key)}).` }
      : { id: 'enclave', ok: false, text: "The enclave's signature on the answer does not check out." },
  ];
}

/** Is it on Base? Uses the path in the record (made by r0, not trusted) and reads the root from r0's contract on a
 *  public Base node. Without a path: not yet. */
export async function onBase(r: Receipt, nextAt: number | undefined, f: typeof fetch = fetch, now = Date.now()): Promise<{ state: 'yes' | 'not-yet' | 'no' | 'unknown'; text: string; href?: string }> {
  if (!r.anchor) {
    const min = nextAt ? Math.max(1, Math.min(60, Math.ceil((nextAt - now) / 60_000))) : 60;
    return { state: 'not-yet', text: `Not yet. r0 usually writes receipts to Base within a minute; the next batch is due in about ${min} min.` };
  }
  const rpc = { [BASE_MAINNET]: directRpc('https://mainnet.base.org', f), 84532: directRpc('https://sepolia.base.org', f) } as Record<number, ReturnType<typeof directRpc>>;
  let o: AnchorOutcome;
  try { o = await checkAnchor(r, { rpc: (m, p, id) => rpc[id](m, p), list: async () => { throw new Error('not used'); } }); }
  catch (e: any) { return { state: 'unknown', text: `Could not read Base right now (${String(e?.message ?? e).slice(0, 80)}).` }; }
  if (o.state === 'anchored') {
    const when = utc(new Date(o.time * 1000).toISOString());
    return { state: 'yes', text: `Yes, ${o.batch !== undefined ? `batch ${o.batch}, ` : ''}since ${when}${o.chainId !== BASE_MAINNET ? ` (${chainText(o.chainId)})` : ''}. Read from r0's contract on Base just now, on this device.`, href: o.proof.tx ? explorerTx(o.chainId, o.proof.tx) : undefined };
  }
  if (o.state === 'mismatch') return { state: 'no', text: o.file ? 'No: the changed record is not the one r0 wrote to Base.' : `No: ${o.why}.` };
  return { state: 'unknown', text: `Could not tell right now: ${'why' in o ? o.why : 'no answer'}.` };
}
