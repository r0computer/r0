// dstack (Phala) CVM event log replay: RTMR[i] = sha384(RTMR[i] || digest), starting from 48 zero bytes.
// Event digest for dstack runtime events = sha384(event_type u32 LE || ":" || event || ":" || payload).
import { sha384, sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concat, enc, hexToBytes } from './bytes.ts';

export interface DstackEvent { imr: number; event_type: number; digest: string; event: string; event_payload: string }

export function replayRtmrs(events: DstackEvent[]): string[] {
  const r: Uint8Array[] = [0, 1, 2, 3].map(() => new Uint8Array(48));
  for (const e of events) {
    if (e.imr < 0 || e.imr > 3) throw new Error('bad imr');
    r[e.imr] = sha384(concat(r[e.imr], hexToBytes(e.digest)));
  }
  return r.map(bytesToHex);
}

export function dstackEventDigest(e: DstackEvent): string {
  const t = new Uint8Array(4);
  new DataView(t.buffer).setUint32(0, e.event_type >>> 0, true);
  return bytesToHex(sha384(concat(t, enc.encode(':'), enc.encode(e.event), enc.encode(':'), hexToBytes(e.event_payload))));
}

/** Events the dstack OS writes once at boot. An app inside the enclave can add its own RTMR3 events later (the guest
 *  agent's emit-event call), so a second event with one of these names could replace the identity r0 reads. */
export const DSTACK_IDENTITY_EVENTS = ['system-preparing', 'app-id', 'compose-hash', 'instance-id', 'boot-mr-done', 'mr-kms', 'os-image-hash', 'key-provider', 'system-ready'];

/** Returns the payloads of RTMR3 runtime events after checking every digest. The first event of a name wins; an identity
 *  event that appears twice is refused. */
export function rtmr3Events(events: DstackEvent[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of events) {
    if (e.imr !== 3) continue;
    if (dstackEventDigest(e) !== e.digest.toLowerCase()) throw new Error(`event digest mismatch: ${e.event}`);
    if (Object.hasOwn(out, e.event)) {
      if (DSTACK_IDENTITY_EVENTS.includes(e.event)) throw new Error(`boot event "${e.event}" appears twice: a later event could replace the app identity`);
      continue;
    }
    out[e.event] = e.event_payload;
  }
  return out;
}

export function sha256Hex(s: string | Uint8Array): string {
  return bytesToHex(sha256(typeof s === 'string' ? enc.encode(s) : s));
}
