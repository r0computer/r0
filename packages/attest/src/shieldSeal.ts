// S1-seal (PREPARED, NOT LIVE): the device side of the Shielded forwarder (packages/enclave/src/forwarder.ts).
//
// Attestation document (GET /attestation?nonce=<64 hex> on the forwarder, passed on by the gateway):
//   { v: 1, kind: 'r0-shielded-forwarder', tee: 'tdx' | 'simulated', kem: 0x647a, ehbpKey: hex, provisioned,
//     build: { compose: <sha256 hex>, image?: 'sha256:...' }, quote?: hex }
//   report_data = SHA-512("r0-shielded-forwarder-v1" || nonce || SHA-256(ehbpKey) || compose)
//
// The device checks the quote to Intel's root, debug off, the binding, and that the configuration is one r0 published;
// then it seals { model, messages, max_tokens } to ehbpKey. Even when every check passes, a Shielded model is never
// called verified: the provider still reads the text. What the check shows is only that r0's gateway cannot.
import { enc, hexToBytes } from './bytes.ts';
import { SEAL_KIND, sealReportData, type SealDoc } from './shieldSealDoc.ts';
import { parseTdxQuote } from './tdx.ts';
import { verifyDcap, type CollateralFetcher } from './dcap.ts';
import { KEM_XWING } from './hpke.ts';
import { sealRequest, type ResponseOpener } from './ehbp.ts';
import { replayRtmrs, rtmr3Events, type DstackEvent } from './dstack.ts';

export { SEAL_KIND, SEAL_LABEL, sealReportData, type SealDoc } from './shieldSealDoc.ts';
export interface SealPublished { compose: string[]; mrTd?: string[] }
export interface SealCheck { ok: boolean; simulated: boolean; problems: string[] }


/** Checks a forwarder document. A simulated one passes only with allowSimulated (demo stacks and tests). */
export async function checkSealDoc(doc: SealDoc, nonce: string, o: { published: SealPublished; fetchCollateral?: CollateralFetcher; allowSimulated?: boolean; now?: number }): Promise<SealCheck> {
  const problems: string[] = [];
  if (doc?.kind !== SEAL_KIND || doc.v !== 1 || !/^[0-9a-f]+$/.test(doc.ehbpKey ?? '') || !/^[0-9a-f]{64}$/.test(doc.build?.compose ?? '')) return { ok: false, simulated: false, problems: ['not a forwarder document'] };
  if (doc.kem !== KEM_XWING || doc.ehbpKey.length !== 1216 * 2) problems.push('not sealed to a hybrid post-quantum key');
  if (!o.published.compose.includes(doc.build.compose)) problems.push('configuration is not one r0 published');
  if (!doc.provisioned) problems.push('forwarder has no provider key yet');
  const expect = sealReportData(nonce, doc.ehbpKey, doc.build.compose);
  if (doc.tee === 'simulated') {
    if (!o.allowSimulated) problems.push('simulated forwarder');
    if (doc.reportData !== expect) problems.push('nonce, key and configuration are not bound');
    return { ok: !problems.length, simulated: true, problems };
  }
  const quote = /^[0-9a-f]+$/.test(doc.quote ?? '') ? hexToBytes(doc.quote!) : new Uint8Array();
  let td;
  try { td = parseTdxQuote(quote); } catch (e: any) { problems.push(`no TDX quote: ${e.message}`); }
  if (td) {
    if (!o.fetchCollateral) problems.push('no way to fetch Intel collateral');
    else { const d = await verifyDcap(quote, o.fetchCollateral, o.now); if (!d.ok) problems.push(`Intel signature: ${d.error}`); }
    if (td.debug) problems.push('enclave in debug mode');
    if (td.reportData !== expect) problems.push('quote does not bind this request, key and configuration');
    if (o.published.mrTd?.length && !o.published.mrTd.includes(td.mrTd)) problems.push('VM image is not one r0 published');
    // the configuration must have been measured at boot (RTMR3), not only reported by the image
    if (Array.isArray(doc.eventLog) && doc.eventLog.length) {
      try {
        const r = replayRtmrs(doc.eventLog as DstackEvent[]);
        if (![td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3].every((x, i) => x === r[i])) problems.push('boot event log does not match the quote');
        if (rtmr3Events(doc.eventLog as DstackEvent[])['compose-hash'] !== doc.build.compose) problems.push('configuration was not measured at boot');
      } catch (e: any) { problems.push(`boot event log: ${e.message}`); }
    } else problems.push('no boot event log: the configuration is not measured');
  }
  return { ok: !problems.length, simulated: false, problems };
}

/** Seals one Shielded request to a checked forwarder. `open` turns the sealed answer back into SSE text. */
export function sealShielded(doc: SealDoc, payload: { model: string; messages: { role: string; content: string }[]; max_tokens?: number }) {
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
