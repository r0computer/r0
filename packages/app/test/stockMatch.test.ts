// K1-chat: stocks named in a message, matched on the device against keldrin's list.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { matchStocks, nameCore, stockRule, type StockToken } from '../src/lib/stockMatch.ts';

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
  it('K1-fix: the token in any case and with endings, in any language', () => {
    for (const t of ['amdc fiyatı ne?', 'AMDC', 'amdc price?', 'is amdc real?', "amdc'nin fiyatı", 'AMDC’Yİ al', 'Amdc', 'amdcnin fiyatı', 'amdcye bak', 'AMDc株価', 'что с amdc?'])
      expect(matchStocks(t, L).map((h) => [h.symbol, h.via]), t).toEqual([['AMDc', 'token']]);
    expect(syms('nvdac')).toEqual(['NVDAc']);
    expect(matchStocks('nvdac', L)[0].via).toBe('token');
    expect(syms('amdcx or xamdc or amdc2')).toEqual([]); // inside longer words
  });
  it('K1-fix: symbols that are ordinary words, or one or two letters, count only as written', () => {
    const W = [...L, { s: 'DISc', c: '0xb200000000000000000000000000000000000d15', n: 'The Walt Disney Company' }, { s: 'FUNc', c: '0xb200000000000000000000000000000000000f00', n: 'Cedar Fair' }, { s: 'PLc', c: '0xb200000000000000000000000000000000000b1c', n: 'Planet Labs PBC' }];
    const w = (t: string) => matchStocks(t, W).map((h) => h.symbol);
    expect(w('a scratched disc')).toEqual([]);
    expect(w('fn func() {}')).toEqual([]);
    expect(w('a PLC or plc')).toEqual([]);
    expect(w('ac power, aic')).toEqual([]);
    expect(w('DISc and FUNc and PLc')).toEqual(['DISc', 'FUNc']);
    expect(w('is DISc real?')).toEqual(['DISc']);
  });
  it('K1-fix: the plain stock name offers the check but is not taken for the token', () => {
    for (const t of ['amd hissesi', 'amd hissesi ne kadar', 'nvidia stock price', 'apple aktie', 'shares of nvidia', "amd'nin hisse fiyatı", 'nvidia株価'])
      expect(matchStocks(t, L).map((h) => h.via), t).toEqual(['stock']);
    expect(matchStocks('AMD up today?', L)[0].via).toBe('stock');
    expect(matchStocks('AMD (AMDc)', L).map((h) => h.via)).toEqual(['token']);
    expect(syms('the apple price at the market')).toEqual(['AAPLc']); // lower-case name next to "price"
    expect(syms('all stocks fell')).toEqual([]); // ALLc's base is an ordinary word
    expect(syms('can stock')).toEqual([]);
  });
  it('the rule inside the request names only the symbols, and nothing when none', () => {
    expect(stockRule([])).toBeUndefined();
    const r = stockRule(matchStocks('amdc fiyatı ne?', L))!;
    expect(r).toMatch(/names AMDc, a tokenized stock on Base/);
    expect(r).toMatch(/not a company, a product or a chip/);
    expect(r).toMatch(/say in your first sentence that you have no live price/);
    expect(r).toMatch(/language of the user's message/);
    expect(r).not.toMatch(/tap "|above the message box|0x/);
    const s = stockRule(matchStocks('nvidia stock price', L))!;
    expect(s).toMatch(/share of NVIDIA \(a tokenized version, NVDAc, trades on Base\)/);
    expect(s).not.toMatch(/names NVDAc, a tokenized/);
  });

  // K1-wen: keldrin's real list (569 verified tickers on Base, 2026-12-23). "wen token" offered Wendy's stock.
  const REAL: StockToken[] = JSON.parse(readFileSync(new URL('./fixtures/keldrin-list-2026-12-23.json', import.meta.url), 'utf8')).tokens;
  const real = (t: string) => matchStocks(t, REAL, 3).map((h) => h.symbol);
  it('K1-wen: crypto talk offers no stock check, against the real list', () => {
    expect(REAL.length).toBeGreaterThan(500);
    for (const t of ['wen token', 'wen token?', 'WEN TOKEN', 'Wen token on base', 'wen moon', 'wen lambo ser', 'when token', '$WEN', '$wen pump',
      'gm', 'gm ser, wen airdrop', 'buy now', 'BUY NOW', 'all in', 'ALL IN on it', 'it is so low', 'big pump soon', 'to the moon', 'Moon soon',
      'on base', 'ON BASE', 'is it safe', 'so what', 'low cap gems', 'BIG news', 'open the app', 'wen stock', 'WEN stock',
      'tron price', 'Tron token', '$TRON', 'qnt token', '$QNT', 'usde yield', '$USDE', 'purr on hyperliquid', 'vvv token', 'comp token', 'cake token', 'eth price', 'sol price',
      'Target price for ETH?', 'Strategy for 2027?', 'Block time on Base', 'Toast to that', 'Snap a photo', 'Root cause', 'Visa for Japan', 'Oracle price feed', 'Celsius degrees',
      'game token', 'echo chamber', 'real yield', 'play to earn', 'run it', 'fun token', 'love it', 'path to 1m', 'next week', 'you up?', 'path token', 'pump it'])
      expect(real(t), t).toEqual([]);
  });
  it('K1-wen: stocks still found in the real list: capitals, $, share words, symbols, names', () => {
    expect(real('is AMD up today?')).toEqual(['AMDc']);
    expect(real('NVDA vs AAPL')).toEqual(['NVDAc', 'AAPLc']);
    expect(real('amd hissesi')).toEqual(['AMDc']);
    expect(real('nvda stock')).toEqual(['NVDAc']);
    expect(real('shares of tsla')).toEqual(['TSLAc']);
    expect(real('$NOW earnings')).toEqual(['NOWc']); // a cashtag of an ordinary word still counts
    expect(real('WENc')).toEqual(['WENc']);
    expect(real('is wenc real?')).toEqual(['WENc']);
    expect(real("Wendy's results")).toEqual(['WENc']);
    expect(real('Target stock')).toEqual(['TGTc']);
    expect(real('Tron hissesi')).toEqual(['TRONc']);
    expect(real('ServiceNow and Nvidia')).toEqual(['NOWc', 'NVDAc']);
  });
  it('K1-wen: a bare lower-case ticker needs a share word, not "token" or "price"', () => {
    expect(real('amd token')).toEqual([]);
    expect(real('nvda price')).toEqual([]);
    expect(real('AMD token')).toEqual(['AMDc']); // in capitals it is a ticker
    expect(real('nvidia price')).toEqual(['NVDAc']); // a company name keeps the wider list
  });
});

