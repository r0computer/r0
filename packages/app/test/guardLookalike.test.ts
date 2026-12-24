// SA-lookalike: invisible characters, full-width forms and other scripts' digits must not hide a secret from the guard
// or from the Shielded swap, and every finding must point at the span of the original text.
import { describe, it, expect } from 'vitest';
import { scan, redact, guardView } from '../src/lib/promptGuard.ts';
import { findPersonal, shield, unshield, emptyMap } from '../src/lib/shield';

const zw = (s: string, z: string) => s.split('').join(z);
const digits = (s: string, zero: number) => s.replace(/\d/g, (d) => String.fromCharCode(zero + +d));
const kinds = (t: string) => scan(t).map((f) => f.kind);

const CASES: [string, string, string][] = [
  ['card', 'zero-width spaces', 'card ' + zw('4111111111111111', '\u200b')],
  ['card', 'soft hyphens', 'card 4111\u00ad1111\u00ad1111\u00ad1111'],
  ['card', 'word joiners', 'card 4111\u20601111\u20601111\u20601111'],
  ['card', 'full-width hyphens', 'card 4111\uff0d1111\uff0d1111\uff0d1111'],
  ['card', 'Arabic-Indic digits', 'card ' + digits('4111111111111111', 0x660)],
  ['card', 'Persian digits', 'card ' + digits('4111 1111 1111 1111', 0x6f0)],
  ['card', 'Devanagari digits', 'card ' + digits('4111111111111111', 0x966)],
  ['card', 'direction marks', 'card \u202e4111 1111 1111 1111\u202c'],
  ['email', 'zero-width space', 'mail alice\u200b@example.com'],
  ['email', 'full-width at', 'mail alice\uff20example.com'],
  ['email', 'all full-width', 'mail \uff41\uff4c\uff49\uff43\uff45\uff20\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45\uff0e\uff43\uff4f\uff4d'],
  ['email', 'small at', 'mail alice\ufe6bexample.com'],
  ['apiKey', 'zero-width spaces', 'sk-' + zw('proj1234567890abcdefghijklmnopqrstuvwxyz', '\u200b')],
  ['wallet', 'zero-width non-joiners', '0x' + zw('52908400098527886E0F7030069857D2E4169EE7', '\u200c')],
  ['seed', 'zero-width spaces', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.replace(/ /g, ' \u200b')],
  ['iban', 'zero-width spaces', 'iban DE89\u200b3704\u200b0044\u200b0532\u200b0130\u200b00'],
  ['ssn', 'full-width hyphens', 'ssn 123\uff0d45\uff0d6789'],
  ['phone', 'full-width plus', 'call \uff0b44 20 7946 0958'],
  ['phone', 'Arabic-Indic digits', 'phone +' + digits('442079460958', 0x660)],
];

describe('SA-lookalike: prompt guard sees through look-alike characters', () => {
  for (const [kind, how, text] of CASES) it(`${kind} with ${how}`, () => {
    expect(kinds(text)).toContain(kind);
    const f = scan(text).find((x) => x.kind === kind)!;
    // the span covers the secret in the original text: redacting leaves no digit or @ of it behind
    const left = redact(text, [f]);
    expect(left.startsWith(text.slice(0, f.start))).toBe(true);
    expect(left.endsWith(text.slice(f.end))).toBe(true);
    expect(guardView(text.slice(0, f.start)).text + guardView(text.slice(f.end)).text).not.toMatch(/\d{2}|@/);
  });

  it('keeps offsets right with characters before the secret dropped', () => {
    const t = '\u200b\u200b\ufeffhi \u00ad mail alice@example.com ok';
    const [f] = scan(t);
    expect(t.slice(f.start, f.end)).toBe('alice@example.com');
  });

  it('a surrogate pair (emoji) before the secret does not shift it', () => {
    const t = '\u{1F600}\u200d\u{1F600} card 4111 1111 1111 1111!';
    const [f] = scan(t);
    expect(t.slice(f.start, f.end)).toBe('4111 1111 1111 1111');
  });

  it('adds no finding to plain text in these scripts', () => {
    expect(kinds('\u0645\u0631\u062d\u0628\u0627 \u0661\u0662\u0663 \u0628\u0627\u0644\u0639\u0627\u0644\u0645')).toEqual([]); // Arabic with a short number
    expect(kinds('\u4eca\u65e5\u306f\uff12\uff10\uff12\uff16\u5e74\uff11\uff12\u6708\uff12\uff14\u65e5\u3067\u3059')).toEqual([]); // Japanese date in full-width
    expect(kinds('price \u0967\u0968\u0969\u096a rupees, room \u0967\u0966\u0968')).toEqual([]);
    expect(kinds('a\u00adb\u200bc soft-hyphenated words and \u200dzw joiners')).toEqual([]);
    expect(kinds('year\t2021\t2022\t2023\t2024')).toEqual([]); // tabs are not taken as spaces
  });

  it('Shielded swap replaces the whole original span and puts it back', () => {
    const t = 'write to alice\u200b@example.com about card ' + digits('4111111111111111', 0x660);
    const spans = findPersonal(t);
    const { text: out, map } = shield(t, spans, emptyMap());
    expect(out).not.toMatch(/alice|example|[\u0660-\u0669]/);
    expect(unshield(out, map)).toBe(t);
  });
});
