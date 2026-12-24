// X-402known: the purchase path with a wrong or hostile facilitator. The signed authorization is checked by r0 itself
// (payee, exact amount, time window, shape) before any facilitator call, and a mainnet "settled" must be a transaction
// that used THIS authorization.
import { describe, it, expect } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, parseAbi, parseAbiItem } from 'viem';
import { createPayments, authorizationError, PACKS } from '../src/x402.ts';
import { paidLookup } from '../src/x402Paid.ts';
import { CreditIssuer } from '../src/credits.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url } from '../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

const payTo = '0x' + '11'.repeat(20), from = '0x' + '22'.repeat(20), nonce = '0x' + '33'.repeat(32), TX = '0x' + '44'.repeat(32);
const req = (body: object, headers: Record<string, string> = {}) => ({ method: 'POST', path: '/credits/buy', query: new URLSearchParams('pack=p100'), headers, body: new TextEncoder().encode(JSON.stringify(body)), via: 'direct' as const });

describe('X-402known: r0 checks the signed authorization itself', () => {
  const R = { amount: '100000', payTo };
  const now = Date.parse('2026-12-24T00:00:00Z'), t = now / 1000;
  const ok = { from, to: payTo, value: '100000', validAfter: String(t - 60), validBefore: String(t + 300), nonce };
  it('accepts the exact payment and names every way it can be wrong', () => {
    expect(authorizationError(ok, R, now)).toBeUndefined();
    expect(authorizationError({ ...ok, to: payTo.toUpperCase().replace('0X', '0x') }, R, now)).toBeUndefined(); // case does not matter
    const cases: [object, RegExp][] = [
      [{ ...ok, to: '0x' + '99'.repeat(20) }, /another address/], [{ ...ok, to: undefined }, /another address/],
      [{ ...ok, value: '99999' }, /wrong amount/], [{ ...ok, value: '100001' }, /wrong amount/], [{ ...ok, value: '1e5' }, /wrong amount/], [{ ...ok, value: -1 }, /wrong amount/],
      [{ ...ok, from: 'me' }, /bad payer/], [{ ...ok, nonce: '0x12' }, /bad nonce/],
      [{ ...ok, validBefore: String(t) }, /expired/], [{ ...ok, validAfter: String(t + 600) }, /not valid yet/], [{ ...ok, validBefore: 'later' }, /time window/],
    ];
    for (const [a, re] of cases) expect(authorizationError(a, R, now)).toMatch(re);
    expect(authorizationError(undefined, R, now)).toMatch(/no authorization/);
  });
  it('a payment to someone else, for less, or expired never reaches the facilitator and signs nothing', async () => {
    const issuer = await CreditIssuer.create();
    const calls: string[] = [];
    const fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
      async verify() { calls.push('verify'); return { isValid: true, payer: from } as any; }, async settle() { calls.push('settle'); return { success: true, transaction: TX, network: 'eip155:84532' } as any; } };
    const buy = createPayments(issuer, { payTo, network: 'eip155:84532', facilitator: fac as any }).routes['POST /credits/buy'];
    const body = { requests: (await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes)))).map((p) => b64url(p.request)) };
    const pr = decodePaymentRequiredHeader(((await buy(req(body))) as any).headers['payment-required']);
    const pay = (a: object) => encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: { ...fullAuth(pr.accepts[0]), ...a } }, resource: pr.resource } as any);
    for (const a of [{ to: '0x' + '99'.repeat(20) }, { value: '1' }, { validBefore: '1' }]) {
      const r: any = await buy(req(body, { 'payment-signature': pay(a) }));
      expect(r.status).toBe(402); expect(r.body.error).toMatch(/payment invalid/); expect(r.body.responses).toBeUndefined();
    }
    expect(calls).toEqual([]);
    const good: any = await buy(req(body, { 'payment-signature': pay({}) }));
    expect(good.status).toBe(200); expect(good.headers['cache-control']).toBe('no-store, private'); expect(calls).toEqual(['verify', 'settle']);
  }, 30_000);
});

