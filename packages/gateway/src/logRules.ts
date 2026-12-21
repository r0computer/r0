// The rules for r0's gateway logs, in one place (item 108, review 106): used by the logger before it writes
// (log.ts) and by the deploy-time audit of the live logs (scripts/log-audit.mjs, which Node loads as TypeScript).
// A string value may not hold anything that looks like an IP address, an e-mail address, or an id, key or token,
// also after percent-decoding (repeated, so double encoding and a stray "%" do not hide it). These are heuristics: a
// random id that happens to look like a word can pass; the logger's allowed keys and short values are the real limit.
import net from 'node:net';

export const IPV4 = /(^|[^0-9.])(\d{1,3}\.){3}\d{1,3}([^0-9]|$)/; // review 110: a trailing dot ("to 10.0.0.5.") counts
const IPV6_FULL = /([0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}/i; // the plain form, also with a port after it
export const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}|[^\s@"]+@localhost\b/i;
export const LONG_ID = /[0-9a-f]{16,}|[A-Za-z0-9_-]{32,}/;

/** Decodes %XX sequences one by one (a stray "%" stays), up to three times. Returns every distinct form. */
export function forms(v: string): string[] {
  const out = [v];
  for (let i = 0; i < 3; i++) {
    const d = out[out.length - 1].replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#(\d{1,5});/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-fA-F]{1,4});/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (d === out[out.length - 1]) break;
    out.push(d);
  }
  return out;
}
export function hasIPv6(v: string): boolean {
  if (IPV6_FULL.test(v)) return true;
  for (const m of v.match(/[0-9A-Fa-f.:]*:[0-9A-Fa-f.:]*:[0-9A-Fa-f.:]*/g) ?? []) {
    // "Deepseek::fetch" is not an address; "dead:beef::cafe" is (two or more groups of 3-4 hex letters)
    if (!/[0-9]/.test(m) && (m.match(/[0-9a-f]{3,4}/gi) ?? []).length < 2) continue;
    const t = m.replace(/^[.]+|[.:]+$/g, '');
    if (net.isIP(t) === 6 || net.isIP(t.replace(/:\d{1,5}$/, '')) === 6) return true;
  }
  return false;
}
export const hasIP = (v: string) => IPV4.test(v) || hasIPv6(v);
/** base64 or base64url of 20+ characters: mixed case with digits (plain words and CamelCase names do not qualify). */
export function hasToken(v: string): boolean {
  return (v.match(/[A-Za-z0-9+/_-]{20,}={0,2}/g) ?? []).some((t) => {
    const digits = (t.match(/[0-9]/g) ?? []).length;
    return /[A-Z]/.test(t) && /[a-z]/.test(t) && (digits >= 2 || (digits >= 1 && /[+/_-]/.test(t)));
  }) || (v.match(/[A-Za-z0-9]{16,}/g) ?? []).some((t) => (/^[a-z0-9]+$/.test(t) || /^[A-Z0-9]+$/.test(t)) && /[0-9]/.test(t) && /[a-z]/i.test(t))
    || /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/.test(v); // review 110: single-case ids (ULID, base32) and API keys
}
/** A path segment that is an id: 16+ letters and digits mixed (for example a lowercase random id). */
const idSegment = (v: string) => v.split(/[/?&=.]/).some((s) => s.length >= 16 && /[0-9]/.test(s) && /[a-z]/i.test(s));
const NAMES = new Set(['model', 'provider']); // public model and provider names, which can be long

/** Why a string value may not be logged under key `k`, or undefined when it may. */
export function valueProblem(k: string, v: string): 'ip' | 'email' | 'id' | undefined {
  const vs = forms(v);
  if (vs.some(hasIP)) return 'ip';
  if (vs.some((x) => EMAIL.test(x))) return 'email';
  if (k === 'tx' || NAMES.has(k)) return undefined;
  if (vs.some((x) => LONG_ID.test(x) || (k === 'route' ? idSegment(x) : hasToken(x)))) return 'id';
  return undefined;
}
