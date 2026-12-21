// Post-quantum receipt signatures: ML-DSA-65 (FIPS 204) next to r0's classic secp256k1 signature.
// A receipt is accepted as signed by r0 if either holds today; the ML-DSA signature keeps receipts verifiable
// if secp256k1 is ever broken. The signed message is the receipt hash, with a fixed context string.
import { ml_dsa65 } from '@r0computer/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';

export const PQ_ALG = 'ML-DSA-65';
const CONTEXT = enc.encode('r0-receipt-v1');

export interface PqSig { alg: typeof PQ_ALG; publicKey: string; signature: string }

export function pqKeypair(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } { return ml_dsa65.keygen(seed); }
/** Short public identifier of an ML-DSA public key (published in /config so receipts can be matched to r0). */
export function pqKeyId(publicKey: Uint8Array | string): string {
  return bytesToHex(sha256(typeof publicKey === 'string' ? hexToBytes(publicKey) : publicKey)).slice(0, 32);
}

export function pqSign(receiptHashHex: string, kp: { publicKey: Uint8Array; secretKey: Uint8Array }): PqSig {
  return { alg: PQ_ALG, publicKey: bytesToHex(kp.publicKey), signature: bytesToHex(ml_dsa65.sign(hexToBytes(receiptHashHex), kp.secretKey, { context: CONTEXT })) };
}

export function pqVerify(receiptHashHex: string, s: PqSig): boolean {
  try {
    if (s.alg !== PQ_ALG) return false;
    return ml_dsa65.verify(hexToBytes(s.signature), hexToBytes(receiptHashHex), hexToBytes(s.publicKey), { context: CONTEXT });
  } catch { return false; }
}
