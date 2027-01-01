// Prompt guard: before a message leaves the device, look for things people paste by accident: private keys,
// seed phrases, API tokens, passwords, card numbers, email addresses, phone numbers, bank account numbers (IBAN), US Social
// Security numbers, crypto wallet addresses and public IP addresses. Checksums are verified where a format has one,
// so random numbers rarely trigger it. Runs only in the browser, on the text in the box.
// Nothing is sent, logged or stored. It warns; the user decides (redact, edit, or send anyway).
import { wordlist as english } from '@scure/bip39/wordlists/english'; // only the list: 'viem/accounts' brings 300 KB of wallet code to the first screen
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';

export type GuardKind = 'seed' | 'privateKey' | 'apiKey' | 'password' | 'card' | 'email' | 'phone' | 'iban' | 'ssn' | 'nid' | 'wallet' | 'ip';
export interface Finding { kind: GuardKind; start: number; end: number; /** safe to show: never the full secret */ hint: string }

export const GUARD_OFF_KEY = 'r0-guard-off';
export const KIND_LABEL: Record<GuardKind, string> = {
  seed: 'a wallet recovery phrase',
  privateKey: 'a private key',
  apiKey: 'an API key or access token',
  password: 'a password or secret',
  card: 'a card number',
  email: 'an email address',
  phone: 'a phone number',
  iban: 'a bank account number (IBAN)',
  ssn: 'a US Social Security number',
  nid: 'a national ID number',
  wallet: 'a crypto wallet address',
  ip: 'a public IP address',
};
const PLURAL: Record<GuardKind, string> = {
  seed: 'wallet recovery phrases', privateKey: 'private keys', apiKey: 'API keys or access tokens', password: 'passwords or secrets', card: 'card numbers', email: 'email addresses',
  phone: 'phone numbers', iban: 'bank account numbers (IBAN)', ssn: 'US Social Security numbers', nid: 'national ID numbers', wallet: 'crypto wallet addresses', ip: 'public IP addresses',
};
const REPLACEMENT: Record<GuardKind, string> = {
  seed: '[recovery phrase removed]', privateKey: '[private key removed]', apiKey: '[API key removed]', password: '[password removed]', card: '[card number removed]', email: '[email removed]',
  phone: '[phone number removed]', iban: '[IBAN removed]', ssn: '[SSN removed]', nid: '[ID number removed]', wallet: '[wallet address removed]', ip: '[IP address removed]',
};

const BIP39 = new Set<string>(english);
const MAX_SCAN = 2_000_000; // characters; more than one message can carry

/** Luhn checksum, for card numbers. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const KEY_PATTERNS: { kind: GuardKind; re: RegExp; hint: (m: string) => string }[] = [
  // PEM, OpenSSH and PGP; a block whose end was not copied counts too
  { kind: 'privateKey', re: /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]{0,20000}?-----END (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\s]*)/g, hint: (m) => (m.includes('PGP') ? 'PGP private key' : 'PEM private key') },
  // wallets: extended private keys (BIP 32), NEAR secret keys, Solana key files (64 byte values)
  { kind: 'privateKey', re: /\b[xyztuv]prv[1-9A-HJ-NP-Za-km-z]{107,108}\b/g, hint: (m) => `${m.slice(0, 4)}…` },
  { kind: 'privateKey', re: /\bed25519:[1-9A-HJ-NP-Za-km-z]{80,90}\b/g, hint: () => 'ed25519:…' },
  { kind: 'privateKey', re: /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g, hint: () => '64 byte values' },
  { kind: 'privateKey', re: /\b(?:0x)?[0-9a-fA-F]{64}\b/g, hint: (m) => `64-character hex ${m.slice(0, 6)}…` },
  { kind: 'apiKey', re: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g, hint: (m) => `${m.slice(0, 6)}…` },
  { kind: 'apiKey', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, hint: (m) => `${m.slice(0, 4)}…` },
  { kind: 'apiKey', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, hint: (m) => `${m.slice(0, 4)}…` },
  { kind: 'apiKey', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, hint: () => 'AIza…' },
  { kind: 'apiKey', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, hint: (m) => `${m.slice(0, 5)}…` },
  { kind: 'apiKey', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g, hint: () => 'glpat-…' },
  { kind: 'apiKey', re: /\b(?:rk|sk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g, hint: (m) => `${m.slice(0, 8)}…` },
  { kind: 'apiKey', re: /\beyJ[A-Za-z0-9_-]{10,4000}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, hint: () => 'JSON web token' },
  { kind: 'apiKey', re: /\b(?:hf|npm|gsk|whsec|cpk|tk|shpat|shpss|dop_v1|r8)_[A-Za-z0-9][A-Za-z0-9_.]{23,}(?<!\.)/g, hint: (m) => `${m.slice(0, m.indexOf('_') + 1)}…` },
  { kind: 'apiKey', re: /\b(?:xai|pypi)-[A-Za-z0-9_-]{30,}/g, hint: (m) => `${m.slice(0, m.indexOf('-') + 1)}…` },
  { kind: 'apiKey', re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}/g, hint: () => 'SG.…' },
  { kind: 'apiKey', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])/g, hint: () => 'Telegram bot token' },
  { kind: 'apiKey', re: /\br0sync-(?:[a-z2-7]{4}-?){13}(?![a-z2-7])/gi, hint: () => 'r0 sync code: it opens your synced chats' },
  // a login inside a link: postgres://user:password@host
  { kind: 'password', re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{0,200}:[^\s@/]{1,200}@[A-Za-z0-9.-]+/gi, hint: () => 'in a link' },
];

/** IBAN check: ISO 13616 mod-97 must equal 1. */
export function ibanValid(raw: string): boolean {
  const s = raw.replace(/ /g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** Ethereum address: all-lowercase/uppercase hex, or mixed case with a valid EIP-55 checksum. */
export function ethAddressValid(a: string): boolean {
  const h = a.slice(2);
  if (h === h.toLowerCase() || h === h.toUpperCase()) return !/^0+$/.test(h);
  const hash = keccak_256(new TextEncoder().encode(h.toLowerCase()));
  for (let i = 0; i < 40; i++) {
    const nib = (hash[i >> 1] >> (i % 2 ? 0 : 4)) & 0xf;
    if (/[a-f]/i.test(h[i]) && (nib >= 8) !== (h[i] === h[i].toUpperCase())) return false;
  }
  return true;
}

const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
/** Bitcoin bech32 / bech32m address checksum (BIP 173 / 350). */
export function bech32Valid(a: string): boolean {
  const s = a.toLowerCase(), pos = s.lastIndexOf('1');
  if (pos < 1 || s.length - pos < 7) return false;
  const hrp = s.slice(0, pos), data = [...s.slice(pos + 1)].map((c) => B32.indexOf(c));
  if (data.some((d) => d < 0)) return false;
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31), ...data]) {
    const b = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= G[i];
  }
  return chk === 1 || chk === 0x2bc830a3;
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58check(a: string): number[] | undefined {
  let n = 0n;
  for (const c of a) { const i = B58.indexOf(c); if (i < 0) return undefined; n = n * 58n + BigInt(i); }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of a) { if (c === '1') bytes.unshift(0); else break; }
  if (bytes.length < 5) return undefined;
  const body = bytes.slice(0, -4), sum = sha256(sha256(Uint8Array.from(body)));
  return bytes.slice(-4).every((b, i) => b === sum[i]) ? body : undefined;
}
/** Bitcoin legacy address (base58check, version 0x00 or 0x05). */
export function base58checkValid(a: string): boolean {
  const b = base58check(a);
  return b?.length === 21 && (b[0] === 0 || b[0] === 5);
}
/** Private key in wallet import format (version 0x80, testnet 0xef; one more byte when compressed). */
export function wifValid(a: string): boolean {
  const b = base58check(a);
  return !!b && (b[0] === 0x80 || b[0] === 0xef) && (b.length === 33 || (b.length === 34 && b[33] === 1));
}

function publicIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  return true;
}

// IBAN length per country (ISO 13616 registry): text after the number ("... 3000 BIC ...") must not be read into it.
const IBAN_LEN: Record<string, number> = Object.fromEntries(('AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 '
  + 'IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30')
  .split(' ').map((x) => [x.slice(0, 2), Number(x.slice(2))]));
function ibans(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g)) {
    const len = IBAN_LEN[m[0].slice(0, 2).toUpperCase()];
    if (!len) continue;
    let i = m.index, n = 0;
    while (n < len && i < text.length) {
      if (/[A-Za-z0-9]/.test(text[i])) n++;
      else if (!/[ -]/.test(text[i]) || !/[A-Za-z0-9]/.test(text[i + 1] ?? '')) break;
      i++;
    }
    const s = text.slice(m.index, i).replace(/[ -]/g, '');
    if (n < len || /[A-Za-z0-9]/.test(text[i] ?? '') || !ibanValid(s)) continue;
    out.push({ kind: 'iban', start: m.index, end: i, hint: `${s.slice(0, 2).toUpperCase()}… ending ${s.slice(-4)}` });
  }
  return out;
}

// "DB_PASSWORD=...", "my password is ...", "aws_secret_access_key: ...": the value is reported, when it has letters and
// digits and does not look like code (a variable, a call, a placeholder).
const NAMED = /(?:passwords?|passwd|passphrase|pwd|secret|(?:secret|access|api|private|encryption)[_ -]?key|(?:auth|access|refresh|bot|api)[_ -]?token)["']?(?:\s*[:=]\s*|\s+is\s*:?\s*)["'`]?([^\s"'`,;(){}<>$[\]]{8,200})/gi;
function named(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(NAMED)) {
    const v = m[1].replace(/[.!?:]+$/, '');
    if (v.length < 8 || !/\d/.test(v) || !/[A-Za-z]/.test(v) || /^(?:process|os|env|import|config|settings|self|this|https?:)\b/i.test(v) || /^(?:u?int|float|big|bytes|string|buffer)\d*(?:array)?$/i.test(v)) continue;
    if (/[(<{[]/.test(text[m.index + m[0].length] ?? '')) continue;
    const start = m.index + m[0].length - m[1].length;
    out.push({ kind: 'password', start, end: start + v.length, hint: `${v.length} characters` });
  }
  return out;
}
const WIF = /\b(?:[5KL9c][1-9A-HJ-NP-Za-km-z]{50,51})\b/g;
const SSN = /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g;
// Phones: international (+ and 8-15 digits) or North American formats. Dates and plain numbers are not matched.
const PHONE_INTL = /(?<![\w+])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}(?![\w])/g;
const PHONE_NA = /(?<![\w(])(?:\([2-9]\d{2}\) ?|[2-9]\d{2}[-.])[2-9]\d{2}[-.]\d{4}(?![\w-])/g;
// S1-open: a national number with a trunk 0 and groups, as written in Turkey and much of Europe: 0532 000 00 00, 030-1234 5678
const PHONE_NAT = /(?<![\w+.,-])(?:\(0\d{2,4}\)|0\d{2,4})(?:[ .-]?\d{2,4}){2,4}(?![\w.,-]?\d)/g;
const ETH = /\b0x[0-9a-fA-F]{40}\b/g;
const BTC = /\b(?:bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})\b/g;
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.]*\d)/g;

const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b/g;
const CARD = /(?<!\d|\d\.)(?:\d[ -]?){12,18}\d(?!\.?\d)/g;
const WORD = /[A-Za-z]+/g;

function seeds(text: string): Finding[] {
  // A run of 12+ words from the English BIP39 list with no other word between them: numbered, in a table, as JSON or
  // as a list all count. Offsets are those of the text itself (lowercasing it first would move them after an "İ").
  const out: Finding[] = [];
  let run: { start: number; end: number; n: number; loose: boolean; words: Set<string> } | undefined;
  let lastEnd = 0;
  const spans: [number, number][] = []; // FREE-day: each list word's offsets in the current run
  const close = () => { // with other signs between the words, code that repeats a few words ("check", "false") is not a phrase
    if (run && run.n >= 12 && (!run.loose || run.words.size >= 8)) out.push(phraseIn(text, spans, run)); run = undefined; spans.length = 0; };
  for (const m of text.matchAll(WORD)) {
    const gap = text.slice(lastEnd, m.index);
    const joined = run && gap.length < 24 && !/\p{L}/u.test(gap) && (!gap.includes(':') || /[\d"']/.test(gap)); // "phrase: abandon" starts a new run
    const isWord = BIP39.has(m[0].toLowerCase()) && !/[\p{L}\p{N}]/u.test((text[m.index - 1] ?? '') + (text[m.index + m[0].length] ?? ''));
    if (isWord && joined) { run!.end = m.index + m[0].length; run!.n++; run!.words.add(m[0].toLowerCase()); spans.push([m.index, m.index + m[0].length]); if (!/^[\s\d.,)-]*$/.test(gap)) run!.loose = true; }
    else { close(); if (isWord) { run = { start: m.index, end: m.index + m[0].length, n: 1, loose: false, words: new Set([m[0].toLowerCase()]) }; spans.push([m.index, m.index + m[0].length]); } }
    lastEnd = m.index + m[0].length;
  }
  close();
  return out;
}

/** FREE-day (owner: "counted 13 words for a 12 word phrase"): a list word next to the phrase ("test", "please")
 *  joined the run. A real phrase is 12, 15, 18, 21 or 24 words and ends in a checksum, so the longest stretch of the run
 *  whose checksum holds is the phrase (only it is marked, or every such stretch together). Without one, the whole run is marked and the hint never
 *  names a count no phrase has ("at least 12 words"). */
const PHRASE_LENGTHS = [24, 21, 18, 15, 12];
const INDEX = new Map(english.map((w, i) => [w, i]));
export function checksumOk(words: string[]): boolean {
  if (!PHRASE_LENGTHS.includes(words.length)) return false;
  const bits = words.map((w) => INDEX.get(w.toLowerCase())).map((i) => (i === undefined ? 'x' : i.toString(2).padStart(11, '0'))).join('');
  if (bits.includes('x')) return false;
  const ent = (words.length * 32) / 3, cs = ent / 32;
  const bytes = new Uint8Array(ent / 8);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  const want = Array.from(sha256(bytes)).map((b) => b.toString(2).padStart(8, '0')).join('').slice(0, cs);
  return bits.slice(ent) === want;
}
function phraseIn(text: string, spans: [number, number][], run: { start: number; end: number; n: number }): Finding {
  const words = spans.map(([a, b]) => text.slice(a, b));
  // A 12-word checksum is 4 bits, so a stretch shifted by a word next to the phrase also holds about 1 time in 16:
  // then every stretch that holds is marked together, so the phrase is always covered whole. The longest length that
  // holds wins (a 24-word phrase holds 12-word stretches by chance); three list words in a row next to a 12-word
  // phrase can so read as 15 about 1 time in 16, still covering the phrase.
  for (const L of PHRASE_LENGTHS) {
    const at: number[] = [];
    for (let i = 0; i + L <= words.length; i++) if (checksumOk(words.slice(i, i + L))) at.push(i);
    if (at.length) return { kind: 'seed', start: spans[at[0]][0], end: spans[at[at.length - 1] + L - 1][1], hint: `${L} words` };
  }
  return { kind: 'seed', start: run.start, end: run.end, hint: PHRASE_LENGTHS.includes(run.n) ? `${run.n} words` : `at least ${PHRASE_LENGTHS.find((L) => L <= run.n)} words` };
}

/** Everything sensitive-looking in `text`, sorted, without overlaps. */
// S1-ids: national ID numbers. Each form is only taken when its check digits are right (or, with no check digit, when
// its shape is unmistakable), so order numbers and amounts pass. With a cue ("ID number", "kimlik no", "passport") any
// number-like token after it counts.
const digitsOf = (s: string) => s.replace(/\D/g, '').split('').map(Number);
/** U-shieldcues: NHS number, modulus 11 (weights 10..2, check = 11 - sum mod 11; 11 -> 0, 10 is never issued). */
export function nhsValid(s: string): boolean {
  const d = s.replace(/\D/g, '');
  if (d.length !== 10 || /^(\d)\1+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * (10 - i);
  const c = 11 - (sum % 11);
  return c !== 10 && (c === 11 ? 0 : c) === Number(d[9]);
}
export function tcknValid(s: string): boolean { // Turkey, 11 digits
  const d = digitsOf(s); if (d.length !== 11 || d[0] === 0) return false;
  const odd = d[0] + d[2] + d[4] + d[6] + d[8], even = d[1] + d[3] + d[5] + d[7];
  return (((odd * 7 - even) % 10) + 10) % 10 === d[9] && d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
}
function validDate(yy: number, mm: number, dd: number, century: number): boolean {
  const t = new Date(Date.UTC(century + yy, mm - 1, dd)); return mm >= 1 && mm <= 12 && t.getUTCDate() === dd && t.getUTCMonth() === mm - 1;
}
export function peselValid(s: string): boolean { // Poland, 11 digits with the birth date
  const d = digitsOf(s); if (d.length !== 11) return false;
  const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3], sum = w.reduce((a, x, i) => a + x * d[i], 0);
  if ((10 - (sum % 10)) % 10 !== d[10]) return false;
  const m = d[2] * 10 + d[3], c = [1900, 2000, 2100, 2200, 1800][Math.floor(m / 20)];
  return c !== undefined && validDate(d[0] * 10 + d[1], m % 20, d[4] * 10 + d[5], c);
}
export function cpfValid(s: string): boolean { // Brazil, 11 digits, two check digits
  const d = digitsOf(s); if (d.length !== 11 || /^(\d)\1+$/.test(d.join(''))) return false;
  const chk = (n: number) => { const r = (d.slice(0, n).reduce((a, x, i) => a + x * (n + 1 - i), 0) * 10) % 11; return r === 10 ? 0 : r; };
  return chk(9) === d[9] && chk(10) === d[10];
}
export function dniValid(s: string): boolean { // Spain, DNI 12345678Z or NIE X1234567L
  const t = s.toUpperCase().replace(/[\s-]/g, ''), n = t.replace(/^[XYZ]/, (c) => String('XYZ'.indexOf(c)));
  return /^\d{8}[A-Z]$/.test(n) && 'TRWAGMYFPDXBNJZSQVHLCKE'[Number(n.slice(0, 8)) % 23] === n[8];
}
export function codiceFiscaleValid(s: string): boolean { // Italy, 16 characters
  const t = s.toUpperCase(); if (!/^[A-Z]{6}[0-9LMNPQRSTUV]{2}[A-EHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/.test(t)) return false;
  const ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];
  let sum = 0;
  for (let i = 0; i < 15; i++) { const c = t[i], v = /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 65; sum += i % 2 === 0 ? ODD[v] : v; }
  return String.fromCharCode(65 + (sum % 26)) === t[15];
}
export function nirValid(s: string): boolean { // France, 13 characters and a 2-digit key; Corsica 2A/2B
  const t = s.toUpperCase().replace(/\s/g, ''); if (!/^[12]\d{4}(?:\d{2}|2[AB])\d{6}\d{2}$/.test(t)) return false;
  const body = t.slice(0, 13).replace('2A', '19').replace('2B', '18');
  return 97n - (BigInt(body) % 97n) === BigInt(t.slice(13)) && Number(t.slice(3, 5)) >= 1;
}
export function chinaIdValid(s: string): boolean { // China, 17 digits and a check character
  const t = s.toUpperCase(); if (!/^\d{17}[\dX]$/.test(t)) return false;
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2], sum = w.reduce((a, x, i) => a + x * Number(t[i]), 0);
  return '10X98765432'[sum % 11] === t[17] && validDate(Number(t.slice(8, 10)), Number(t.slice(10, 12)), Number(t.slice(12, 14)), Number(t.slice(6, 8)) * 100);
}
export function personnummerValid(s: string): boolean { // Sweden, YYMMDD-NNNC (Luhn)
  const d = digitsOf(s).slice(-10); if (d.length !== 10) return false;
  const day = d[4] * 10 + d[5]; // samordningsnummer: day + 60
  return luhn(d.join('')) && validDate(d[0] * 10 + d[1], d[2] * 10 + d[3], day > 60 ? day - 60 : day, 2000) ;
}
export function hetuValid(s: string): boolean { // Finland, DDMMYY-NNNC
  const t = s.toUpperCase(); if (!/^\d{6}[-+A-FU-Y]\d{3}[0-9A-Y]$/.test(t)) return false;
  return '0123456789ABCDEFHJKLMNPRSTUVWXY'[Number(t.slice(0, 6) + t.slice(7, 10)) % 31] === t[10] && validDate(Number(t.slice(4, 6)), Number(t.slice(2, 4)), Number(t.slice(0, 2)), 2000);
}
export function belgiumValid(s: string): boolean { // Belgium, YY.MM.DD-XXX.CC (mod 97, born before or after 2000)
  const d = digitsOf(s).join(''); if (d.length !== 11) return false;
  const k = Number(d.slice(9)), n = BigInt(d.slice(0, 9));
  return 97n - (n % 97n) === BigInt(k) || 97n - ((2000000000n + n) % 97n) === BigInt(k);
}
const VERHOEFF_D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VERHOEFF_P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export function aadhaarValid(s: string): boolean { // India, 12 digits (Verhoeff)
  const d = digitsOf(s); if (d.length !== 12 || d[0] < 2) return false;
  let c = 0; d.reverse().forEach((x, i) => { c = VERHOEFF_D[c][VERHOEFF_P[i % 8][x]]; }); return c === 0;
}
export function bsnValid(s: string): boolean { // Netherlands, 9 digits, the 11-test
  const d = digitsOf(s); if (d.length !== 9) return false;
  return d.slice(0, 8).reduce((a, x, i) => a + x * (9 - i), 0) - d[8] !== 0 && (d.slice(0, 8).reduce((a, x, i) => a + x * (9 - i), 0) - d[8]) % 11 === 0;
}
const NID_FORMS: { re: RegExp; ok: (m: string) => boolean; name: string }[] = [
  { re: /(?<![\w.,-])[1-9]\d{10}(?![\w]|[.,]\d)/g, ok: (m) => tcknValid(m) || peselValid(m), name: 'national ID' },
  { re: /(?<![\w.])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w])/g, ok: cpfValid, name: 'CPF' },
  { re: /(?<![\w-])(?:\d{8}|[XYZ]\d{7})-?[A-Z](?![\w])/g, ok: dniValid, name: 'DNI/NIE' },
  { re: /(?<![\w])[A-Z]{6}[0-9LMNPQRSTUV]{2}[A-EHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z](?![\w])/gi, ok: codiceFiscaleValid, name: 'codice fiscale' },
  { re: /(?<![\w])[12] ?\d{2} ?\d{2} ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\w])/g, ok: nirValid, name: 'NIR' },
  { re: /(?<![\w])\d{17}[\dXx](?![\w])/g, ok: chinaIdValid, name: 'resident ID' },
  { re: /(?<![\w-])(?:\d{2})?\d{6}[-+]\d{4}(?![\w-])/g, ok: personnummerValid, name: 'personnummer' },
  { re: /(?<![\w-])\d{6}[-+A-FU-Y]\d{3}[0-9A-Y](?![\w])/g, ok: hetuValid, name: 'HETU' },
  { re: /(?<![\w.])\d{2}\.\d{2}\.\d{2}-\d{3}\.\d{2}(?![\w])/g, ok: belgiumValid, name: 'national number' },
  { re: /(?<!\w|\d )[2-9]\d{3} \d{4} \d{4}(?![\w]| \d)/g, ok: aadhaarValid, name: 'Aadhaar' },
  { re: /(?<![\w-]|\d )[1-79]\d{2}[ -]\d{3}[ -]\d{3}(?![\w-]| \d)/g, ok: (m) => luhn(m.replace(/\D/g, '')), name: 'SIN' },
  // U-shieldcues: NHS number (10 digits, 3-3-4, modulus 11 check digit)
  { re: /(?<![\w-]|\d )\d{3} \d{3} \d{4}(?![\w-]| \d)/g, ok: nhsValid, name: 'NHS number' },
  // UK National Insurance number: no check digit, but a shape no other text has
  { re: /(?<![\w])(?!BG|GB|KN|NK|NT|TN|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D](?![\w])/g, ok: () => true, name: 'NI number' },
];
// a cue names the number: anything number-like after it is taken (passports, IDs without a check digit, a BSN)
const NID_CUE = /\b(?:national (?:id|identity|insurance)(?: (?:number|no\.?|card))?|id (?:number|no\.?|card(?: number)?)|identity (?:number|card)|passport(?: (?:number|no\.?))?|social security(?: number)?|tax (?:id|number)|driver'?s? licen[cs]e(?: (?:number|no\.?))?|licen[cs]e (?:number|no\.?)|nhs(?: number| no\.?)?|mrn|medical record (?:number|no\.?)|patient (?:id|number|no\.?)|member (?:id|number|no\.?)|policy (?:number|no\.?)|insurance (?:number|id|no\.?)|employee (?:id|number|no\.?)|student (?:id|number|no\.?)|(?:bank )?account (?:number|no\.?)|acct (?:number|no\.?)|sort code|routing (?:number|no\.?)|vin|tc kimlik(?: no| numara(?:m|s[i\u0131]))?|t\.c\.? kimlik(?: no)?|kimlik (?:no|numara(?:m|s[i\u0131]))|tckn|pasaport(?: no| numara(?:m|s[i\u0131]))?|vergi (?:no|numara(?:m|s[i\u0131]))|personalausweis(?:nummer)?|ausweisnummer|steuer-?id|reisepass(?:nummer)?|dni|nie|nif|codice fiscale|carte d'identit[e\u00e9]|num[e\u00e9]ro de s[e\u00e9]curit[e\u00e9] sociale|bsn|burgerservicenummer|cpf|pesel|personnummer|aadhaar|ssn|sin|nino)\b\s*(?:is|:|#|=|-|ist|est|es|e|\u00e8|\u00e9|olarak)?\s*(?:is\s*:?\s*)?/gi;
// LANG-10: the same cues in Spanish, Portuguese, French, German, Italian, Indonesian, Vietnamese, Russian, Hindi and
// Japanese (a Unicode boundary: \b above does not see Cyrillic, Devanagari or Japanese letters)
const NID_CUE_L10 = /(?<![\p{L}\p{M}])(?:n[uú]mero de (?:identidad|documento|pasaporte|seguro social|identifica[cç][aã]o|passaporte)|documento de identidad|c[eé]dula(?: de identidad)?|carteira de identidade|passaporte|cnh|num[eé]ro de passeport|passeport|carte vitale|num[eé]ro fiscal|steuernummer|sozialversicherungsnummer|ausweis|passaporto|carta d['’]identit[aà]|numero di passaporto|nomor (?:ktp|induk kependudukan|paspor|npwp)|nik|ktp|npwp|paspor|s[oố] (?:cccd|cmnd|h[oộ] chi[eế]u|c[aă]n c[uư][oớ]c)|cccd|cmnd|c[aă]n c[uư][oớ]c(?: c[oô]ng d[aâ]n)?|h[oộ] chi[eế]u|номер паспорта|паспорт(?:а)?|снилс|инн|पैन(?: कार्ड)?|पासपोर्ट|आधार|pan (?:card|number)|マイナンバー|個人番号|パスポート番号|旅券番号|免許証番号)(?:\s+(?:saya|aku|c[uủ]a t[oô]i))?(?:\s*(?:nr\.?|n[º°]|nummer|numero|número|nomor|số|номер|नंबर|संख्या))?\s*(?:es|é|est|ist|è|adalah|là|है|は|:|：|#|=|-|—)?\s*/giu;
const NID_TOKEN = /^(?:[A-Z]{1,3}[ -]?)?\d[\dA-Z-]*(?: \d[\dA-Z-]*)*/i; // groups that start with a digit: AB 123456, 12 345 678
function nids(text: string): Finding[] {
  const out: Finding[] = [];
  for (const f of NID_FORMS) for (const m of text.matchAll(f.re)) if (f.ok(m[0])) out.push({ kind: 'nid', start: m.index, end: m.index + m[0].length, hint: `${f.name} ending ${m[0].slice(-2)}` });
  for (const m of [...text.matchAll(NID_CUE), ...text.matchAll(NID_CUE_L10)]) {
    const at = m.index + m[0].length, t = NID_TOKEN.exec(text.slice(at, at + 30));
    if (!t) continue;
    const v = t[0].replace(/-+$/, '');
    if ((v.match(/\d/g) ?? []).length < 5 || v.length > 24 || /^\d{3}-\d{2}-\d{4}$/.test(v)) continue; // the dashed SSN form has its own kind
    out.push({ kind: 'nid', start: at, end: at + v.length, hint: `ending ${v.slice(-2)}` });
  }
  return out;
}
// U-shieldcues: a number plate after a cue ("my licence plate is 34 ABC 123"): letters and digits, at least 2 digits
const PLATE_CUE = /\b(?:licen[cs]e plate|number plate|plate number|registration (?:number|no\.?)|car registration|plakam?|plaka(?:m[i\u0131]z)?|kennzeichen|immatriculation)\b\s*(?:is|:|#|=|-|ist|est)?\s*/gi;
function plates(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(PLATE_CUE)) {
    const at = m.index + m[0].length, t = /^[A-Z0-9]{1,4}(?:[ -][A-Z0-9]{1,4}){0,3}(?![\w])/.exec(text.slice(at, at + 20));
    if (!t || (t[0].match(/\d/g) ?? []).length < 2 || !/[A-Z]/.test(t[0])) continue;
    out.push({ kind: 'nid', start: at, end: at + t[0].length, hint: 'number plate' });
  }
  return out;
}
// U-shieldcues: "my password is hunter2", "my PIN is 4821": short secrets the long-key rule (8+ characters with digits)
// leaves out. Only after an explicit "my/the/our ... is" or a Turkish "sifrem", and not a word that describes it.
const SHORT_SECRET = /\b(?:(?:my|the|our)\s+(?:(?:wi-?fi|email|bank|account|login|computer|phone|laptop)\s+)?(?:password|passcode|passphrase|pin(?: code)?)\s+is\s*:?\s*|(?:\u015fifrem|sifrem|parolam)\s*:?\s*(?:de\s+)?)["'`]?([^\s"'`,;]{4,64})/gi;
const NOT_SECRET = new Set('wrong expired invalid incorrect not too the same correct required weak strong saved stored reset changed locked long short case also still being now very a an in on at for missing gone lost blank empty there here what this that please different simple easy hard secure safe ok okay fine yanlis'.split(' '));
// LANG-10: "mi contraseña es ...", "minha senha é ...", "mon mot de passe est ...", "mein Passwort ist ...", "la mia
// password è ...", "password saya ...", "mật khẩu của tôi là ...", "мой пароль ...", "मेरा पासवर्ड ... है", "パスワードは...".
// The value is the ASCII run after the cue: with a digit or sign it is taken; letters alone only after "my ... is"
// and when nothing follows; a PIN only as 4 to 8 digits.
const SECRET_L10 = /(?<![\p{L}\p{M}])((?:mi|tu|minha|a minha|meu|o meu|mon|ma|mein|meine|la mia|il mio|мой|मेरा|私の)\s*)?(?:(?:wi-?fi|email|e-mail|correo|banco|banca|bank|компьютера|телефона)\s+)?(contrase[nñ]a|clave|senha|mot de passe|mdp|passwort|kennwort|(?<=(?:la mia|il mio)\s+)password|parola d['’]ordine|kata sandi|sandi|password(?=\s+(?:saya|aku))|m[aậ]t kh[aẩ]u|пароль|пин(?:-код)?|पासवर्ड|पिन|パスワード|暗証番号|(?<=(?:mi|meu|o meu|mon|mein|meine|il mio)\s+)pin|code pin|codice pin|pin(?=\s+(?:saya|aku))|m[aã] pin)(?:\s+(?:saya|aku|c[uủ]a t[oô]i|от [^\s:]+))?\s*(es|é|e|est|ist|è|adalah|là|है|は|:|：|—|-|=)?\s*(?:[:：]\s*)?["'`「]?((?:(?!["'`,;])[!-~]){4,64})/giu;
const NOT_SECRET_L10 = new Set('incorrecta incorrecto equivocada equivocado correcta correcto segura seguro debil fuerte nueva vieja errada errado incorreta incorreto forte fraca correta nova faux fausse incorrect correct nouveau nouvelle trop expire falsch richtig abgelaufen sicher schwach stark neu sbagliata sbagliato scaduta corretta nuova salah benar lemah kuat baru sai dung'.split(' '));
function shortSecretsL10(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(SECRET_L10)) {
    const v = m[4].replace(/[.!?:]+$/, ''), start = m.index + m[0].length - m[4].length, after = text.slice(start + m[4].length);
    if (v.length < 4) continue;
    const pin = /pin|пин|पिन|暗証番号/i.test(m[2]);
    const ok = pin ? /^\d{4,8}$/.test(v)
      : /\d/.test(v) || /[^A-Za-z]/.test(v) ? !/^(?:process|os|env|import|config|self|this|https?:)\b/i.test(v)
      : !!m[1] && !!m[3] && !NOT_SECRET.has(v.toLowerCase()) && !NOT_SECRET_L10.has(v.toLowerCase()) && /^(?:$|[.,;!?\n]|\s*(?:है|です))/.test(m[4].slice(v.length) + after);
    if (ok) out.push({ kind: 'password', start, end: start + v.length, hint: `${v.length} characters` });
  }
  return out;
}
function shortSecrets(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(SHORT_SECRET)) {
    const v = m[1].replace(/[.!?:]+$/, ''), start = m.index + m[0].length - m[1].length, after = text.slice(start + m[1].length);
    if (v.length < 4) continue;
    const pin = /pin/i.test(m[0]) && !/password|passcode|passphrase/i.test(m[0]);
    if (pin ? !/^\d{4,8}$/.test(v) : !(/[\d\W_]/.test(v) || !NOT_SECRET.has(v.toLowerCase()) && /^(?:$|[.,;!?\n]|\s+(?:and|but|or|ve)\b)/i.test(m[1].slice(v.length) + after))) continue;
    out.push({ kind: 'password', start, end: start + v.length, hint: `${v.length} characters` });
  }
  return out;
}
// S1-ids: a phone number without a leading 0 or country code, when a cue says it is one ("my phone is 532 000 00 00")
const PHONE_CUE = /\b(?:phone|tel|telephone|mobile|cell|gsm|whatsapp|telefon(?:um)?|cep(?: telefonu?m?)?|call me (?:at|on)|text me (?:at|on)|reach me (?:at|on)|handy(?:nummer)?|portable|m[o\u00f3]vil|celular|cellulare)\b(?: (?:number|no\.?|numaram|numaras[i\u0131]|nummer))?\s*(?:is|:|#|=|-|ist|est|es|e)?\s*/gi;
// LANG-10: phone cues in the ten languages
const PHONE_CUE_L10 = /(?<![\p{L}\p{M}])(?:(?:mi|meu|mon|mein|il mio|мой|मेरा)\s+)?(?:tel[eé]fono|telefone|t[eé]l[eé]phone|num[eé]ro de (?:t[eé]l[eé]phone|portable|telefone|celular|tel[eé]fono)|telefonnummer|nomor (?:hp|telepon|wa|whatsapp)|no\.? hp|s[oố] đi[eệ]n tho[aạ]i|sđt|телефон(?:а)?|номер телефона|мобильный|फ़ोन|फोन|मोबाइल|電話番号|携帯(?:番号)?)(?:\s*(?:number|nummer|numero|número|nomor|номер|नंबर))?\s*(?:es|é|est|ist|è|adalah|là|है|は|:|：|#|=|-|—)?\s*/giu;
function cuedPhones(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of [...text.matchAll(PHONE_CUE), ...text.matchAll(PHONE_CUE_L10)]) {
    const at = m.index + m[0].length, t = /^\(?\d[\d .()-]{6,16}\d(?![\d])/.exec(text.slice(at, at + 24));
    if (!t) continue;
    const digits = t[0].replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 12 || /^(\d)\1+$/.test(digits)) continue;
    out.push({ kind: 'phone', start: at, end: at + t[0].length, hint: `ending ${digits.slice(-2)}` });
  }
  return out;
}

// SA-lookalike: the zero of each run of ten decimal digits people type outside ASCII (Arabic-Indic, Persian, N'Ko,
// Devanagari and the other Indic scripts, Thai, Lao, Tibetan, Myanmar, Khmer, Mongolian, full-width).
const DIGIT_ZEROS = [0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0xff10];
const INVISIBLE = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
/**
 * The text the patterns see, and for each of its characters the index in the input. Copy-paste from web pages, PDFs
 * and mail brings invisible characters (zero-width space, soft hyphen, word joiner, direction marks) into numbers and
 * addresses; phones and CJK keyboards type full-width forms (＠ － ＋ ．) and other scripts' digits. Invisible ones are
 * dropped, look-alikes become plain ASCII, so "4111\u200b1111..." or "alice＠example.com" is still found, and each
 * finding points at the span of the original text (invisible characters inside it included).
 */
export function guardView(input: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i], c = ch.charCodeAt(0);
    if (INVISIBLE.test(ch)) continue;
    let out = ch;
    if (c === 0xa0 || (c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f || c === 0x3000) out = ' ';
    else if ((c >= 0x2010 && c <= 0x2013) || c === 0x2212 || c === 0xfe63) out = '-';
    else if (c >= 0x660) {
      const z = DIGIT_ZEROS.find((d) => c >= d && c <= d + 9);
      if (z !== undefined) out = String(c - z);
      else if (c >= 0xff01 && c <= 0xff5e) out = String.fromCharCode(c - 0xfee0); // full-width ASCII
      else if (c === 0xfe6b) out = '@'; else if (c === 0xfe52) out = '.'; else if (c === 0xfe62) out = '+';
    }
    text += out;
    at.push(i);
  }
  return { text, at };
}