describe('X-402known: a mainnet settlement must have used this authorization', () => {
  const TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
  const USED = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
  const asset = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const client = (usedNonce: string | undefined, status = 'success', usedAsset = asset) => ({ getTransactionReceipt: async () => ({ status, logs: [
    ...(usedNonce ? [{ address: usedAsset, topics: encodeEventTopics({ abi: [USED], eventName: 'AuthorizationUsed', args: { authorizer: from as any, nonce: usedNonce as any } }), data: '0x' }] : []),
    { address: asset, topics: encodeEventTopics({ abi: TRANSFER, eventName: 'Transfer', args: { from: from as any, to: payTo as any } }), data: encodeAbiParameters([{ type: 'uint256' }], [100000n]) }] }) });
  const q = { from, nonce, asset, payTo, amount: '100000' };
  it('the same wallet\'s older payment (another nonce) does not confirm a new purchase', async () => {
    expect(await paidLookup('', client(nonce)).confirm!(TX, q)).toBe(true);
    expect(await paidLookup('', client('0x' + '55'.repeat(32))).confirm!(TX, q)).toBe(false);
    expect(await paidLookup('', client(undefined)).confirm!(TX, q)).toBe(false); // a plain transfer, no authorization used
    expect(await paidLookup('', client(nonce, 'success', '0x' + '66'.repeat(20))).confirm!(TX, q)).toBe(false); // another token's event
    expect(await paidLookup('', client(nonce, 'reverted')).confirm!(TX, q)).toBe(false);
    expect(await paidLookup('', client(nonce)).confirm!('0xbad', q)).toBe(false);
  });
});

describe('X-402known: a reservation after a facilitator outage is not held until a restart', async () => {
  const path = await import('node:path'), fs = await import('node:fs'), os = await import('node:os');
  const { Main2Guard, MAIN2_ORIGIN } = await import('../src/main2.ts');
  const BASE = 'eip155:8453';
  it('unknown outcome holds; after the authorization expired the chain decides: not paid -> released, paid -> booked once', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-hold-'));
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'), Date.now, { walletUsdPerDay: 0.1, totalUsdPerDay: 5 });
    let paid: string | undefined, down = true;
    const fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: BASE }], extensions: [], signers: {} } as any; },
      async verify() { return { isValid: true, payer: from } as any; }, async settle() { throw new Error('facilitator down'); } };
    const lookup = { height: async () => 100n, paid: async () => { if (down) throw new Error('rpc down'); return paid; }, confirm: async () => false };
    const { routes, sweepHolds } = createPayments(issuer, { payTo, network: BASE, allowMainnet: true, facilitator: fac as any, guard, lookup });
    const buy = routes['POST /credits/buy'];
    const body = { requests: (await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, MAIN2_ORIGIN)))).map((p) => b64url(p.request)) };
    const pr = decodePaymentRequiredHeader(((await buy(req(body))) as any).headers['payment-required']);
    const header = (n: string) => encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: { ...fullAuth(pr.accepts[0], { from, nonce: n }), validBefore: String(Math.floor(Date.now() / 1000) + 300) } }, resource: pr.resource } as any);
    const h1 = header('0x' + '01'.repeat(32));
    expect(((await buy(req(body, { 'payment-signature': h1 }))) as any).status).toBe(503);
    expect(guard.reserve(from, 0.1)).toMatch(/at most/); // held: it may have been paid
    expect(((await buy(req(body, { 'payment-signature': h1 }))) as any).status).toBe(503); // asked again: still one hold
    down = false;
    await sweepHolds(Date.now()); // the authorization is still valid: nothing decided yet
    expect(guard.reserve(from, 0.1)).toMatch(/at most/);
    await sweepHolds(Date.now() + 3600_000); // expired, not paid: released
    const r = guard.reserve(from, 0.1); expect(typeof r).toBe('object'); guard.release(r as any);
    expect(guard.ledger()).toEqual([]);
    // a second one that did go through: the sweep books it, and the device asking later is not booked again
    down = true;
    const h2 = header('0x' + '02'.repeat(32));
    expect(((await buy(req(body, { 'payment-signature': h2 }))) as any).status).toBe(503);
    down = false; paid = TX;
    await sweepHolds(Date.now() + 3600_000);
    expect(guard.ledger()).toHaveLength(1);
    const late: any = await buy(req(body, { 'payment-signature': h2 }));
    expect(late.status).toBe(200); expect(late.body.responses).toHaveLength(PACKS[0].credits);
    expect(guard.ledger()).toHaveLength(1);
  }, 60_000);
});
