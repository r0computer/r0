// MAIL LOCKED, moved here from the mail repository so the SDK and the mail kit share one copy.
// The hardware check of the mail machine, on the agent's or reader's own device (MAIL LOCKED): Intel signed the TDX quote,
// the machine is not in debug mode, the quote carries this question and all of the machine's keys (expected), the boot log
// replays to the measured registers, the measured code hash is the one the machine names, the machine runs as r0 mail's app
// contract on Base, and that contract allows this code hash. Built from the same checks as r0's enclave relay.
import { parseTdxQuote } from './tdx.ts';
import { verifyDcap, relayedFetcher, type CollateralFetcher } from './dcap.ts';
import { replayRtmrs, rtmr3Events, type DstackEvent } from './dstack.ts';
import { keccak_256 } from '@noble/hashes/sha3.js'; import { enc, bytesToHex as hex, hexToBytes as unhex } from './bytes.ts';

/** r0 mail's dstack app contract on Base: set once when the locked machine is made, never taken from a document */
export const MAIL_APP = { contract: '0x738b7c176e08AC927780fDC6533ce651265Bb940', chainId: 8453, rpc: 'https://mainnet.base.org' };
const SEL_ALLOWED = hex(keccak_256(enc.encode('allowedComposeHashes(bytes32)'))).slice(0, 8);
export interface TeeOpts { app?: { contract: string; rpc: string }; fetchCollateral?: CollateralFetcher; dcap?: (q: Uint8Array) => Promise<{ ok: boolean; status?: string; error?: string }>; eth?: (to: string, data: string) => Promise<string>; now?: number }
export interface TeeCheck { ok: boolean; why?: string; steps: { what: string; ok: boolean; detail?: string }[] }

export async function verifyMailMachine(doc: any, nonce: string, expected: string, o: TeeOpts = {}): Promise<TeeCheck> {
  const steps: TeeCheck['steps'] = [], step = (what: string, ok: boolean, detail?: string) => { steps.push({ what, ok, detail }); return ok; };
  const end = (): TeeCheck => { const bad = steps.find((s) => !s.ok); return { ok: !bad, ...(bad ? { why: bad.what + (bad.detail ? ` (${bad.detail})` : '') + ': no' } : {}), steps }; };
  const app = o.app ?? MAIL_APP; if (!step('r0 mail\'s app contract is known here', /^0x[0-9a-f]{40}$/i.test(app.contract))) return end();
  if (!step('the machine sent a hardware quote', doc?.tee === 'tdx' && typeof doc.quote === 'string' && /^[0-9a-f]+$/.test(doc.quote))) return end();
  const q = unhex(doc.quote); let td: any; try { td = parseTdxQuote(q); } catch (e: any) { step('the quote can be read', false, String(e?.message ?? e).slice(0, 60)); return end(); }
  const fetchCollateral = o.fetchCollateral ?? relayedFetcher(async (quote) => { const r = await fetch('https://app.r0.computer/api/attest/collateral', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quote }) }); return { status: r.status, data: await r.json() }; });
  const d = o.dcap ? await o.dcap(q) : await verifyDcap(q, fetchCollateral, (o.now ?? Date.now()) / 1000);
  if (!step('Intel signed the quote (TDX)', d.ok, d.ok ? d.status : d.error)) return end();
  if (!step('the machine is not in debug mode', !td.debug)) return end();
  if (!step('the quote was made for this question and names all of the machine\'s keys', td.reportData === expected)) return end();
  const log: DstackEvent[] = Array.isArray(doc.eventLog) ? doc.eventLog : []; let r: string[] = [];
  try { r = replayRtmrs(log); } catch { /* stays empty */ }
  if (!step('the boot log replays to the measured registers', !!log.length && [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3].every((x: string, i: number) => x === r[i]))) return end();
  const ev = rtmr3Events(log), compose = String(doc.build?.compose ?? '');
  if (!step('the code hash was measured at boot', ev['compose-hash'] === compose, compose.slice(0, 12))) return end();
  if (!step('the machine runs as r0 mail\'s app on Base', (ev['app-id'] ?? '').toLowerCase().replace(/^0x/, '') === app.contract.toLowerCase().replace(/^0x/, ''))) return end();
  const eth = o.eth ?? (async (to: string, data: string) => { const res = await fetch(app.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) }); const j: any = await res.json(); if (j.error) throw new Error(j.error.message); return j.result; });
  let allowed = false; try { allowed = BigInt(await eth(app.contract, '0x' + SEL_ALLOWED + compose)) === 1n; } catch (e: any) { step('Base can be read', false, String(e?.message ?? e).slice(0, 60)); return end(); }
  step('r0 mail\'s app contract on Base allows this code hash', allowed);
  return end();
}
