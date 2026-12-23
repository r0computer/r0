import { describe, it, expect } from 'vitest';
import { parseOrder, finish } from '../src/lib/tradeOrder.ts';
import { resolvePart, getQuote, NETS } from '../src/lib/swap.ts';

const stocks = (w: string) => (/^(nvdac?|amdc?)$/i.test(w) ? { symbol: w.toUpperCase().replace(/C$/, '') + 'c', contract: '0x' + '1'.repeat(40) } : undefined);
const order = (t: string, n: 'base' | 'base-sepolia' = 'base') => parseOrder(t, n, stocks);
const intent = (t: string, n: 'base' | 'base-sepolia' = 'base') => { const o = order(t, n); if (o?.kind !== 'order') throw new Error(`${t}: ${JSON.stringify(o, (_, v) => typeof v === 'bigint' ? String(v) : v)}`); return o.intent; };

describe('W-trade-chat: typed orders', () => {
  it('reads the owner examples into a full order', () => {
    expect(intent('buy 100 usd of eth')).toMatchObject({ pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n });
    expect(order('buy 100 usd of eth')).toMatchObject({ note: 'Dollars are paid in USDC.' });
    expect(intent('swap 0.1 eth to usdc')).toMatchObject({ pay: 'ETH', receive: 'USDC', amountIn: 10n ** 17n });
    expect(intent('100 dolarlik eth al')).toMatchObject({ pay: 'USDC', receive: 'ETH', amount: '100' });
    expect(intent('100 dolarlık eth al')).toMatchObject({ pay: 'USDC', receive: 'ETH' });
  });
  it('reads many ways of writing the same order', () => {
    for (const t of ['buy $100 of eth', 'buy $100 eth', 'buy eth with 100 usdc', 'buy eth for $100', 'Please buy ETH with 100 USDC.', 'buy 100 usdc worth of eth', 'swap 100 usdc to eth', 'convert 100 USDC into ETH', 'trade $100 for eth', 'i want to buy 100 dollars of eth', '100 usdc ile eth al', "100 usdc'lik eth al", "100 usdc'yi eth'ye cevir", 'buy eth with 100 usdc please'])
      expect(intent(t), t).toMatchObject({ pay: 'USDC', receive: 'ETH', amountIn: 100_000_000n });
  });
  it('takes a part of the balance and reads it on the device', async () => {
    const i = intent('sell half my usdc for eth');
    expect(i).toMatchObject({ pay: 'USDC', receive: 'ETH', amountIn: 0n, part: { num: 1, den: 2 } });
    for (const t of ["usdc'min yarisini eth'ye sat", 'swap 50% of my usdc to eth', 'sell half of my usdc to eth']) { const x = intent(t); expect(x.pay, t).toBe('USDC'); expect(x.part!.num / x.part!.den, t).toBe(0.5); }
    const read = async () => [{ result: '0x' + (7_000_001n).toString(16) }];
    const r = await resolvePart(read as any, i, '0x' + 'a'.repeat(40));
    expect(r).toMatchObject({ amountIn: 3_500_000n, amount: '3.5', partOf: 'half of your USDC' });
    expect(r.part).toBeUndefined();
    await expect(resolvePart(async () => [{ result: '0x0' }], i, '0x' + 'a'.repeat(40))).rejects.toThrow(/no USDC/);
    await expect(resolvePart(read as any, i)).rejects.toThrow(/Connect a wallet/);
    await expect(getQuote(read as any, i)).rejects.toThrow(/resolvePart/);
  });
  it('never takes all of the ETH', () => {
    expect(order('sell all my eth for usdc')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/network fee/) });
    expect(intent('sell all my usdc for eth').part).toEqual({ num: 1, den: 1, label: 'all' });
  });
  it('asks only for what is missing', () => {
    expect(order('sell half my usdc')).toMatchObject({ kind: 'ask', missing: ['receive'], question: 'Sell half of your USDC for which token?' });
    expect(order('sell 0.1 eth')).toMatchObject({ kind: 'ask', missing: ['receive'] });
    expect(order('0.1 eth sat')).toMatchObject({ kind: 'ask', missing: ['receive'], draft: { pay: 'ETH', amount: '0.1' } });
    expect(order('buy eth')).toMatchObject({ kind: 'ask', missing: ['pay', 'amount'] });
    expect(order('eth al')).toMatchObject({ kind: 'ask', missing: ['pay', 'amount'] });
    expect(order('swap usdc to eth')).toMatchObject({ kind: 'ask', missing: ['amount'], question: 'How much USDC do you want to pay for ETH?' });
    const a = order('sell half my usdc');
    if (a?.kind !== 'ask') throw 0;
    expect(finish({ ...a.draft, receive: 'ETH' })).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'ETH' } });
    const b = order('buy eth');
    if (b?.kind !== 'ask') throw 0;
    expect(finish({ ...b.draft, pay: 'USDC', amount: '25' })).toMatchObject({ kind: 'order', intent: { amountIn: 25_000_000n } });
    expect(finish({ ...b.draft, pay: 'USDC', amount: '1,000' })).toMatchObject({ kind: 'refuse' });
    expect(finish({ ...b.draft, pay: 'ETH', amount: '1' })).toMatchObject({ kind: 'refuse', text: 'Pick two different tokens.' });
  });
  it('questions and ordinary messages never open a card', () => {
    for (const t of ['should i buy eth?', 'how do i buy eth?', 'how do i buy eth', 'should i buy 100 usd of eth', 'is it a good time to buy eth', 'can you buy 100 usd of eth?', 'buy eth?', 'what if I sell half my usdc', 'eth alayim mi', 'eth al mi', 'eth alsam mı?', 'trade secrets for dummies', 'sell it', 'sell me on this idea', 'get started', 'buy pepe', 'change the title to something better', 'convert this pdf to text', 'swap the order of these two lines', 'kalemi al', 'buy groceries', 'I bought 100 usd of eth yesterday', 'why did eth go up', 'turn off the lights'])
      expect(order(t), t).toBeUndefined();
  });
  it('never guesses a token: look-alikes ask with the address, unknown tokens are refused', () => {
    const p = order('swap 5 USDC to AER0');
    expect(p).toMatchObject({ kind: 'pick', slot: 'receive', options: [{ symbol: 'AERO', address: NETS.base.tokens.AERO.address }] });
    if (p?.kind !== 'pick') throw 0;
    expect(finish({ ...p.draft, receive: 'AERO' })).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'AERO', amountIn: 5_000_000n } });
    expect(order('swap 5 USDC to USDbC')).toMatchObject({ kind: 'pick', options: [{ symbol: 'USDC' }] });
    expect(order('swap 5 USDC to АERO')).toMatchObject({ kind: 'pick', options: [{ symbol: 'AERO' }] }); // Cyrillic A
    expect(order('buy btc with 100 usdc')).toMatchObject({ kind: 'pick', options: [{ symbol: 'cbBTC', address: NETS.base.tokens.cbBTC.address }] });
    expect(order('swap 5 usdc to weth')).toMatchObject({ kind: 'pick', options: [{ symbol: 'ETH', address: 'native ETH' }] });
    expect(order('swap 5 usdc to pepe')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/not on r0's list/) });
    expect(order('100 tl ile eth al')).toMatchObject({ kind: 'refuse' });
    // test network: only ETH and USDC
    expect(order('swap 5 usdc to cbBTC', 'base-sepolia')).toMatchObject({ kind: 'refuse' });
    expect(order('swap 5 usdc to eth', 'base-sepolia')).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'ETH' } });
    expect((order('swap 5 usdc to eth', 'base-sepolia') as any).intent.net).toBeUndefined();
  });
  it('tokenized stocks: checks only, no card', () => {
    for (const t of ['swap 0.1 eth to NVDAc', 'buy nvdac with 100 usdc', 'buy 100 usd of amdc', 'sell 2 nvdac', '100 dolarlik nvdac al', 'buy nvda'])
      expect(order(t), t).toMatchObject({ kind: 'stock', text: expect.stringMatching(/buying or selling tokenized stocks here is off/) });
  });
  it('amounts of what is bought are exact amounts out, never turned into a payment (W-trade-out)', () => {
    expect(order('buy 0.1 eth')).toMatchObject({ kind: 'ask', missing: ['pay'], question: 'Buy 0.1 ETH: pay with which token?' });
    expect(intent('buy 0.1 eth with usdc')).toMatchObject({ pay: 'USDC', receive: 'ETH', amountIn: 0n, out: 10n ** 17n });
    expect(order('0.1 eth al')).toMatchObject({ kind: 'ask', missing: ['pay'] });
    expect(order('swap 1,000 usdc to eth')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/without the comma/) });
    expect(order('swap 0.0000001 usdc to eth')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/decimals/) });
    expect(order('swap 0 usdc to eth')).toMatchObject({ kind: 'refuse' });
  });
});

