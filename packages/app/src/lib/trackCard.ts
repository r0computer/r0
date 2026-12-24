// TRACK-zk (experimental): a track card says "the holder of this new wallet also controls one address in this public
// list", proved on the maker's device with a zero-knowledge proof. The old address, its public key and its signature
// never leave the device; the card holds only the list root, the new wallet, a repeat tag, the proof and the new
// wallet's signature. Pure code here (no proof engine), so it can be tested without WebAssembly.
import { hashMessage, hexToBytes, recoverMessageAddress, type Hex } from 'viem';

export const CARD_V = 1;
export const MAX_CARD_BYTES = 40_000;
export const PROOF_BYTES = 14_656; // UltraHonk with zero knowledge, this circuit (458 field elements)
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n; // secp256k1 order
/** BN254 scalar field: the proof's public inputs live here. A 32-byte value at or above it is another spelling of a
 *  smaller value, so the card refuses it (the proof engine refuses it as well; this does not rely on that). */
export const FIELD = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
const inField = (s: string) => BigInt(s) < FIELD;

export interface ListInfo { id: string; text: string; size: number; root: string; source?: unknown }
export interface TrackCard { v: 1; kind: 'r0-track'; list: { id: string; root: string }; wallet: string; tag: string; proof: string; sig: string }

const hex32 = (s: string) => /^0x[0-9a-f]{64}$/.test(s);
const addr = (s: string) => /^0x[0-9a-f]{40}$/.test(s);

/** The message the OLD wallet signs, once per list. Fixed text, so a wallet that signs deterministically gives the same
 *  signature, and so the same repeat tag, every time. It names no new wallet: the proof binds the new wallet. */
export function oldWalletText(root: string): string {
  return `r0 track record proof v1\nList: ${root}\n\nSign this only on app.r0.computer. The signature stays on your device: it is used to make a proof and is not sent anywhere.`;
}

/** The message the NEW wallet signs: it accepts this card (list, tag and proof). */
export function newWalletText(c: Pick<TrackCard, 'list' | 'tag'>, proofSha256: string): string {
  return `r0 track card v1\nList: ${c.list.root}\nRepeat tag: ${c.tag}\nProof: ${proofSha256}\n\nI hold this wallet and I publish this card.`;
}

/** A signature in its low-s form (the same signature, the other valid s is n - s). The circuit only takes low-s, so
 *  one wallet and one list give one tag. */
export function lowS(sig: Hex): Hex {
  const b = hexToBytes(sig);
  if (b.length !== 65) throw new Error('A wallet signature is 65 bytes (0x and 130 hex characters).');
  const s = BigInt('0x' + Array.from(b.slice(32, 64), (x) => x.toString(16).padStart(2, '0')).join(''));
  if (s === 0n || s >= N) throw new Error('This is not a valid signature.');
  if (s <= N / 2n) return sig;
  const s2 = (N - s).toString(16).padStart(64, '0');
  const v = b[64] === 27 || b[64] === 0 ? b[64] + 1 : b[64] - 1;
  return (sig.slice(0, 66) + s2 + v.toString(16).padStart(2, '0')) as Hex;
}

/** The proof's public inputs, built by the checker from the card (never taken from the card as they are):
 *  root, the 32 bytes of the old-wallet message hash, the new wallet, the repeat tag. */
export function publicInputs(c: Pick<TrackCard, 'list' | 'wallet' | 'tag'>): string[] {
  const h = hexToBytes(hashMessage(oldWalletText(c.list.root)));
  const f = (x: bigint) => '0x' + x.toString(16).padStart(64, '0');
  return [c.list.root, ...Array.from(h, (b) => f(BigInt(b))), f(BigInt(c.wallet)), c.tag];
}

const b64u = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (s: string) => { if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url'); const t = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(t, (c) => c.charCodeAt(0)); };
export const proofToB64 = b64u;
export const proofFromB64 = unb64u;

export async function sha256Hex(b: Uint8Array): Promise<string> {
  return '0x' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource)), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Strict reading of a card (hostile input): exact fields, exact shapes, size limits. */
export function parseTrackCard(text: string): TrackCard {
  if (text.length > MAX_CARD_BYTES) throw new Error('This is larger than any r0 track card.');
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('This is not an r0 track card (not JSON).'); }
  const keys = j && typeof j === 'object' && !Array.isArray(j) ? Object.keys(j).sort().join(',') : '';
  if (keys !== 'kind,list,proof,sig,tag,v,wallet' || j.v !== CARD_V || j.kind !== 'r0-track') throw new Error('This is not an r0 track card of a version this app reads.');
  const l = j.list;
  if (!l || typeof l !== 'object' || Object.keys(l).sort().join(',') !== 'id,root' || typeof l.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(l.id) || typeof l.root !== 'string' || !hex32(l.root) || !inField(l.root)) throw new Error('The card names its list in a form this app does not read.');
  if (typeof j.wallet !== 'string' || !addr(j.wallet)) throw new Error('The card\'s wallet is not an address (0x and 40 lower-case hex characters).');
  if (typeof j.tag !== 'string' || !hex32(j.tag)) throw new Error('The card\'s repeat tag is not 32 bytes of hex.');
  if (!inField(j.tag)) throw new Error('The card\'s repeat tag is not a value a proof can hold (another spelling of a smaller tag).');
  if (typeof j.proof !== 'string' || j.proof.length > 30_000) throw new Error('The card\'s proof is missing or too long.');
  const p = unb64u(j.proof);
  if (p.length !== PROOF_BYTES) throw new Error(`The card's proof has ${p.length} bytes; this proof kind has ${PROOF_BYTES}.`);
  if (b64u(p) !== j.proof) throw new Error('The card\'s proof is not written in its one exact form.');
  if (typeof j.sig !== 'string' || !/^0x[0-9a-f]{130}$/.test(j.sig)) throw new Error('The new wallet\'s signature is missing or not 65 bytes.');
  return { v: 1, kind: 'r0-track', list: { id: l.id, root: l.root }, wallet: j.wallet, tag: j.tag, proof: j.proof, sig: j.sig };
}

export const encodeTrackCard = (c: TrackCard) => '#/tc/' + b64u(new TextEncoder().encode(JSON.stringify(c)));
export function decodeTrackCard(hash: string): TrackCard {
  const m = /^#\/tc\/([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m) throw new Error('This link holds no track card.');
  if (m[1].length > MAX_CARD_BYTES * 1.4) throw new Error('This link is longer than any r0 track card.');
  return parseTrackCard(new TextDecoder('utf-8', { fatal: true }).decode(unb64u(m[1])));
}

/** The new wallet signed this card (an ordinary wallet; smart wallets are not read in this preview). */
export async function newWalletSigned(c: TrackCard): Promise<boolean> {
  const digest = await sha256Hex(unb64u(c.proof));
  try { return (await recoverMessageAddress({ message: newWalletText(c, digest), signature: c.sig as Hex })).toLowerCase() === c.wallet; } catch { return false; }
}

/** Plain list file as published under /track/lists/ (same bytes for everyone who opens the page). */
export function parseList(text: string, want: ListInfo): string[] {
  const j = JSON.parse(text);
  if (j?.v !== 1 || j.id !== want.id || j.root !== want.root || !Array.isArray(j.addresses) || j.addresses.length !== want.size) throw new Error('The list file does not match the list index.');
  const a: string[] = j.addresses;
  for (let i = 0; i < a.length; i++) if (typeof a[i] !== 'string' || !addr(a[i]) || (i && a[i - 1] >= a[i])) throw new Error('The list file is not a sorted list of addresses.');
  return a;
}
