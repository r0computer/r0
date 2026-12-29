// "What the relay saw" for one answer (item 60): the metadata a relay still learns, in plain words.
import type { RelayView } from '../../../attest/src/client.ts';

const n = (x: number) => x.toLocaleString('en-US');

/** Pure (tested). Undefined for data that is missing or malformed (for example stored by an older version).
 *  `operator` names who runs the relay (U-relaydir). Today that is always r0, which also runs the gateway, and the text
 *  says so: the IP/content split then rests on r0 keeping the two apart. */
export function relaySeen(r: RelayView | undefined, operator = 'r0'): string | undefined {
  if (!r || !Number.isFinite(r.requestBytes) || !Array.isArray(r.pieces) || !r.pieces.length || !Number.isFinite(r.ms)) return undefined;
  const ok = r.pieces.every((p) => Number.isInteger(p?.size) && Number.isInteger(p?.count) && p.size > 0 && p.count > 0);
  if (!ok) return undefined;
  const parts = r.pieces.map((p) => `${n(p.count)} of ${n(p.size)} bytes`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  const secs = r.ms < 1000 ? 'in under a second' : `over ${(r.ms / 1000).toFixed(1)} seconds`;
  const pace = r.paced === true && r.paceMode === 'standard' ? ' The answer came with padding while the model was quiet (Standard), so the relay could not see single words, pauses or when the model was thinking; it could see when the model wrote fast and when the answer ended.'
    : r.paced === true ? ' The answer came at a steady pace, with padding while the model was quiet, so the relay could not see when words were written.'
    : r.paceCut === true ? ' The answer started at a steady pace, but it was so long that the padding budget ran out before the end, so for the rest the relay could see roughly when words were written.' : '';
  const cls = r.lengthClass === true ? ' The answer\'s total size was rounded up to a size class (at most 1.5 times its length).' : '';
  const fs = r.pfs === true ? ' The answer was encrypted to a key made on this device for this message and erased once the answer was open, so a later theft of r0\'s relay key cannot open a recording of it.' : '';
  const who = operator === 'r0' ? 'r0 runs this relay and also the gateway, so keeping your IP address apart from your messages relies on r0. An independent relay: soon'
    : `this relay is run by ${operator}, not r0`;
  // PHALA-relay: the enclave relay never reads the address (Phala's network carries the connection and sees it)
  const head = r.via === 'enclave' ? "What the relay saw (it runs in an enclave at Phala Cloud and r0 deploys it; Phala's network sees your IP address, and our relay can't log it with your chats)"
    : `What the relay saw (it also sees your IP address; ${who})`;
  return `${head}: your request as ${n(r.requestBytes)} bytes, padded to a size class, and the answer as encrypted pieces (${list}; ${n(r.responseBytes)} bytes in all) ${secs}. It could read neither.${cls}${pace}${fs}`;
}
