// U-receiptkey: enclave signatures r0 itself fetched from a provider. POST /receipts signs a core that carries an
// enclave signature only if that exact signature came through GET /v1/signature here, so nobody can get r0 to sign a
// receipt whose "enclave" signature was made with a key of their own. Only a hash of (key, text, signature) is kept,
// in memory, for a few hours; the text is model:sha256(encrypted request):sha256(encrypted response), never content.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, enc } from '../../attest/src/bytes.ts';

const idOf = (key: string, text: string, signature: string) => bytesToHex(sha256(enc.encode(`${key.toLowerCase()}\n${text}\n${signature.toLowerCase()}`)));

export class SeenSignatures {
  private seen = new Map<string, number>(); // id -> time noted (insertion order = age order)
  constructor(private ttlMs = 6 * 3600_000, private max = 200_000, private now: () => number = Date.now) {}

  /** Notes a provider's /v1/signature answer (JSON body); anything else is ignored. */
  note(body: Uint8Array): void {
    let j: any;
    try { j = JSON.parse(new TextDecoder().decode(body)); } catch { return; }
    if (!j || typeof j.text !== 'string' || typeof j.signature !== 'string' || typeof j.signing_address !== 'string') return;
    this.prune();
    const id = idOf(j.signing_address, j.text, j.signature);
    this.seen.delete(id);
    this.seen.set(id, this.now());
    while (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value!);
  }

  has(sig: { text: string; signature: string; signing_key: string }): boolean {
    this.prune();
    return this.seen.has(idOf(sig.signing_key, sig.text, sig.signature));
  }

  get size() { return this.seen.size; }

  private prune() {
    const cut = this.now() - this.ttlMs;
    for (const [id, at] of this.seen) { if (at >= cut) break; this.seen.delete(id); }
  }
}