describe('KELD-fix: a share named in a message about the token is the token', () => {
  const K = [...L, { s: 'TSLAc', c: '0xb200000000000000000000000000000000000a55', n: 'Tesla, Inc.' }, { s: 'COINc', c: '0xb200000000000000000000000000000000000a66', n: 'Coinbase Global, Inc.' }];
  const via = (t: string) => matchStocks(t, K).map((h) => `${h.symbol}:${h.via}`);
  it('ticker or name next to token words asks (via token)', () => {
    expect(via('Is tokenized TSLA on Base real? Who issues it and what are the terms?')).toEqual(['TSLAc:token']);
    expect(via('who is the issuer of Tesla on Base')).toEqual(['TSLAc:token']);
    expect(via('NVDA token contract address')).toEqual(['NVDAc:token']);
    expect(via('is the onchain AMD real')).toEqual(['AMDc:token']);
    expect(via('TSLA hissesinin tokenize versiyonu gercek mi')).toEqual(['TSLAc:token']);
    expect(via('Wer ist der Emittent von TSLA?')).toEqual(['TSLAc:token']);
    expect(via('TSLA токен')).toEqual(['TSLAc:token']);
  });
  it('share questions stay the share', () => {
    expect(via('tesla stock price')).toEqual(['TSLAc:stock']);
    expect(via('Tesla stock price today')).toEqual(['TSLAc:stock']);
    expect(via('is AMD up today?')).toEqual(['AMDc:stock']);
    expect(via('COIN stock price on Coinbase')).toEqual(['COINc:token']); // the app's own word upgrades
    expect(via('COIN stock price')).toEqual(['COINc:stock']);
    expect(via('Tesla price on the NYSE')).toEqual(['TSLAc:stock']);
  });
});

describe('KELD-fix: no issuer, terms or supply from memory', () => {
  const h = { symbol: 'TSLAc', contract: '0x', name: 'Tesla, Inc.', via: 'token' as const };
  it('the rule covers issuer, terms, backing, rights, redemption, supply and address', () => {
    const r = stockRule([h])!;
    for (const w of ['who issues it', 'its terms', 'backing', 'rights of holders', 'redemption', 'supply', 'contract address', 'do not name possible issuers', 'unknown without a checked record']) expect(r, w).toContain(w);
    expect(r).not.toMatch(/from Coinbase|one share/); // r0 does not state an issuer or a ratio either
  });
  it('a tokenized stock that is not on the list gets the rule too', async () => {
    const { speaksOfTokenizedStock } = await import('../src/lib/stockMatch.ts');
    expect(speaksOfTokenizedStock('is tokenized SpaceX on base real?')).toBe(true);
    expect(speaksOfTokenizedStock('SpaceX stock tokens on Base')).toBe(true);
    expect(speaksOfTokenizedStock('what is a token in an LLM')).toBe(false);
    expect(speaksOfTokenizedStock('tesla stock price')).toBe(false);
    expect(stockRule([], false)).toBeUndefined();
    const r = stockRule([], true)!;
    expect(r).toContain('not on the list of identity-verified tokenized stocks');
    expect(r).toContain('unknown without a checked record');
  });
});
