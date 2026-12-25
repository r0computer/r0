// NIGHT-1: a receipt in a link to the proof site's checker, so a phone user checks an answer there in one tap instead
// of download, open the site, pick the file. Only the shareable form travels (no salt, no conversation), after the #,
// which browsers never send to a server. The link is hostile input on the proof site: size and characters are checked
// here, the shape by the checker's own receipt reader.
import type { Receipt } from './receipt.ts';
import { b64url, b64urlDecode, enc, dec } from './bytes.ts';

export const RECEIPT_LINK_PREFIX = '#r=';
export const PROOF_CHECK_URL = 'https://proof.r0.computer/check/';
/** Longest receipt part the checker reads; a shareable receipt with both signatures is well under 10,000. */
export const MAX_RECEIPT_LINK_CHARS = 40_000;

/** The receipt without the salt and the conversation: what "Download shareable (hashes only)" saves. */
export function shareableReceipt(r: Receipt): Receipt {
  return { ...r, salt: undefined, content: undefined } as Receipt;
}

/** Full link to the proof site's checker holding the shareable form of the receipt. */
export function receiptLink(r: Receipt, base = PROOF_CHECK_URL): string {
  return base + RECEIPT_LINK_PREFIX + b64url(enc.encode(JSON.stringify(shareableReceipt(r))));
}

/** The receipt JSON text in a page hash, undefined when the hash holds no receipt; throws a sentence for a broken one. */
export function receiptFromHash(hash: string): string | undefined {
  if (!hash.startsWith(RECEIPT_LINK_PREFIX)) return undefined;
  const data = hash.slice(RECEIPT_LINK_PREFIX.length);
  if (!data) throw new Error('This link holds no receipt: it was cut after "#r=".');
  if (data.length > MAX_RECEIPT_LINK_CHARS) throw new Error('This link is longer than any receipt link r0 makes.');
  if (!/^[A-Za-z0-9_-]+$/.test(data)) throw new Error('This link has characters an r0 receipt link never has. It was changed or cut.');
  let text: string;
  try { text = dec.decode(b64urlDecode(data)); } catch { throw new Error('This link could not be read: it was cut or changed.'); }
  return text;
}
