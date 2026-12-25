// SA-logkeys: log() drops every key outside its allow list without a word, so a field written under another name never
// reaches the log (chutes_skip lost its reason this way). Every log({ ... }) literal in the gateway may use allowed keys only.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWED } from '../src/log.ts';

const SRC = join(__dirname, '..', 'src');
const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(f) ? [p] : []; });

/** Top-level keys of the object literal starting at `s[i] === '{'` (shorthand, `k:` and spread literals `...(c ? { k } : {})`). */
export function topKeys(s: string, i: number): string[] {
  let depth = 0, j = i, body = '';
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === "'" || c === '"' || c === '`') { const q = c; j++; while (j < s.length && s[j] !== q) { if (s[j] === '\\') j++; j++; } body += depth === 1 ? '""' : ''; continue; }
    if (c === '{' || c === '(' || c === '[') { depth++; if (depth === 1) continue; }
    if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) break; }
    body += depth === 1 ? c : '\u0000'; // nested parts become a marker, so their keys are not read
  }
  const keys: string[] = [];
  for (const part of body.replace(/\u0000+/g, '\u0000').split(',')) {
    const p = part.trim();
    let m: RegExpMatchArray | null;
    if ((m = p.match(/^([A-Za-z_$][\w$]*)\s*:/))) keys.push(m[1]);
    else if ((m = p.match(/^([A-Za-z_$][\w$]*)$/))) keys.push(m[1]);
  }
  // keys inside spread literals: ...(cond ? { a } : {}) / ...(cond ? { a: 1 } : {})
  const whole = s.slice(i, j + 1);
  for (const sp of whole.matchAll(/\.\.\.\([^?]*\?\s*\{([^}]*)\}/g)) for (const k of sp[1].split(',')) { const m = k.trim().match(/^([A-Za-z_$][\w$]*)/); if (m) keys.push(m[1]); }
  return keys;
}

describe('log keys', () => {
  it('topKeys reads shorthand, plain and spread keys, not nested ones', () => {
    const s = "log({ event: 'x', model, reason: f({ kind: 1 }), ...(a ? { kind } : {}) })";
    expect(topKeys(s, s.indexOf('{'))).toEqual(['event', 'model', 'reason', 'kind']);
  });

  it('every log({...}) in the gateway uses keys the logger writes', () => {
    const bad: string[] = [];
    let calls = 0;
    for (const f of files(SRC)) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/(?<![\w.])log\(\{/g)) {
        calls++;
        for (const k of topKeys(s, m.index! + 4)) if (!ALLOWED.has(k)) bad.push(`${f.slice(SRC.length + 1)}:${s.slice(0, m.index).split('\n').length} ${k}`);
      }
    }
    expect(calls).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });
});
