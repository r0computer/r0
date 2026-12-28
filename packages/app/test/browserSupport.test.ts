import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { missingFeatures, TOO_OLD_TEXT, TOO_OLD_NEXT } from '../src/lib/browserSupport.ts';

// A RegExp like Safari before 16.4: lookbehind is a syntax error.
const OldRegExp = function (p: string, f?: string) { if (/\(\?<[=!]/.test(p)) throw new SyntaxError('Invalid regular expression: invalid group specifier name'); return new RegExp(p, f); } as unknown as RegExpConstructor;

describe('NIGHT-1ak browser support', () => {
  it('passes on this runtime', () => expect(missingFeatures()).toBe(''));
  it('names lookbehind on Safari before 16.4', () => expect(missingFeatures({ RegExp: OldRegExp, structuredClone })).toBe('regular expression lookbehind'));
  it('names structuredClone on old Chrome and Firefox', () => expect(missingFeatures({ RegExp })).toBe('structuredClone'));
  it('names both', () => expect(missingFeatures({ RegExp: OldRegExp })).toBe('regular expression lookbehind, structuredClone'));
  it('says what to do, plainly', () => {
    expect(TOO_OLD_TEXT).toMatch(/Safari 16\.4/);
    expect(TOO_OLD_TEXT).toMatch(/Nothing was set up or sent/);
    expect(TOO_OLD_NEXT).toMatch(/Software Update/);
    expect(TOO_OLD_TEXT + TOO_OLD_NEXT).not.toMatch(/private (AI|chat)/i);
  });
  // The check is only worth something while the app really needs these: if no source uses lookbehind any more, the
  // check (and the docs line) should be revisited instead of turning old browsers away for nothing.
  it('the app source still uses lookbehind', () => {
    const files: string[] = []; const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.tsx?$/.test(f)) files.push(f); } };
    walk(path.join(__dirname, '../src'));
    expect(files.filter((f) => !f.endsWith('browserSupport.ts') && /\(\?<[=!]/.test(fs.readFileSync(f, 'utf8'))).length).toBeGreaterThan(0);
  });
});
