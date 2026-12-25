import { describe, it, expect } from 'vitest';
import { search, fold, terms } from '../src/lib/search.ts';
import { sections, upsertIndex, cleanName, dateGroup, dateHeads } from '../src/lib/organize.ts';
import type { Chat, ChatIndexItem } from '../src/lib/chats.ts';

const chat = (id: string, title: string, msgs: string[], updatedAt = '2026-12-19T10:00:00Z'): Chat => ({
  id, title, model: 'm', createdAt: updatedAt, updatedAt, ttl: null,
  messages: msgs.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content, at: updatedAt })),
});

describe('local search', () => {
  const chats = [
    chat('a', 'Rust lifetimes', ['How do lifetimes work?', 'A lifetime is a scope for which a reference is valid.'], '2026-12-01T00:00:00Z'),
    chat('b', 'Trip to Zürich', ['Plan two days in Zurich', 'Day one: the old town and the lake.'], '2026-12-10T00:00:00Z'),
    chat('c', 'Taxes', ['My card number is not here, just budget questions', 'Sure, a budget has income and expenses.'], '2026-12-15T00:00:00Z'),
  ];
  it('finds words in messages and returns a snippet around the match', () => {
    const h = search('reference', chats);
    expect(h.map((x) => x.id)).toEqual(['a']);
    expect(h[0].snippet!.match.toLowerCase()).toBe('reference');
    expect(h[0].snippet!.before + h[0].snippet!.match + h[0].snippet!.after).toContain('reference is valid');
  });
  it('is case and accent insensitive both ways', () => {
    expect(search('ZURICH', chats).map((x) => x.id)).toEqual(['b']);
    expect(search('zürich', chats).map((x) => x.id)).toEqual(['b']);
    expect(fold('Zürich Ünïcödé')).toBe('zurich unicode');
    expect(fold('İstanbul').length).toBe('İstanbul'.length);
  });
  it('all words must match (AND), title matches rank first', () => {
    expect(search('budget income', chats).map((x) => x.id)).toEqual(['c']);
    expect(search('budget lake', chats)).toEqual([]);
    const h = search('lifetime', [...chats, chat('d', 'Notes', ['lifetime lifetime lifetime'], '2026-12-18T00:00:00Z')]);
    expect(h[0].id).toBe('a');
    expect(h[0].inTitle).toBe(true);
  });
  it('empty or blank queries return nothing; terms are capped', () => {
    expect(search('   ', chats)).toEqual([]);
    expect(terms('a b c d e f g h i j k').length).toBe(8);
  });
  it('fast on 2000 chats', () => {
    const many = Array.from({ length: 2000 }, (_, i) => chat(String(i), 'chat ' + i, ['lorem ipsum dolor sit amet '.repeat(40), 'answer text '.repeat(80)]));
    const t0 = performance.now();
    search('dolor answer', many);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('pins and folders', () => {
  const item = (id: string, updatedAt: string, extra: Partial<ChatIndexItem> = {}): ChatIndexItem => ({ id, title: id, updatedAt, ttl: null, ...extra });
  const folders = [{ id: 'w', name: 'Work' }, { id: 'h', name: 'Home' }];
  it('groups: pinned, folders alphabetically, then unfiled; newest first', () => {
    const idx = [item('1', '2026-12-01'), item('2', '2026-12-05', { pinned: true }), item('3', '2026-12-03', { folder: 'w' }), item('4', '2026-12-04', { folder: 'w' }), item('5', '2026-12-02', { folder: 'gone' })];
    const s = sections(idx, folders);
    expect(s.map((x) => x.title)).toEqual(['Pinned', 'Home', 'Work', 'Chats']);
    expect(s[0].items.map((x) => x.id)).toEqual(['2']);
    expect(s[2].items.map((x) => x.id)).toEqual(['4', '3']);
    expect(s[3].items.map((x) => x.id)).toEqual(['5', '1']); // chats of a deleted folder fall back to the main list
  });
  it('an empty main list has no header; empty folders still show', () => {
    const s = sections([item('1', 'x', { pinned: true })], folders);
    expect(s.map((x) => x.title)).toEqual(['Pinned', 'Home', 'Work']);
  });
  it('a pinned chat in a folder shows once, under Pinned', () => {
    const s = sections([item('1', 'x', { pinned: true, folder: 'w' })], folders);
    expect(s.flatMap((x) => x.items).length).toBe(1);
    expect(s[0].title).toBe('Pinned');
  });
  it('no pins and no folders: a single untitled list', () => {
    expect(sections([item('1', 'x')], []).map((x) => x.title)).toEqual(['']);
  });
  it('saving a chat keeps its pin and folder', () => {
    const idx = [item('1', 'old', { pinned: true, folder: 'w' }), item('2', 'old')];
    const next = upsertIndex(idx, { id: '1', title: 'new title', updatedAt: 'new', ttl: null });
    expect(next.find((x) => x.id === '1')).toEqual({ id: '1', title: 'new title', updatedAt: 'new', ttl: null, pinned: true, folder: 'w' });
    expect(next).toHaveLength(2);
  });
  it('folder names are trimmed and bounded', () => {
    expect(cleanName('  my   folder  ')).toBe('my folder');
    expect(cleanName('x'.repeat(100)).length).toBe(40);
  });
});

describe('U-manychats', () => {
  /** fold as it was before: every character on its own. The offsets into the original text depend on it.
   *  SA-searchfold added the one-to-one letters (ł ø ı đ ħ ŧ, final sigma) and full-width forms. */
  const SAME: Record<string, string> = { ł: 'l', Ł: 'l', ø: 'o', Ø: 'o', ı: 'i', đ: 'd', Đ: 'd', ħ: 'h', Ħ: 'h', ŧ: 't', Ŧ: 't', ς: 'σ' };
  const slowFold = (s: string) => {
    let out = '';
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (SAME[ch]) { out += SAME[ch]; continue; }
      if (c >= 0xff01 && c <= 0xff5e) { out += String.fromCharCode(c - 0xfee0).toLowerCase(); continue; }
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const f = (base.length === 1 ? base : ch).toLowerCase();
      out += f.length === ch.length ? (SAME[f] ?? f) : ch;
    }
    return out;
  };
  it('the faster fold gives the same text for every character and keeps the length', () => {
    for (let from = 0; from < 0x20000; from += 0x400) {
      let s = '';
      for (let c = from; c < from + 0x400; c++) if (c < 0xd800 || c > 0xdfff) s += String.fromCodePoint(c) + 'A';
      const f = fold(s);
      if (f !== slowFold(s) || f.length !== s.length) throw new Error(`differs in block ${from.toString(16)}`);
    }
    expect(fold('R\u00c9SUM\u00c9 \ud83d\ude00 \ud800 e\u0301')).toBe(slowFold('R\u00c9SUM\u00c9 \ud83d\ude00 \ud800 e\u0301'));
  });
  const now = new Date(2026, 11, 21, 0, 30); // half past midnight, local time
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
  it('groups by calendar day on this device, not by 24 hours', () => {
    expect(dateGroup(at(2026, 12, 21, 0), now)).toBe('Today');
    expect(dateGroup(at(2026, 12, 20, 23), now)).toBe('Yesterday');
    expect(dateGroup(at(2026, 12, 19), now)).toBe('Previous 7 days');
    expect(dateGroup(at(2026, 12, 14), now)).toBe('Previous 7 days');
    expect(dateGroup(at(2026, 12, 13), now)).toBe('Previous 30 days');
    expect(dateGroup(at(2026, 11, 20), now)).toBe('November 2026');
    expect(dateGroup(at(2027, 1, 2), now)).toBe('Today'); // another device's clock runs ahead
    expect(dateGroup('not a date', now)).toBe('Older');
  });
  it('a heading only where a new group starts, and none when all chats are in one', () => {
    const i = (iso: string) => ({ updatedAt: iso });
    expect(dateHeads([i(at(2026, 12, 21, 0)), i(at(2026, 12, 20)), i(at(2026, 12, 20, 8)), i(at(2026, 12, 18))], now)).toEqual(['Today', 'Yesterday', undefined, 'Previous 7 days']);
    expect(dateHeads([i(at(2026, 12, 20)), i(at(2026, 12, 20, 8))], now)).toEqual([undefined, undefined]);
  });
});
