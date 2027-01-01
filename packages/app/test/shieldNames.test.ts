// REVIEW-B: how many names Shielded finds without a cue, and how many capitalised words that are not names it hides
// by mistake. Prints the numbers (they go into PROGRESS.md) and keeps them from getting worse.
import { describe, it, expect, beforeAll } from 'vitest';
import { findPersonal } from '../src/lib/shield.ts';
import { REGIONS, SENTENCES, NOT_NAMES } from './fixtures/shieldNames.ts';

const load = async () => { const m: any = await import('../src/lib/shield.ts'); await m.loadShieldWords?.(); };

/** Every word of `w` inside a hidden span. */
function hidden(text: string, w: string): boolean {
  const at = text.indexOf(w);
  const spans = findPersonal(text);
  let ok = true;
  for (const m of w.matchAll(/\S+/g)) {
    const s = at + m.index!, e = s + m[0].length;
    if (!spans.some((x) => x.start <= s && x.end >= e)) ok = false;
  }
  return ok;
}
function touched(text: string, w: string): boolean {
  const at = text.indexOf(w), end = at + w.length;
  return findPersonal(text).some((x) => x.start < end && x.end > at);
}

export function measure() {
  const rows: [string, number, number][] = [];
  let found = 0, all = 0;
  for (const [region, names] of Object.entries(REGIONS)) {
    let f = 0, n = 0;
    for (const name of names) {
      const first = name.split(' ')[0];
      for (const s of SENTENCES) {
        const w = s.includes('{F}') ? first : name;
        const text = s.replace('{F}', first).replace('{N}', name);
        n++; if (hidden(text, w)) f++;
      }
    }
    rows.push([region, f, n]); found += f; all += n;
  }
  const wrong = NOT_NAMES.filter((x) => touched(x.s, x.w));
  return { rows, found, all, wrong };
}

describe('REVIEW-B: names without a cue', () => {
  beforeAll(load);
  it('measures 12 regions x 40 names x 6 sentences and 300 capitalised words that are not names', () => {
    const r = measure();
    console.log(r.rows.map(([g, f, n]) => `${g}: ${f}/${n}`).join('\n'));
    console.log(`names found: ${r.found}/${r.all} (${(100 * r.found / r.all).toFixed(1)}%)`);
    console.log(`not names hidden by mistake: ${r.wrong.length}/${NOT_NAMES.length}: ${r.wrong.map((x) => x.w).join(', ')}`);
    expect(r.all).toBe(12 * 40 * 6);
    expect(NOT_NAMES.length).toBe(300);
    // before REVIEW-B (27 Dec code): 474/2880 found, 1/300 hidden by mistake
    expect(r.found).toBeGreaterThanOrEqual(2800);
    expect(r.wrong.length).toBeLessThanOrEqual(3);
  });
});

describe('REVIEW-B: maybe a name', () => {
  beforeAll(load);
  const found = (t: string) => findPersonal(t).map((s) => `${s.kind}:${s.text}${s.maybe ? '?' : ''}`);
  it('the owner example: a capitalised word in mid-sentence that is no ordinary word is hidden, marked maybe', () => {
    // REVIEW-C: Tunde is on the Wikidata name list now, so it is a sure find
    expect(found('Sarah owes her supplier Tunde money')).toEqual(['name:Sarah', 'name:Tunde']);
    expect(found('The invoice went to Tunde on Monday.')).toEqual(['name:Tunde']);
    expect(found('The invoice went to Tobenna on Monday.')).toEqual(['name:Tobenna?']); // on no list: maybe
    expect(found('Last week Wanjiru Kamau confirmed the delivery date.')).toEqual(['name:Wanjiru Kamau']); // both on the Wikidata lists
    expect(found('The invoice went to Daan de Vries on Monday.')).toEqual(['name:Daan de Vries']) // Daan is on the old list: sure;
  });
  it('places, brands, languages, months and words with a capital for emphasis stay', () => {
    for (const t of ['We flew from Lagos to Nairobi in June.', 'She works for Safaricom and speaks Swahili.', 'Read the Terms of Service first.', 'My Corolla needs new tyres.', 'Kubernetes runs fine on Ubuntu.', 'The Nigerian team won the World Cup qualifier.'])
      expect(found(t), t).toEqual([]);
  });
  it('not in German, not in code; in capitals and in small letters as maybe a name', () => {
    expect(found('Ich habe gestern mit dem Vermieter \u00fcber die Heizung gesprochen, und Tunde war auch da.')).toEqual([]);
    expect(found('PLEASE SEND THE INVOICE TO TUNDE BEFORE FRIDAY')).toEqual(['name:TUNDE?']); // REVIEW-E: capitals are read like small letters
    expect(found('```ts\nconst client = new HttpClient(Config.load());\nexport class Tunde {}\n```')).toEqual([]);
    // REVIEW-C: a name in small letters that is on the lists and no English word is hidden as maybe a name
    expect(found('owes her supplier tunde money')).toEqual(['name:tunde?']);
  });
  it('a word that is ordinary and a first name counts in mid-sentence, not after "the"', () => {
    expect(found('Sarah owes her supplier Mark money.')).toEqual(['name:Sarah', 'name:Mark?']);
    expect(found('He read the Will out loud.')).toEqual([]);
  });
});
