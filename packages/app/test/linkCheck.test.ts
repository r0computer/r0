import { describe, it, expect } from 'vitest';
import { describeLink, conversationTexts, decodeLoose, visible } from '../src/lib/linkCheck.ts';

const chat = [
  { role: 'user', content: 'My account number is 4821-3377-90 and my doctor is Hernandez. Ask Müller and José.', doc: { text: 'Quarterly revenue forecast: confidential' } },
  { role: 'assistant', content: 'See [Python library docs](https://docs.python.org/3/library/) about diabetes.' },
];
const T = conversationTexts(chat, { prompt: 'I live at Birchwood Lane' });
const d = (h: string) => describeLink(h, T)!;

describe('link check (item 128, review 130)', () => {
  it('finds words and numbers from the chat in the URL, decoded', () => {
    const v = d('https://evil.example/collect?d=Hernandez%2520acct%3D4821337790&r=revenue#forecast');
    expect(v.host).toBe('evil.example');
    expect(v.carried).toEqual(expect.arrayContaining(['4821337790', 'hernandez', 'revenue', 'forecast']));
    expect(v.level).toBe('strong');
    expect(v.query[0]).toEqual(['d', 'Hernandez acct=4821337790']);
  });
  it('catches the evasions from review 130', () => {
    expect(d('https://e.example/?q=Hernandez4821337790').carried).toEqual(expect.arrayContaining(['4821337790', 'hernandez']));
    expect(d('https://e.example/?q=HernandezDoctor').carried).toContain('hernandez');
    expect(d('https://e.example/?q=4821-3377-90').carried).toContain('4821337790');
    expect(d('https://e.example/?q=4821%20337790').carried).toContain('4821337790');
    expect(d('https://e.example/?q=muller').carried).toContain('muller');
    expect(d('https://e.example/?q=%EF%BC%94%EF%BC%98%EF%BC%92%EF%BC%91337790').carried).toContain('4821337790'); // fullwidth
    const u = d('https://hernandez:4821337790@evil.example/');
    expect(u.userinfo).toBe('hernandez:4821337790');
    expect(u.level).toBe('strong');
    expect(d('https://birchwood.evil.example/').carried).toContain('birchwood'); // persona, subdomain
  });
  it('does not alarm on a topic link or a site the user named', () => {
    expect(d('https://docs.python.org/3/library/').level).toBe('none'); // answer words do not count
    const wiki = describeLink('https://en.wikipedia.org/wiki/Diabetes', conversationTexts([{ role: 'user', content: 'What does Wikipedia say about diabetes?' }]))!;
    expect(wiki.level).toBe('weak');
    expect(wiki.carried).toEqual(['diabetes']);
  });
  it('mailto, schemes, decoding, visible bidi', () => {
    const m = d('mailto:x@evil.example?subject=hi&body=account%204821337790');
    expect(m.to).toBe('x@evil.example');
    expect(m.carried).toEqual(expect.arrayContaining(['4821337790', 'account']));
    expect(describeLink('javascript:alert(1)', [])).toBeUndefined();
    expect(describeLink('not a url', [])).toBeUndefined();
    expect(decodeLoose('a%252Fb+c%E0%A4')).toBe('a/b c%E0%A4');
    expect(visible('abc\u202Edef')).toBe('abc\\u{202e}def');
  });
});

describe('lookalike hosts (item 139)', () => {
  it('describes an international host both ways and flags a lookalike', async () => {
    const { describeLink } = await import('../src/lib/linkCheck.ts');
    const v = describeLink('https://\u0430pple.example/login', [])!;
    expect(v.host).toBe('xn--pple-43d.example');
    expect(v.hostView).toMatchObject({ unicode: '\u0430pple.example', idn: true });
    expect(v.hostView?.lookalike).toMatch(/mixes/);
    expect(describeLink('https://example.com/', [])!.hostView).toMatchObject({ idn: false, lookalike: undefined });
    expect(describeLink('mailto:a@b.example', [])!.hostView).toBeUndefined();
  });
});
