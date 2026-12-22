// Prompt guard: before a message leaves the device, look for things people paste by accident: private keys,
// seed phrases, API tokens, passwords, card numbers, email addresses, phone numbers, bank account numbers (IBAN), US Social
// Security numbers, crypto wallet addresses and public IP addresses. Checksums are verified where a format has one,
// so random numbers rarely trigger it. Runs only in the browser, on the text in the box.
// Nothing is sent, logged or stored. It warns; the user decides (redact, edit, or send anyway).
import { wordlist as english } from '@scure/bip39/wordlists/english'; // only the list: 'viem/accounts' brings 300 KB of wallet code to the first screen
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';

export type GuardKind = 'seed' | 'privateKey' | 'apiKey' | 'password' | 'card' | 'email' | 'phone' | 'iban' | 'ssn' | 'wallet' | 'ip';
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
  wallet: 'a crypto wallet address',
  ip: 'a public IP address',
};
const PLURAL: Record<GuardKind, string> = {
  seed: 'wallet recovery phrases', privateKey: 'private keys', apiKey: 'API keys or access tokens', password: 'passwords or secrets', card: 'card numbers', email: 'email addresses',
  phone: 'phone numbers', iban: 'bank account numbers (IBAN)', ssn: 'US Social Security numbers', wallet: 'crypto wallet addresses', ip: 'public IP addresses',
};
const REPLACEMENT: Record<GuardKind, string> = {
  seed: '[recovery phrase removed]', privateKey: '[private key removed]', apiKey: '[API key removed]', password: '[password removed]', card: '[card number removed]', email: '[email removed]',
  phone: '[phone number removed]', iban: '[IBAN removed]', ssn: '[SSN removed]', wallet: '[wallet address removed]', ip: '[IP address removed]',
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
  const close = () => { // with other signs between the words, code that repeats a few words ("check", "false") is not a phrase
    if (run && run.n >= 12 && (!run.loose || run.words.size >= 8)) out.push({ kind: 'seed', start: run.start, end: run.end, hint: `${run.n} words` }); run = undefined; };
  for (const m of text.matchAll(WORD)) {
    const gap = text.slice(lastEnd, m.index);
    const joined = run && gap.length < 24 && !/\p{L}/u.test(gap) && (!gap.includes(':') || /[\d"']/.test(gap)); // "phrase: abandon" starts a new run
    const isWord = BIP39.has(m[0].toLowerCase()) && !/[\p{L}\p{N}]/u.test((text[m.index - 1] ?? '') + (text[m.index + m[0].length] ?? ''));
    if (isWord && joined) { run!.end = m.index + m[0].length; run!.n++; run!.words.add(m[0].toLowerCase()); if (!/^[\s\d.,)-]*$/.test(gap)) run!.loose = true; }
    else { close(); if (isWord) run = { start: m.index, end: m.index + m[0].length, n: 1, loose: false, words: new Set([m[0].toLowerCase()]) }; }
    lastEnd = m.index + m[0].length;
  }
  close();
  return out;
}

/** Everything sensitive-looking in `text`, sorted, without overlaps. */
export function scan(input: string): Finding[] {
  // Same length, so offsets stay valid: other spaces and hyphens (web pages, PDFs) and full-width digits become plain ones.
  const text = input.slice(0, MAX_SCAN).replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, ' ').replace(/[\u2010-\u2013\u2212]/g, '-')
    .replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const found: Finding[] = [...seeds(text)];
  for (const p of KEY_PATTERNS) for (const m of text.matchAll(p.re)) found.push({ kind: p.kind, start: m.index, end: m.index + m[0].length, hint: p.hint(m[0]) });
  for (const m of text.matchAll(WIF)) if (wifValid(m[0])) found.push({ kind: 'privateKey', start: m.index, end: m.index + m[0].length, hint: 'wallet import format' });
  found.push(...named(text), ...ibans(text));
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
