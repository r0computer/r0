// K1-fix: the stock check offered at send time and under an answer.
import { describe, it, expect, beforeEach } from 'vitest';
import { stockMode, setStockMode, missingRecords, isRecord, recordName } from '../src/lib/stockAuto.ts';
import { matchStocks } from '../src/lib/stockMatch.ts';
import { stockText } from '../src/lib/stockCheck.ts';

const L = [
  { s: 'AMDc', c: '0xb200000000000000000000000000000000000a4d', n: 'Advanced Micro Devices, Inc.' },
  { s: 'NVDAc', c: '0xb20000000000000000000078ee7ce2fE4908108C', n: 'NVIDIA Corporation' },
];

describe('K1-fix: stock check before sending', () => {
  const m = new Map<string, string>();
  beforeEach(() => { m.clear(); (globalThis as any).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) }; });
  it('asks by default; Always and Never are kept on this device and removed by a panic wipe (r0- key)', () => {
    expect(stockMode()).toBe('ask');
    setStockMode('always'); expect(stockMode()).toBe('always');
    expect([...m.keys()].every((k) => k.startsWith('r0-'))).toBe(true);
    setStockMode('off'); expect(stockMode()).toBe('off');
    setStockMode('ask'); expect(stockMode()).toBe('ask'); expect(m.size).toBe(0);
    localStorage.setItem('r0-stocks-auto', 'nonsense'); expect(stockMode()).toBe('ask');
  });
  it('a token named as a token is checked; a plain stock name only under the answer', () => {
    const hits = matchStocks('amdc fiyatı ne? and nvidia stock price', L);
    expect(missingRecords(hits, [], true).map((h) => h.symbol)).toEqual(['AMDc']);
    expect(missingRecords(hits, [], false).map((h) => h.symbol)).toEqual(['AMDc', 'NVDAc']);
    expect(missingRecords(hits, [{ name: recordName('AMDc') }], true)).toEqual([]);
    expect(missingRecords(hits, [{ name: 'notes.txt' }], true).length).toBe(1);
  });
  it('a record is known by its name and its first words, not by its name alone', () => {
    const rec = stockText('AMDc', { source: 'keldrin', fetchedAt: '2026-12-23T16:00:00Z', resolved: { symbol: 'AMDc' }, check: { checks: [] } });
    expect(isRecord({ name: 'stock AMDc', text: rec })).toBe(true);
    expect(isRecord({ name: 'stock AMDc', text: 'my own notes' })).toBe(false);
    expect(isRecord({ name: 'AMDc.txt', text: rec })).toBe(false);
  });
  it('price questions: price first with source and time, NAV before the DEX price, two notes, the user\'s language', () => {
    const rec = stockText('AMDc', { source: 'keldrin', fetchedAt: '2026-12-23T16:00:00Z', resolved: { symbol: 'AMDc' }, check: { checks: [] } });
    expect(rec).toMatch(/first line is the price with its source and time/);
    expect(rec).toMatch(/NAV when it gives a fresh one, otherwise the DEX price/);
    expect(rec).toMatch(/at most two short notes/);
    expect(rec).toMatch(/language of the user's message/);
  });
});
