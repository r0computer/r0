// K1-chat: stocks named in a message, matched on the device against keldrin's list.
import { describe, it, expect } from 'vitest';
import { matchStocks, nameCore, stockRule } from '../src/lib/stockMatch.ts';

const L = [
  { s: 'NVDAc', c: '0xb20000000000000000000078ee7ce2fE4908108C', n: 'NVIDIA Corporation' },
  { s: 'AMDc', c: '0xb200000000000000000000000000000000000a4d', n: 'Advanced Micro Devices, Inc.' },
  { s: 'AAPLc', c: '0xb200000000000000000000000000000000000aa1', n: 'Apple Inc.' },
  { s: 'AIc', c: '0xb200000000000000000000000000000000000a11', n: 'C3.ai, Inc.' },
  { s: 'AMZNc', c: '0xb200000000000000000000000000000000000a22', n: 'Amazon.com, Inc.' },
  { s: 'ALLc', c: '0xb200000000000000000000000000000000000a33', n: 'The Allstate Corporation' },
  { s: 'Ac', c: '0xb200000000000000000000000000000000000a44', n: 'Agilent Technologies, Inc.' },
];
const syms = (t: string, max?: number) => matchStocks(t, L, max).map((h) => h.symbol);

describe('K1-chat: stock names in a message', () => {
  it('tickers in capitals, $tickers in any case, keldrin symbols and token addresses', () => {
    expect(syms('is AMD up today?')).toEqual(['AMDc']);
    expect(syms('price of $nvda')).toEqual(['NVDAc']);
    expect(syms('NVDAc vs AAPL')).toEqual(['NVDAc', 'AAPLc']);
    expect(syms('check 0xb20000000000000000000078ee7ce2fe4908108c please')).toEqual(['NVDAc']); // any case
    expect(syms('AMD, NVDA and AAPL', 3)).toEqual(['AMDc', 'NVDAc', 'AAPLc']);
    expect(syms('AMD, NVDA and AAPL')).toEqual(['AMDc', 'NVDAc']); // at most two chips
    expect(syms('AMD then AMD again')).toEqual(['AMDc']);
  });
  it('company names as people write them, but not plain words', () => {
    expect(syms('What about Nvidia and Apple earnings')).toEqual(['NVDAc', 'AAPLc']);
    expect(syms('Amazon results')).toEqual(['AMZNc']);
    expect(syms('Allstate claims')).toEqual(['ALLc']);
    expect(syms('I ate an apple')).toEqual([]);
    expect(syms('pineapple and Applet')).toEqual([]);
  });
  it('common words and acronyms do not match unless written as a ticker', () => {
    expect(syms('how is AI changing chips')).toEqual([]);
    expect(syms('ALL of them, A or B')).toEqual([]);
    expect(syms('amd and nvda in lower case')).toEqual([]);
    expect(syms('buy $AI or AIc')).toEqual(['AIc']);
    expect(syms('C3.ai results')).toEqual(['AIc']);
    expect(syms('')).toEqual([]);
    expect(matchStocks('AMD', [])).toEqual([]);
  });
  it('name cores', () => {
    expect(nameCore('NVIDIA Corporation')).toBe('NVIDIA');
    expect(nameCore('Advanced Micro Devices, Inc.')).toBe('Advanced Micro Devices');
    expect(nameCore('Amazon.com, Inc.')).toBe('Amazon');
    expect(nameCore('The Allstate Corporation')).toBe('Allstate');
    expect(nameCore('Anthropic, PBC')).toBe('Anthropic');
  });
  it('the rule inside the request names only the symbols, and nothing when none', () => {
    expect(stockRule([])).toBeUndefined();
    const r = stockRule(matchStocks('AMD and NVDA', L))!;
    expect(r).toMatch(/names a tokenized stock \(AMDc and NVDAc\)/);
    expect(r).toMatch(/Do not state or guess its current price/);
    expect(r).toMatch(/tap "Check AMDc with keldrin"/);
    expect(r).not.toMatch(/0x/);
  });
});
