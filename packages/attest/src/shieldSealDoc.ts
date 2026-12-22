// S1-seal: the forwarder's attestation document and its report data (no verifier code, so the forwarder stays small).
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { concat, enc, hexToBytes, bytesToHex } from './bytes.ts';

export const SEAL_KIND = 'r0-shielded-forwarder' as const;
export const SEAL_LABEL = 'r0-shielded-forwarder-v1';
export interface SealDoc { v: 1; kind: typeof SEAL_KIND; tee: 'tdx' | 'simulated'; kem: number; ehbpKey: string; provisioned: boolean;
  build: { compose: string; image?: string }; quote?: string; reportData?: string;
  /** dstack boot event log: RTMR3 records the compose hash at boot, so the configuration is measured, not just reported */
  eventLog?: { imr: number; event_type: number; digest: string; event: string; event_payload: string }[] }

export function sealReportData(nonceHex: string, ehbpKeyHex: string, composeHex: string): string {
  return bytesToHex(sha512(concat(enc.encode(SEAL_LABEL), hexToBytes(nonceHex), sha256(hexToBytes(ehbpKeyHex)), hexToBytes(composeHex))));
}
