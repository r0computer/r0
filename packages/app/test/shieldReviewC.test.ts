// REVIEW-C: names in small letters, at the start of a sentence, and cut after a cue. Prints the numbers that go into
// PROGRESS.md (both ways: names found, and words hidden in messages without a name) and keeps them from getting worse.
import { describe, it, expect, beforeAll } from 'vitest';
import { findPersonal, loadShieldWords } from '../src/lib/shield.ts';
import { REGIONS, SENTENCES } from './fixtures/shieldNames.ts';
import { STARTS, PHONE, ORDINARY, REVIEWER } from './fixtures/shieldReviewC.ts';

const PEOPLE = Object.values(REGIONS).flat();

/** Every word of `w` (found at or after `from`) lies inside a hidden span. */
function hidden(text: string, w: string): boolean {
  const at = text.indexOf(w);
  if (at < 0) throw new Error(`${w} not in ${text}`);
  const spans = findPersonal(text);
  return [...w.matchAll(/\S+/g)].every((m) => { const s = at + m.index!, e = s + m[0].length; return spans.some((x) => x.start <= s && x.end >= e); });
}
function rate(template: string[], fill: (t: string, first: string, full: string) => [string, string]) {
  let f = 0, n = 0; const missed: string[] = [];
  for (const name of PEOPLE) for (const t of template) {
    const [text, w] = fill(t, name.split(' ')[0], name);
    n++; if (hidden(text, w)) f++; else if (missed.length < 400) missed.push(text);
  }
  return { f, n, pct: (100 * f) / n, missed };
}

