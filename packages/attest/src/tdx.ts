// TDX quote body parsing: v4 (TD 1.0 report body at offset 48) and v5 (body type and size first; type 2 = TD 1.0,
// type 3 = TD 1.5, which adds TEE_TCB_SVN2 and MRSERVICETD after the TD 1.0 fields).
import { bytesToHex } from './bytes.ts';

export interface TdReport {
  teeType: number;
  mrSeam: string; mrTd: string; mrConfigId: string; mrOwner: string; mrOwnerConfig: string;
  rtmr0: string; rtmr1: string; rtmr2: string; rtmr3: string;
  reportData: string;
  tdAttributes: string;
  debug: boolean;
  teeTcbSvn: string;
  /** TD 1.5 only: the TDX module's TCB after an in-place module update (all zero when there was none). */
  teeTcbSvn2?: string;
  mrServiceTd?: string;
}

/** The TDX module that ran the TD, from TEE_TCB_SVN (byte 1: module major version, giving Intel's TCB identity TDX_xx;
 *  byte 0: its security version) and MRSEAM (hash of the module build). */
export interface TdxModule { id: string; svn: number; teeTcbSvn: string; mrSeam: string; /** set when a TD 1.5 report shows an in-place update */ updated?: { id: string; svn: number; teeTcbSvn2: string } }
const ident = (b: string) => ({ id: `TDX_${b.slice(2, 4).toUpperCase()}`, svn: parseInt(b.slice(0, 2), 16) });
export function tdxModule(td: TdReport): TdxModule {
  const b = td.teeTcbSvn, b2 = td.teeTcbSvn2;
  const updated = b2 && !/^0+$/.test(b2) && b2 !== b ? { ...ident(b2), teeTcbSvn2: b2 } : undefined;
  return { ...ident(b), teeTcbSvn: b, mrSeam: td.mrSeam, ...(updated ? { updated } : {}) };
}
export const describeTdxModule = (m: TdxModule) => `TDX module ${m.id} SVN ${m.svn}${m.updated ? `, updated in place to ${m.updated.id} SVN ${m.updated.svn}` : ''}, MRSEAM ${m.mrSeam.slice(0, 12)}…`;

export function parseTdxQuote(q: Uint8Array): TdReport {
  if (q.length < 48 + 584) throw new Error('quote too short');
  const dv = new DataView(q.buffer, q.byteOffset, q.byteLength);
  const version = dv.getUint16(0, true);
  const teeType = dv.getUint32(4, true);
  if (version !== 4 && version !== 5) throw new Error(`unsupported quote version ${version}`);
  if (teeType !== 0x81) throw new Error(`not a TDX quote (tee_type 0x${teeType.toString(16)})`);
  // v5 quotes put a body type (2 bytes) and size (4 bytes) before the report body.
  const start = version === 5 ? 48 + 6 : 48;
  const bodyType = version === 5 ? dv.getUint16(48, true) : 2;
  if (version === 5 && bodyType !== 2 && bodyType !== 3) throw new Error(`unsupported quote body type ${bodyType}`);
  if (q.length < start + (bodyType === 3 ? 648 : 584)) throw new Error('quote too short');
  const b = q.subarray(start);
  const h = (s: number, e: number) => bytesToHex(b.subarray(s, e));
  const tdAttr = b.subarray(120, 128);
  return {
    teeType,
    mrSeam: h(16, 64), tdAttributes: h(120, 128), mrTd: h(136, 184), mrConfigId: h(184, 232),
    mrOwner: h(232, 280), mrOwnerConfig: h(280, 328),
    rtmr0: h(328, 376), rtmr1: h(376, 424), rtmr2: h(424, 472), rtmr3: h(472, 520),
    reportData: h(520, 584),
    debug: (tdAttr[0] & 1) === 1,
    teeTcbSvn: h(0, 16),
    ...(bodyType === 3 ? { teeTcbSvn2: h(584, 600), mrServiceTd: h(600, 648) } : {}),
  };
}