describe('simulation reasons', () => {
  it('shows a node error given as an object as text', async () => {
    const { simulatePlan, buildPlan } = await import('../src/lib/swap.ts');
    const q: any = { intent: { pay: 'USDC', receive: 'ETH', amount: '5', amountIn: 5_000_000n, net: 'base' }, fee: 500, amountOut: 10n ** 15n, gasUnits: 1n, at: '', allowance: 0n };
    const me = '0x' + 'a'.repeat(40), plan = buildPlan(q, me, 50);
    for (const error of [{ message: 'execution reverted: STF' }, 'execution reverted: STF']) {
      const r = await simulatePlan(async () => [{ result: [{ status: '0x1', logs: [] }, { status: '0x0', error, logs: [] }] }], q, plan, me);
      expect(r).toEqual({ ok: false, why: expect.stringMatching(/step 2 .* would fail: execution reverted: STF$/) });
    }
  });
});
it('reads an arrow between the tokens', () => {
  expect(parseOrder('swap 5 usdc \u2192 eth', 'base')).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'ETH' } });
  expect(parseOrder('swap 5 usdc -> eth', 'base')).toMatchObject({ kind: 'order' });
});
it('the cheap pre-check lets every order through and skips ordinary messages', async () => {
  const { mayBeOrder } = await import('../src/lib/orderCheck.ts');
  for (const t of ['buy 100 usd of eth', '100 dolarlik eth al', "100 usdc'yi eth'ye cevir", 'sell half my usdc', 'swap 5 usdc -> eth']) expect(mayBeOrder(t), t).toBe(true);
  for (const t of ['nvdac?', 'What is the price of NVDA right now? One sentence.', 'hello']) expect(mayBeOrder(t), t).toBe(false);
});