export function measureC() {
  const written = rate(SENTENCES, (t, F, N) => { const w = t.includes('{F}') ? F : N; return [t.replace('{F}', F).replace('{N}', N), w]; });
  const lower = rate(SENTENCES, (t, F, N) => { const w = (t.includes('{F}') ? F : N).toLowerCase(); return [t.replace('{F}', F).replace('{N}', N).toLowerCase(), w]; });
  const starts = rate(STARTS, (t, F) => [t.replace('{F}', F), F]);
  const phone = rate(PHONE, (t, F, N) => { const w = (t.includes('{f}') ? F : N).toLowerCase(); return [t.replace('{f}', F.toLowerCase()).replace('{n}', N.toLowerCase()), w]; });
  const perStart = STARTS.map((t) => rate([t], (s, F) => [s.replace('{F}', F), F]).f);
  const perPhone = PHONE.map((t) => rate([t], (s, F, N) => { const w = (s.includes('{f}') ? F : N).toLowerCase(); return [s.replace('{f}', F.toLowerCase()).replace('{n}', N.toLowerCase()), w]; }).f);
  // messages without a name: words hidden per 1000 words
  const ord = (lowerOnes: boolean) => {
    let words = 0, hid = 0; const examples: string[] = [];
    for (const m of ORDINARY.filter((x) => x.lower === lowerOnes)) {
      const ws = [...m.text.matchAll(/[\p{L}\p{N}'’]+/gu)];
      const spans = findPersonal(m.text);
      words += ws.length;
      for (const w of ws) if (spans.some((s) => s.start <= w.index! && s.end >= w.index! + w[0].length)) { hid++; if (examples.length < 60) examples.push(`${w[0]} (${m.text})`); }
    }
    return { words, hid, per1000: (1000 * hid) / words, examples };
  };
  return { written, lower, starts, phone, perStart, perPhone, ordWritten: ord(false), ordLower: ord(true) };
}

const show = (t: string) => findPersonal(t).map((s) => `${s.kind}:${s.text}${s.maybe ? '?' : ''}`);

describe('REVIEW-C: the numbers', () => {
  beforeAll(async () => { await loadShieldWords(); });
  it('measures names (as written, small letters, sentence starts, phone) and messages without a name', () => {
    const r = measureC();
    const p = (x: { f: number; n: number; pct: number }) => `${x.f}/${x.n} (${x.pct.toFixed(1)}%)`;
    console.log(`REVIEW-C numbers\n6 sentences as written: ${p(r.written)}\n6 sentences in small letters: ${p(r.lower)}\n10 sentence starts: ${p(r.starts)}  per start: ${r.perStart.join(' ')}\n10 phone sentences in small letters: ${p(r.phone)}  per sentence: ${r.perPhone.join(' ')}`);
    console.log(`messages without a name, as written: ${r.ordWritten.hid} of ${r.ordWritten.words} words hidden (${r.ordWritten.per1000.toFixed(2)} per 1000)\n  ${r.ordWritten.examples.join('\n  ')}`);
    console.log(`messages without a name, small letters: ${r.ordLower.hid} of ${r.ordLower.words} words hidden (${r.ordLower.per1000.toFixed(2)} per 1000)\n  ${r.ordLower.examples.join('\n  ')}`);
    console.log(`missed, small letters (first 40):\n  ${r.lower.missed.slice(0, 40).join('\n  ')}`);
    console.log(`missed, starts (first 40):\n  ${r.starts.missed.slice(0, 40).join('\n  ')}`);
    console.log(`missed, phone (first 40):\n  ${r.phone.missed.slice(0, 40).join('\n  ')}`);
    console.log('reviewer examples:\n  ' + REVIEWER.map((t) => `${t} -> ${JSON.stringify(show(t))}`).join('\n  '));
    expect(r.written.n).toBe(2880); expect(r.starts.n).toBe(4800); expect(r.phone.n).toBe(4800);
    expect(ORDINARY.length).toBe(600);
  }, 120_000);
});

describe('REVIEW-C: what is hidden', () => {
  beforeAll(async () => { await loadShieldWords(); });
  it('(a) a name after a cue ends at the first ordinary word, also in small letters', () => {
    expect(show('my sister amaka owes tunde money')).toEqual(['name:amaka', 'name:tunde?']);
    expect(show('My daughter starts school in September.')).toEqual([]);
    expect(show('My brother lent me money and I want to pay it back.')).toEqual([]);
    expect(show('My grandfather turns ninety next month.')).toEqual([]);
    expect(show('my friend mark said no')).toEqual(['name:mark']);
    expect(show('My friend Will Smith is coming.')).toEqual(['name:Will Smith']);
  });
  it('(b) a word that is no ordinary word at the start of a sentence, whatever follows', () => {
    for (const t of REVIEWER.slice(2)) expect(show(t), t).toEqual(['name:Tunde']);
    expect(show('Tobenna, can you send it?')).toEqual(['name:Tobenna?']);
    expect(show('Summarise the main points of this contract.')).toEqual([]);
    expect(show('Lol that was so random.')).toEqual([]);
    expect(show('Kara bulutlar geldi.')).toEqual([]); // not English
  });
  it('(c) small letters: on the lists and no word; both only next to a person; on no list only in a person\'s place', () => {
    expect(show('amaka owes tunde money')).toEqual(['name:amaka?', 'name:tunde?']);
    expect(show('the invoice went to kofi asante on monday')).toEqual(['name:kofi asante?']);
    expect(show('i need to tell grace about it')).toEqual(['name:grace?']);
    expect(show('grace said she would come')).toEqual(['name:grace?']);
    expect(show('by the grace of god')).toEqual([]);
    expect(show('sarah owes her supplier tobenna money')).toEqual(['name:sarah', 'name:tobenna?']);
    expect(show('can you write a text to tobenna')).toEqual(['name:tobenna?']);
    // slang, typos, product names, code words and other languages
    for (const t of ['lol teh wifi is so slow rn', 'kubectl says the pod is in crashloopbackoff', 'my airpods keep disconnecting from my macbook', 'habari, can you translate this to english', 'paid per call with x402 credits', 'receipts record the sha-256 hash', 'the verify page says which rule was used', 'a screen reader says it', 'not even asked about it', 'cached text found anywhere in a prompt'])
      expect(show(t), t).toEqual([]);
  });
  it('a title is never the name ("a note to Dr. Rao", "my landlord Mr. Okafor")', () => {
    expect(show('Help me write a thank-you note to Dr. Priyanka Venkataraman for my surgery.')).toEqual(['name:Priyanka Venkataraman']);
    expect(show('My landlord Mr. Okafor will not return my deposit.')).toEqual(['name:Okafor']);
  });
  it('(e) a message written all in small letters is told apart', async () => {
    const { writtenInSmall } = await import('../src/lib/shield.ts');
    expect(writtenInSmall('my boss tunde fired me today')).toBe(true);
    expect(writtenInSmall('My boss Tunde fired me today')).toBe(false);
    expect(writtenInSmall('ok')).toBe(false); // too short to say anything
    expect(writtenInSmall('see `MyClass` in https://Example.com/Path for the details')).toBe(true); // code and links do not count
  });
});