export function scan(input: string): Finding[] {
  const view = guardView(input.slice(0, MAX_SCAN)), text = view.text;
  const back = (f: Finding): Finding => ({ ...f, start: view.at[f.start] ?? input.length, end: f.end > 0 ? (view.at[f.end - 1] ?? input.length - 1) + 1 : 0 });
  return scanView(text).map(back);
}

function scanView(text: string): Finding[] {
  const found: Finding[] = [...seeds(text)];
  for (const p of KEY_PATTERNS) for (const m of text.matchAll(p.re)) found.push({ kind: p.kind, start: m.index, end: m.index + m[0].length, hint: p.hint(m[0]) });
  for (const m of text.matchAll(WIF)) if (wifValid(m[0])) found.push({ kind: 'privateKey', start: m.index, end: m.index + m[0].length, hint: 'wallet import format' });
  found.push(...named(text), ...ibans(text), ...nids(text), ...cuedPhones(text), ...plates(text), ...shortSecrets(text), ...shortSecretsL10(text)); // before cards: on the same span an ID wins over a chance Luhn match
  for (const m of text.matchAll(EMAIL)) found.push({ kind: 'email', start: m.index, end: m.index + m[0].length, hint: m[0].replace(/^(.).*@/, '$1…@') });
  for (const m of text.matchAll(CARD)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19 || !/^[2-6]/.test(digits) || !luhn(digits) || /^(\d)\1+$/.test(digits)) continue;
    found.push({ kind: 'card', start: m.index, end: m.index + m[0].length, hint: `ending ${digits.slice(-4)}` });
  }
  for (const m of text.matchAll(SSN)) found.push({ kind: 'ssn', start: m.index, end: m.index + m[0].length, hint: `ending ${m[0].slice(-4)}` });
  for (const re of [PHONE_INTL, PHONE_NA, PHONE_NAT]) for (const m of text.matchAll(re)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < (re === PHONE_INTL ? 8 : 10) || digits.length > (re === PHONE_NAT ? 11 : 15)) continue;
    if (re === PHONE_NAT && (!/[ .()-]/.test(m[0]) && digits.length !== 11 || /^(\d)\1+$/.test(digits.slice(1)))) continue; // a bare run of digits only in the 11-digit mobile form; not 0000000000
    found.push({ kind: 'phone', start: m.index, end: m.index + m[0].length, hint: `ending ${digits.slice(-2)}` });
  }
  for (const m of text.matchAll(ETH)) if (ethAddressValid(m[0])) found.push({ kind: 'wallet', start: m.index, end: m.index + m[0].length, hint: `${m[0].slice(0, 6)}…${m[0].slice(-4)}` });
  for (const m of text.matchAll(BTC)) if (m[0].toLowerCase().startsWith('bc1') ? bech32Valid(m[0]) : base58checkValid(m[0])) found.push({ kind: 'wallet', start: m.index, end: m.index + m[0].length, hint: `${m[0].slice(0, 5)}…${m[0].slice(-4)}` });
  for (const m of text.matchAll(IPV4)) {
    const o = m.slice(1, 5).map(Number);
    if (o.some((x) => x > 255) || m.slice(1, 5).some((x) => x.length > 1 && x.startsWith('0')) || !publicIpv4(o)) continue;
    found.push({ kind: 'ip', start: m.index, end: m.index + m[0].length, hint: `${o[0]}.${o[1]}.…` });
  }
  // Earliest first; on overlap keep the longer finding (a seed phrase beats words inside it, a PEM beats hex inside it).
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: Finding[] = [];
  for (const f of found) {
    const prev = out[out.length - 1];
    if (prev && f.start < prev.end) { if (f.end - f.start > prev.end - prev.start) out[out.length - 1] = f; continue; }
    out.push(f);
  }
  return out;
}

/** Replace each finding with a short placeholder. */
export function redact(text: string, findings: Finding[]): string {
  let out = '';
  let at = 0;
  for (const f of [...findings].sort((a, b) => a.start - b.start)) {
    if (f.start < at) continue;
    out += text.slice(at, f.start) + REPLACEMENT[f.kind];
    at = f.end;
  }
  return out + text.slice(at);
}

/** "a card number (ending 4242) and an email address" */
export function describe(findings: Finding[]): string {
  const kinds = [...new Set(findings.map((f) => f.kind))];
  const parts = kinds.map((k) => {
    const n = findings.filter((f) => f.kind === k).length;
    return n > 1 ? `${n} ${PLURAL[k]}` : KIND_LABEL[k];
  });
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? '';
}

export function guardEnabled(): boolean { try { return localStorage.getItem(GUARD_OFF_KEY) !== '1'; } catch { return true; } }
export function setGuardEnabled(on: boolean): void { try { on ? localStorage.removeItem(GUARD_OFF_KEY) : localStorage.setItem(GUARD_OFF_KEY, '1'); } catch { /* storage blocked */ } }
