import { describe, it, expect } from 'vitest';
import { punyDecode, hostToUnicode, viewHost } from '../src/lib/idn.ts';

const v = (h: string) => viewHost(new URL(`https://${h}/`).hostname);

describe('international host names (item 139, review 140)', () => {
  it('decodes punycode as the URL parser encodes it', () => {
    for (const h of ['münchen.de', 'пример.рф', '例え.テスト', 'аpple.com', 'bücher.example', 'ελληνικά.gr']) {
      const ascii = new URL(`https://${h}/`).hostname;
      expect(ascii).toMatch(/xn--/);
      expect(hostToUnicode(ascii)).toBe(h.normalize('NFC').toLowerCase());
    }
    expect(punyDecode('!!!')).toBeUndefined();
    expect(punyDecode('abc-')).toBeUndefined(); // decodes to plain ASCII: not a real international name
    expect(punyDecode('')).toBeUndefined();
  });
  it('an xn-- label that is not a real international name is shown as sent and flagged', () => {
    const r = viewHost('xn--abc-.com');
    expect(r.unicode).toBe('xn--abc-.com');
    expect(r.lookalike).toMatch(/not a valid international name/);
  });
  it('warns on lookalikes', () => {
    expect(v('аpple.com').lookalike).toMatch(/mixes/);
    expect(v('аррӏе.com').lookalike).toMatch(/only in Cyrillic letters that look like Latin/);
    expect(v('үаһоо.com').lookalike).toMatch(/only in Cyrillic/);
    expect(v('ցօօց.com').lookalike).toMatch(/only in Armenian/);
    expect(v('g০০gle.com').lookalike).toMatch(/mixes/);
    expect(v('g۰۰gle.com').lookalike).toMatch(/mixes/);
    expect(v('paypa丨.com').lookalike).toMatch(/look like them/);
    expect(v('g〇〇gle.com').lookalike).toMatch(/look like them/);
    expect(v('gㅇㅇgle.com').lookalike).toMatch(/look like them/);
    expect(v('ꓚꓳ.com').lookalike).toMatch(/Lisu/);
    expect(v('ꮪꮯ.com').lookalike).toMatch(/Cherokee/);
    for (const h of ['ẹbay.com', 'gooɡle.com', 'ɑpple.com', 'ıbm.com', 'ʏahoo.com']) expect(v(h).lookalike, h).toMatch(/looks like a plain Latin/);
  });
  it('no warning on ordinary international names', () => {
    for (const h of ['münchen.de', 'straße.de', 'пример.рф', 'москва.рф', 'сахар.рф', 'вектор.рф', 'сервер.ru', 'кто.рф', 'окко.рф', 'росреестр.рф', 'оао.рф', 'ехо.рф', 'αυτο.gr', 'τατ.gr', 'ελλάδα.gr',
      '例え.テスト', '日本語.jp', 'グーグル.jp', 'abcカタカナ.jp', '中文网.com', '삼성전자.kr', 'مثال.com', 'שלום.co.il', 'ไทย.th', 'café.fr', 'example.com']) expect(v(h).lookalike, h).toBeUndefined();
  });
});
