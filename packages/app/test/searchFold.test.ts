import { describe, expect, it } from 'vitest';
import { findAll, fold, search, terms } from '../src/lib/search.ts';
import { newChat, type Chat } from '../src/lib/chats.ts';

const chat = (content: string): Chat => ({ ...newChat('m'), title: 't', messages: [{ role: 'user', content, at: '2026-12-21T10:00:00Z' }] });

describe('SA-searchfold', () => {
  const found: [string, string][] = [
    ['Łódź', 'lodz'], ['Øresund', 'oresund'], ['ırmak', 'irmak'], ['Đakovo', 'dakovo'], ['Ħamrun', 'hamrun'],
    ['ΟΔΌΣ', 'οδος'], ['οδός', 'ΟΔΟΣ'], ['ＡＢＣ full', 'abc'], ['Ｒ０', 'r0'],
    ['İSTANBUL', 'istanbul'], ['ÇAĞRI', 'cagri'], ['Café', 'cafe'], ['cafe\u0301', 'café'],
    ['soft\u00adhyphen', 'softhyphen'], ['zero\u200bwidth', 'zerowidth'], ['\ufeffstart', 'start'],
  ];
  it.each(found)('%s is found by %s, and highlighted in place', (text, q) => {
    expect(search(q, [chat(text)])).toHaveLength(1);
    const spans = findAll(text, terms(q));
    expect(spans.length).toBeGreaterThan(0);
    const [a, b] = spans[0];
    expect(fold(text.slice(a, b)).replace(/[\u00ad\u200b-\u200d\u2060\ufeff\u0300-\u036f]/g, '')).toBe(fold(terms(q)[0]));
  });
  it('keeps every fold one character to one character', () => {
    for (const s of ['Łódź Øresund ırmak ΟΔΌΣ ＡＢＣ０ İ Straße Ærø ﬁle 😀', 'ǿ ĸ ŉ ẞ']) expect(fold(s).length).toBe(s.length);
  });
  it('leaves two-letter forms alone (ß, æ, ligatures) rather than shift offsets', () => {
    expect(search('strasse', [chat('Straße')])).toHaveLength(0);
    expect(search('straße', [chat('STRAßE')])).toHaveLength(1);
  });
  it('a query with a hidden character still matches', () => {
    expect(search('ze\u200bro', [chat('zero')])).toHaveLength(1);
  });
});
