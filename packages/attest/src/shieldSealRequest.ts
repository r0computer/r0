// Sealing one Shielded request to a checked forwarder (shieldSeal.ts checks it first). Kept apart from the checker:
// the app's Shielded code loads this with the first screen (the EHBP code is there already for voice), and hands
// sealShielded to the sealed transport, which loads later (sealTurn.ts), so the bundler makes no extra shared chunk.
import { enc, hexToBytes } from './bytes.ts';
import { KEM_XWING } from './hpke.ts';
import { sealRequest, type ResponseOpener } from './ehbp.ts';
import type { SealDoc } from './shieldSealDoc.ts';

/** Seals one Shielded request to a checked forwarder. `open` turns the sealed answer back into SSE text. */
/** `rid` (PHALA-shield): 32 random bytes hex, one per request; the forwarder's signed record names it. */
export function sealShielded(doc: SealDoc, payload: { model: string; messages: { role: string; content: string }[] | unknown[]; max_tokens?: number; rid: string; tools?: unknown[]; tool_choice?: string }) {
  const s = sealRequest(KEM_XWING, hexToBytes(doc.ehbpKey), enc.encode(JSON.stringify(payload)));
  return {
    headers: { 'ehbp-encapsulated-key': s.encHex, 'x-r0-sealed': '1', 'x-r0-model': payload.model },
    body: s.body,
    opener(nonceHex: string | null | undefined): { push(b: Uint8Array, end?: boolean): string } {
      const r: ResponseOpener = s.responseOpener(nonceHex), dec = new TextDecoder();
      return { push: (b, end) => r.push(b, end).map((x) => dec.decode(x)).join('') };
    },
  };
}
