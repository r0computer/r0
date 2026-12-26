// NIGHT-2o: addresses as people paste them. Copied from a wallet app, a chat or a mail they often carry invisible
// characters (zero-width space, word joiner, direction marks) or a line break where the text wrapped; a QR scanner
// gives an `ethereum:0x…` link (EIP-681); a block explorer gives its page address. Each was refused as "not an
// address" although it held one. This returns the plain address inside, or the text unchanged (trimmed, invisible
// characters dropped) for the caller's own check. A payment-request link (`ethereum:0xTOKEN@8453/transfer?address=…`)
// is refused: its first address is the token, not the recipient, and taking it would be the wrong address.

const INVISIBLE = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
export const REQUEST_LINK = 'This is a payment-request link (ethereum:…/transfer…), not one address: its first address is the token, not the recipient. Paste only the address you want.';

/** `tokenLinks`: also take an explorer's /token/ page (for the token check), not only /address/. */
export function pastedAddress(text: string, tokenLinks = false): string {
  const t = String(text ?? '').replace(INVISIBLE, '').trim();
  const page = new RegExp(`^https?://[^\\s/]+/(?:${tokenLinks ? 'address|token' : 'address'})/(0x[0-9a-fA-F]{40})(?:[/?#]\\S*)?$`, 'i').exec(t);
  if (page) return page[1];
  const uri = /^ethereum:(?:pay-)?(0x[0-9a-fA-F]{40})(?:@\d+)?(\/[^?\s]*)?(?:\?\S*)?$/i.exec(t);
  if (uri) { if (uri[1] && uri[2]) throw new Error(REQUEST_LINK); return uri[1]; }
  if (/^0x[0-9a-fA-F\s]+$/.test(t)) { const j = t.replace(/\s+/g, ''); if (ADDR.test(j)) return j; } // wrapped across lines
  return t;
}
