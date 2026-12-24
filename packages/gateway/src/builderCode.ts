// B-code: Base Builder Code attribution (ERC-8021, Schema 0) for the transactions r0's own operator key sends.
// The suffix goes after the ABI-encoded call: codes (ASCII, comma-separated) | codes length (1 byte) | schema id 0x00 |
// the 16-byte marker 0x8021...8021. Contracts read only the bytes their ABI asks for, so anchor(bytes32,uint32) and
// recordOffchain(...) decode exactly as before; the anchor checks (SDK, verifier, Proof Explorer) read events and
// storage, never the calldata. The code is public (bc_92a85pxr). R0_BUILDER_CODE=off turns it off, another value
// replaces it. On a user's own transaction only when the user ticks it on the mainnet trade card (off by default,
// SEC-swapsrc S6); never on the MAIN2 payment path (waits for an owner decision).
import type { Hex } from 'viem';

export const R0_BUILDER_CODE = 'bc_92a85pxr';
export const ERC8021_MARKER = '80218021802180218021802180218021';

/** The ERC-8021 Schema 0 data suffix for these codes (hex with 0x). */
export function dataSuffix(codes: string[]): Hex {
  if (!codes.length) throw new Error('at least one builder code');
  const text = codes.join(',');
  if (!/^[\x21-\x7e]+$/.test(text) || codes.some((c) => !c || c.includes(','))) throw new Error('builder codes must be printable ASCII without commas');
  // Plain ASCII to hex, no Buffer: the app uses this in the browser too (W-trade).
  if (text.length > 255) throw new Error('builder codes too long');
  const hex = [...text].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return `0x${hex}${text.length.toString(16).padStart(2, '0')}00${ERC8021_MARKER}` as Hex;
}

/** Reads the Schema 0 codes at the end of calldata, or undefined when there is no suffix. */
export function readSuffix(data: Hex): string[] | undefined {
  const h = data.toLowerCase().replace(/^0x/, '');
  if (!h.endsWith(ERC8021_MARKER) || h.length < 36) return undefined;
  const rest = h.slice(0, -32);
  if (rest.slice(-2) !== '00') return undefined;
  const len = parseInt(rest.slice(-4, -2), 16);
  const codes = rest.slice(-4 - len * 2, -4);
  if (codes.length !== len * 2) return undefined;
  return (codes.match(/../g) ?? []).map((b) => String.fromCharCode(parseInt(b, 16))).join('').split(',');
}

/** The suffix for r0's own operator transactions, or '' when turned off. */
export function operatorSuffix(env: NodeJS.ProcessEnv = process.env): Hex | '' {
  const v = env.R0_BUILDER_CODE?.trim();
  if (v === 'off' || v === '0') return '';
  return dataSuffix([v || R0_BUILDER_CODE]);
}

/** Calldata with the suffix appended (unchanged when the suffix is empty). */
export function withSuffix(data: Hex, suffix: Hex | ''): Hex {
  return suffix ? (data + suffix.slice(2)) as Hex : data;
}

/** MAIN2 (prepared, off): the suffix for a purchase the buyer's own wallet sends. It stays '' until the owner decides
 *  (a code in a user's own transaction marks that wallet as an r0 user in public) and R0_MAIN2_BUILDER_CODE=on is set.
 *  An x402 "exact" purchase is a signed EIP-3009 authorization that the facilitator sends, so there the buyer signs no
 *  calldata at all; the suffix could only go on calls a wallet sends itself (wallet_sendCalls, capability dataSuffix). */
export function main2Suffix(env: NodeJS.ProcessEnv = process.env): Hex | '' {
  return env.R0_MAIN2_BUILDER_CODE === 'on' ? dataSuffix([R0_BUILDER_CODE]) : '';
}
