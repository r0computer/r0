// Ethereum personal-message signatures (EIP-191, "\x19Ethereum Signed Message:\n" + length + message), checked with the
// curve and hash code the device already has. NIGHT-1ah: the key log check loaded all of viem (about 500 KB in 25
// files) for this one function, and on a slow phone link it queued ahead of the free credits and the model check.
// Same answers as viem's verifyMessage for plain-key (EOA) signers; tests/ethSig.test.ts compares the two.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from './bytes.ts';

export type EthMessage = string | { raw: string | Uint8Array };

function rawBytes(m: EthMessage): Uint8Array {
  if (typeof m === 'string') return new TextEncoder().encode(m);
  if (m.raw instanceof Uint8Array) return m.raw;
  if (!/^0x([0-9a-fA-F]{2})*$/.test(m.raw)) throw new Error('raw message is not hex');
  return hexToBytes(m.raw.slice(2));
}

export function hashEthMessage(m: EthMessage): Uint8Array {
  const body = rawBytes(m);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`);
  const all = new Uint8Array(prefix.length + body.length);
  all.set(prefix); all.set(body, prefix.length);
  return keccak_256(all);
}

/** The address that signed `m`, or undefined for a signature that does not decode. 65-byte r || s || v only. */
export function recoverEthSigner(m: EthMessage, signature: string): string | undefined {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return undefined;
  const sig = hexToBytes(signature.slice(2));
  const v = sig[64];
  const bit = v === 0 || v === 27 ? 0 : v === 1 || v === 28 ? 1 : -1;
  if (bit < 0) return undefined;
  try {
    const pub = secp256k1.Signature.fromBytes(sig.subarray(0, 64), 'compact').addRecoveryBit(bit).recoverPublicKey(hashEthMessage(m)).toBytes(false);
    return '0x' + bytesToHex(keccak_256(pub.subarray(1)).subarray(12));
  } catch { return undefined; }
}

/** True when `signature` over `m` was made by `address` (letter case ignored, as viem does). */
export function verifyEthMessage(address: string, m: EthMessage, signature: string): boolean {
  const got = recoverEthSigner(m, signature);
  return !!got && /^0x[0-9a-fA-F]{40}$/.test(address) && got.toLowerCase() === address.toLowerCase();
}
