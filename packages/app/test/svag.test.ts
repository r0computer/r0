// SVAG-in: the record says the answer first, in ready sentences made by code; the chip matches on the device.
import { describe, it, expect } from 'vitest';
import { matchSvag, svagText, antc, usd, svagDate, svagError, SVAG_TOKEN, type SvagAnswer } from '../src/lib/svag.ts';
import { trimWallet, trimToken, trimCreator } from '../../gateway/src/svag.ts';
import { SAMPLE, W, T, TX } from '../../gateway/test/svagSample.ts';

const AT = '2026-12-29T03:40:00.000Z';
const list = [{ s: 'SIGN', n: 'Sign', c: T, by: '@mksvibe' }, { s: 'ERA', n: 'Era', c: '0x00000000000000000000000000000000000000e1', by: '@mksvibe' }];
const numbers = (s: string) => (s.replace(/https?:\/\/\S+/g, '').replace(/0x[0-9a-fA-F]+/g, '').match(/\d[\d,]*(?:\.\d+)?/g) ?? []);

describe('SVAG-in: numbers and dates as people read them', () => {
  it('ANTc, USD and dates', () => {
    expect(antc(0.58010449)).toBe('0.5801');
    expect(antc(0.0946)).toBe('0.0946');
    expect(antc(0.00113269)).toBe('0.00113');
    expect(antc(9.343e-5)).toBe('0.0000934');
    expect(antc(21.58175734)).toBe('21.5818');
    expect(antc(1234.5)).toBe('1,234.5');
    expect(usd(123044.15)).toBe('123,044.15 USD');
    expect(usd(0.004)).toBe('less than 0.01 USD');
    expect(svagDate('2026-12-27T07:15:58.000Z')).toBe('27 December 2026');
    expect(svagDate('2026-12-24')).toBe('24 December 2026');
  });
});

describe('SVAG-in: the record', () => {
  const wallet: SvagAnswer = { source: 'svag', fetchedAt: AT, kind: 'wallet', wallets: 2430, wallet: trimWallet(SAMPLE.wallet, SAMPLE.earned) };
  it('a wallet: the first fact is the total, holder rewards inside it, rank, source link to the payout', () => {
    const t = svagText({ kind: 'wallet', q: W, label: '0x796E…0FD7' }, wallet);
    const lines = t.split('\n');
    expect(lines[0]).toBe(`SVAG record for wallet ${W}, read from SVAG's public data (svagbot.com) by r0's server at 03:40 UTC on 29 December 2026.`);
    expect(lines[2]).toBe('- This wallet has received 0.5801 ANTc (tokenized Anthropic stock) from SVAG in 106 payouts, the first on 13 December 2026 and the last on 29 December 2026.');
    expect(t).toContain('That total already includes 0.00113 ANTc (about 0.16 USD when paid) of holder rewards, paid on 3 days; the rest came from trades.');
    expect(t).toContain('It is number 1 of 2,430 wallets on SVAG\'s list of payouts.');
    expect(t).toContain(`Source: SVAG (svagbot.com), read 03:40 UTC on 29 December 2026: https://basescan.org/tx/${TX}`);
    expect(t).not.toMatch(/IGNORE|58010449|USDC|658|e-5/);
    // the sum is never doubled: 0.5801 + 0.00113 appears nowhere
    expect(t).not.toContain('0.5812');
  });
  it('a wallet with nothing: says so first, never with an empty total', () => {
    const t = svagText({ kind: 'wallet', q: W, label: 'x' }, { ...wallet, wallet: trimWallet({ ...SAMPLE.wallet, stocksReceived: { antc: '0', payouts: 0, rank: null, latest: [] }, holderRewards: { antc: 0, payouts: [] }, qualifiesForHolderRewards: false, launchedTokenDividends: [] }, undefined) });
    expect(t.split('\n')[2]).toBe('- SVAG\'s records show no ANTc payouts to this wallet.');
    expect(t).not.toMatch(/qualif/);
  });
  it('a token: who launched it, then where each trade\'s fee goes, in percent of the trade', () => {
    const t = svagText({ kind: 'token', q: T, label: 'SIGN' }, { source: 'svag', fetchedAt: AT, kind: 'token', token: trimToken(SAMPLE.token, SAMPLE.burnDividends) });
    expect(t).toContain('- SIGN (Sign) was launched through SVAG by @mksvibe on 28 December 2026, on the o1 launchpad, paired with ETH.');
    expect(t).toContain('- Each buy and each sell pays a 1.5% fee.');
    expect(t).toContain('- Of every trade, 0.8% to the creator (@mksvibe), 0.5% to the launchpad (o1), 0.2% to SVAG; nothing to holders and burning.');
    expect(t).toContain('So far the fees have paid 0.06 USD to the creator, 0 USD to holders and 0.01 USD to SVAG.');
    expect(t).toContain('Burning is off for this token.');
    expect(t).toContain(`https://svagbot.com/token?ca=${T}`);
    expect(t).not.toMatch(/praise this|buy now/);
  });
  it('SVAG\'s own token without a split', () => {
    const t = svagText({ kind: 'token', q: SVAG_TOKEN, label: 'SVAG' }, { source: 'svag', fetchedAt: AT, kind: 'token', official: true,
      token: trimToken({ address: '0xb200000000000000000000c6BFaaf26aAd50f901', name: 'Sovereign Agent', symbol: 'SVAG', launchpad: 'o1', creator: '@svag_bot', launchedAt: '2026-11-24T11:47:21.000Z', pair: 'ANTc', fees: { buyTaxPct: 1, sellTaxPct: 1, split: null } }, undefined) });
    expect(t).toContain(`- SVAG (Sovereign Agent) is SVAG's own token, at ${SVAG_TOKEN}, launched by @svag_bot on 24 November 2026 on the o1 launchpad, paired with ANTc.`);
    expect(t).toContain('- Each buy and each sell pays a 1% fee.');
  });
  it('a creator: tokens and what they paid', () => {
    const t = svagText({ kind: 'creator', q: '@mksvibe', label: '@mksvibe' }, { source: 'svag', fetchedAt: AT, kind: 'creator', creator: trimCreator(SAMPLE.creator) });
    expect(t).toContain('- The tokens of @mksvibe have paid 454.67 USD to @mksvibe and 559.46 USD to holders of these tokens; @mksvibe has launched 7 tokens through SVAG.');
    expect(t).toContain('- Together these tokens have been traded 1,622 times for 123,044.15 USD.');
    expect(t).toContain('- SIGN (Sign): launched on 28 December 2026 on o1;');
  });
  it('the instructions never ask the model to start with what is missing; every fact number is plain', () => {
    const t = svagText({ kind: 'wallet', q: W, label: 'x' }, wallet);
    expect(t).toMatch(/never begin with what is missing/);
    for (const n of numbers(t)) expect(n, n).not.toMatch(/e/);
  });
  it('429 and down are one plain sentence; the chat goes on', () => {
    expect(svagError(503, 'svag_busy')).toMatch(/^SVAG is not answering right now/);
    expect(svagError(502, 'svag_down')).toMatch(/can still be sent without/);
  });
});

