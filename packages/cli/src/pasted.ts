// NIGHT-53d: values as developers paste them: a key read from a file without .trim(), copied from a .env line with
// its quotes, or with a Windows line end. Never repeats the value (it may be a key).

/** The key without surrounding white space or one pair of quotes; still to be checked. */
export const pastedKey = (s: string): string => s.trim().replace(/^(['"`])([\s\S]*)\1$/, '$2').trim();

export const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

/** Why a pasted key is not 64 hex characters, in words that never show it. */
export function keyProblem(s: string): string {
  const k = pastedKey(s);
  if (!k) return 'it is empty';
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(k)) return 'it holds a NAME=value line (as in a .env file): give only the value';
  if (k.split(/\s+/).length >= 12 && /^[a-z\s]+$/.test(k)) return 'it looks like a recovery phrase; give the private key of one account instead';
  if (/\s/.test(k)) return `it holds ${k.split(/\r?\n/).length > 1 ? 'more than one line' : 'a space inside'}`;
  const body = k.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]+$/.test(body)) return `it has ${body.length} hex characters, not 64`;
  return 'it has characters that are not hex (0-9, a-f)';
}

/** A 32-byte hash as people paste it: spaces around, 0X, capitals. Lower case with 0x, or undefined. */
export function pastedHash(s: string): `0x${string}` | undefined {
  const t = pastedKey(s);
  return /^0x[0-9a-f]{64}$/i.test(t) ? (('0x' + t.slice(2).toLowerCase()) as `0x${string}`) : undefined;
}
