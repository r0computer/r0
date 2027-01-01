// REVIEW-E: capitals, names that are also words or days, and a tap on any word. Prints the numbers for PROGRESS.md.
import { describe, it, expect, beforeAll } from 'vitest';
import { findPersonal, loadShieldWords, writtenInCapitals } from '../src/lib/shield.ts';
import { REGIONS, SENTENCES } from './fixtures/shieldNames.ts';
import { STARTS, PHONE, ORDINARY } from './fixtures/shieldReviewC.ts';
import { WORD_NAMES, DAY_NAMES, TALK, TALK_MORE, PLAIN, SHOUTED, REVIEWER_E, MORE_TALK, MORE_PLAIN, KNOWN_WRONG } from './fixtures/shieldReviewE.ts';

const PEOPLE = Object.values(REGIONS).flat();
const WAYS: [string, (t: string) => string][] = [['as written', (t) => t], ['small letters', (t) => t.toLowerCase()], ['capitals', (t) => t.toUpperCase()]];
const show = (t: string) => findPersonal(t).filter((s) => s.kind === 'name').map((s) => s.text);
function hidden(text: string, at: number, w: string): boolean {
  const spans = findPersonal(text);
  return [...w.matchAll(/\S+/g)].every((m) => { const s = at + m.index!, e = s + m[0].length; return spans.some((x) => x.start <= s && x.end >= e); });
}
const NL = String.fromCharCode(10), out: string[] = [];
const say = (x: string) => { out.push(x); };
const pct = (f: number, n: number) => `${f}/${n} (${((100 * f) / n).toFixed(1)}%)`;

describe('REVIEW-E', () => {
  beforeAll(async () => { await loadShieldWords(); });

  it('names that are words or days, in any letters', () => {
    const got: Record<string, number> = {};
    for (const [way, f] of WAYS) for (const [what, names, lines] of [['words', WORD_NAMES, [...TALK, ...TALK_MORE]], ['days', DAY_NAMES, TALK]] as [string, string[], string[]][]) {
      let hit = 0, n = 0; const per: number[] = [], missed: string[] = [];
      for (const t of lines) { let h = 0; for (const name of names) { const i = t.indexOf('{F}'), text = f(t.replace('{F}', name)); n++; if (hidden(text, i, name)) { hit++; h++; } else missed.push(text.replace(/\n/g, ' / ')); } per.push(h); }
      got[`${what} ${way}`] = (100 * hit) / n;
      say(`${what}, ${way}: ${pct(hit, n)} per sentence: ${per.join(' ')}`);
      if (missed.length) say('   missed: ' + missed.filter((_, i) => i % Math.max(1, Math.floor(missed.length / 24)) === 0).slice(0, 24).join(' | '));
    }
    console.log('REVIEW-E numbers' + NL + out.join(NL));
    expect(got['words as written']).toBeGreaterThan(85); expect(got['words small letters']).toBeGreaterThan(70); expect(got['words capitals']).toBeGreaterThan(70);
  }, 120_000);

  it('the same words when nobody is meant, and capitals in ordinary messages: nothing hidden', () => {
    const wrong: string[] = []; 
    for (const [way, f] of WAYS) for (const t of PLAIN) { const x = f(t), s = show(x); if (s.length) wrong.push(`${way}: ${x} -> ${s.join(', ')}`); }
    for (const t of SHOUTED) { const s = show(t); if (s.length) wrong.push(`capitals: ${t} -> ${s.join(', ')}`); }
    expect(wrong).toEqual([]);
  });

  it('the sentences written later', () => {
    const rows: string[] = []; const got: number[] = [];
    for (const [way, f] of WAYS) for (const [what, names] of [['words', WORD_NAMES], ['days', DAY_NAMES]] as [string, string[]][]) {
      let hit = 0, n = 0;
      for (const t of MORE_TALK) for (const name of names) { const i = t.indexOf('{F}'); n++; if (hidden(f(t.replace('{F}', name)), i, name)) hit++; }
      got.push((100 * hit) / n); rows.push(`${what}, ${way}: ${pct(hit, n)}`);
    }
    const wrong: string[] = [];
    for (const [way, f] of WAYS) for (const t of MORE_PLAIN) { const x = f(t), l = show(x).filter((w) => !KNOWN_WRONG.has(w)); if (l.length) wrong.push(`${way}: ${x} -> ${l.join(', ')}`); }
    console.log(rows.join(NL));
    expect(wrong).toEqual([]);
    expect(got[0]).toBeGreaterThan(92); expect(got[1]).toBeGreaterThan(75); expect(got[2]).toBeGreaterThan(85); expect(got[4]).toBeGreaterThan(85);
  }, 120_000);

  it('the 480 people in capitals, and 600 ordinary messages in capitals', () => {
    const rate = (lines: string[]) => { let h = 0, n = 0; const missed: string[] = []; for (const name of PEOPLE) for (const t of lines) { const w = /\{F\}|\{f\}/.test(t) ? name.split(' ')[0] : name, i = t.search(/\{[FNfn]\}/), text = t.replace(/\{[FNfn]\}/, w).toUpperCase(); n++; if (hidden(text, i, w.toUpperCase())) h++; else if (missed.length < 4000) missed.push(text); } return { h, n, missed }; };
    const a = rate(SENTENCES), b = rate(STARTS), c = rate(PHONE); let words = 0; const wrong: string[] = [];
    for (const m of ORDINARY) { const t = m.text.toUpperCase(), s = show(t); words += (t.match(/[\p{L}\p{N}'’]+/gu) ?? []).length; if (s.length) wrong.push(`${s.join(', ')} (${t})`); }
    console.log([`6 sentences in capitals: ${pct(a.h, a.n)}`, `10 starts in capitals: ${pct(b.h, b.n)}`, `10 phone sentences in capitals: ${pct(c.h, c.n)}`, `ordinary messages in capitals: ${wrong.length} hidden in ${words} words`].join(NL));
    expect((100 * a.h) / a.n).toBeGreaterThan(85); expect(wrong).toEqual([]);
  }, 120_000);

  it("the reviewer's sentences", () => {
    const res = REVIEWER_E.map(([t]) => [t, show(t)]);
    expect(res).toEqual(REVIEWER_E);
    expect(writtenInCapitals('TUNDE OWES ME MONEY')).toBe(true); expect(writtenInCapitals('The API is down')).toBe(false);
  });
});