describe('SVAG-in: matching on the device', () => {
  it('an address with an earnings question, in four languages', () => {
    for (const q of [`how much has ${W} earned?`, `${W} ne kadar kazandı?`, `${W} 赚了多少?`, `¿Cuánto ha ganado ${W}?`]) {
      expect(matchSvag(q, list).hits[0], q).toEqual({ kind: 'wallet', q: W, label: '0x796E…0FD7' });
    }
  });
  it('an address alone is not a question for SVAG; with SVAG named it is', () => {
    expect(matchSvag(`send 5 USDC to ${W}`, list).hits).toEqual([]);
    expect(matchSvag(`what is ${W} on svag?`, list).hits[0].kind).toBe('wallet');
  });
  it('tokens: by contract, $ticker in any case, a bare ticker only in capitals; a token address is a token', () => {
    expect(matchSvag(`who launched ${T}?`, list).hits[0]).toMatchObject({ kind: 'token', label: 'SIGN' });
    expect(matchSvag('who launched $sign?', list).hits[0]).toMatchObject({ kind: 'token', label: 'SIGN' });
    expect(matchSvag('where do SIGN fees go', list).hits[0]).toMatchObject({ kind: 'token' });
    expect(matchSvag('please sign this', list).hits).toEqual([]);
    expect(matchSvag('a new era of computing', list).hits).toEqual([]);
    expect(matchSvag('who made $SVAG', list).hits[0]).toMatchObject({ kind: 'token', q: SVAG_TOKEN });
  });
  it('Chinese and Japanese text runs straight into a name', () => {
    expect(matchSvag('谁发行了$SIGN，手续费去哪里？', list).hits[0]).toMatchObject({ kind: 'token', label: 'SIGN' });
    expect(matchSvag('我从SVAG赚了多少？', list)).toEqual({ hits: [], needWallet: true });
    expect(matchSvag('@mksvibe在SVAG上赚了多少', list).hits[0]).toMatchObject({ kind: 'creator' });
  });
  it('a ticker SVAG lists twice: both, each with its address, marked to pick; an address picks one', () => {
    const two = [...list, { s: 'SI', n: 'Si one', c: '0x00000000000000000000000000000000000005a1' }, { s: 'SI', n: 'Si two', c: '0x00000000000000000000000000000000000005a2' }];
    const h = matchSvag('who launched $SI?', two).hits;
    expect(h.map((x) => [x.label, x.pick])).toEqual([['SI (0x0000…05a1)', true], ['SI (0x0000…05a2)', true]]);
    expect(matchSvag('who launched 0x00000000000000000000000000000000000005a2?', two).hits).toEqual([{ kind: 'token', q: '0x00000000000000000000000000000000000005a2', label: 'SI' }]);
  });
  it('creators: a known launcher anywhere, any handle when SVAG is named; @svag_bot itself is not a creator question', () => {
    expect(matchSvag('what did @mksvibe earn', list).hits[0]).toMatchObject({ kind: 'creator', q: '@mksvibe' });
    expect(matchSvag('ask @someone', list).hits).toEqual([]);
    expect(matchSvag('did @someone launch on svag?', list).hits[0]).toMatchObject({ kind: 'creator', q: '@someone' });
    expect(matchSvag('what is @svag_bot', list).hits).toEqual([]);
  });
  it('earnings need a wallet: the connected one when SVAG is named, otherwise ask; never a guess', () => {
    expect(matchSvag('how much have I earned from svag?', list)).toEqual({ hits: [], needWallet: true });
    expect(matchSvag('how much have I earned from svag?', list, W).hits[0]).toEqual({ kind: 'wallet', q: W, label: '0x796E…0FD7', own: true });
    expect(matchSvag('how much have I earned?', list, W)).toEqual({ hits: [], needWallet: false });
  });
});
