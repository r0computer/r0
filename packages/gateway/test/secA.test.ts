// SEC-self (attacker view, first reviewer): attacks on r0's own purchase and credit code, run locally with a fake
// hostile facilitator and a simulated chain. Nothing here talks to a network. research/self-review.md lists each one.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPayments, authorizationError, PACKS } from '../src/x402.ts';
import { Main2Guard, reconcile, runReconcile, testSalesLimits, MAIN2_ORIGIN, TEST_LIMITS } from '../src/main2.ts';
import { CreditIssuer, SpendKeys } from '../src/credits.ts';
import { createApp, freeKey, FreeTotal, FREE_ALL_USED_UP } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { prepareToken, SHIELDED_CREDIT_ORIGIN } from '../../attest/src/credits.ts';
import { checkPaymentRequest, R0_PAY_TO, PAY_ASSET } from '../../attest/src/payCheck.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

const payTo = '0x' + '11'.repeat(20), A = '0x' + '22'.repeat(20), B = '0x' + 'aa'.repeat(20);
const TX = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const BASE = 'eip155:8453', SEPOLIA = 'eip155:84532';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-secA-'));
const req = (body: object, headers: Record<string, string> = {}, q = 'pack=p100') => ({ method: 'POST', path: '/credits/buy', query: new URLSearchParams(q), headers, body: new TextEncoder().encode(JSON.stringify(body)), via: 'direct' as const });

/** A facilitator that says whatever the test wants and counts what it was asked. */
function hostileFac(network: string, o: { settle?: () => any; verify?: () => any } = {}) {
  const calls: string[] = [];
  return { calls, fac: {
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network }], extensions: [], signers: {} } as any; },
    async verify() { calls.push('verify'); return o.verify?.() ?? { isValid: true, payer: A }; },
    async settle() { calls.push('settle'); return o.settle?.() ?? { success: true, transaction: TX(1), network }; },
  } };
}
/** A simulated chain: which (payer, nonce) authorizations were used, in which transaction. */
function chain() {
  const used = new Map<string, string>();
  return { used, lookup: {
    height: async () => 1000n,
    paid: async (q: any) => used.get(`${q.from}:${q.nonce}`.toLowerCase()),
    confirm: async (tx: string, q: any) => used.get(`${q.from}:${q.nonce}`.toLowerCase()) === tx,
  } };
}
async function blinded(issuer: CreditIssuer, n: number, origin?: string[]) {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes, origin)));
  return { pend, body: { requests: pend.map((p) => b64url(p.request)) } };
}
async function setup(network: string, o: { guard?: Main2Guard; cap?: Main2Guard; settledFile?: string; fac?: ReturnType<typeof hostileFac>; ch?: ReturnType<typeof chain>; origin?: string[]; issuer?: CreditIssuer } = {}) {
  const issuer = o.issuer ?? await CreditIssuer.create({ origin: o.origin });
  const h = o.fac ?? hostileFac(network), ch = o.ch ?? chain();
  const p = createPayments(issuer, { payTo, network, allowMainnet: network === BASE, facilitator: h.fac as any, guard: o.guard, cap: o.cap, lookup: ch.lookup, settledFile: o.settledFile, confirmTries: 1, confirmWaitMs: 0 });
  const buy = p.routes['POST /credits/buy'];
  const first = await blinded(issuer, PACKS[0].credits, o.origin);
  const pr = decodePaymentRequiredHeader(((await buy(req(first.body))) as any).headers['payment-required']);
  const header = (a: Record<string, unknown> = {}) => encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x' + '00'.repeat(65), authorization: { ...fullAuth(pr.accepts[0], { from: A }), ...a } }, resource: pr.resource } as any);
  return { issuer, buy, h, ch, pr, header, first, p };
}

describe('SEC-self Q1: no credits for a payment that did not settle, or settled for less', () => {
  it('mainnet: the facilitator says "settled" but the chain shows no transfer -> nothing signed, the reservation stays held', async () => {
    const d = tmp(), guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    const s = await setup(BASE, { guard, origin: MAIN2_ORIGIN });
    const r: any = await s.buy(req(s.first.body, { 'payment-signature': s.header({ nonce: '0x' + '01'.repeat(32) }) }));
    expect(r.status).toBe(503); expect(r.body.responses).toBeUndefined(); expect(guard.ledger()).toEqual([]);
  });
  it('mainnet: the facilitator names someone else\'s transaction (another nonce) -> nothing signed', async () => {
    const d = tmp(), guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off')), ch = chain();
    ch.used.set(`${A}:${'0x' + '09'.repeat(32)}`, TX(1)); // an older payment of the same wallet in TX(1)
    const s = await setup(BASE, { guard, ch, origin: MAIN2_ORIGIN });
    const r: any = await s.buy(req(s.first.body, { 'payment-signature': s.header({ nonce: '0x' + '02'.repeat(32) }) }));
    expect(r.status).toBe(503); expect(r.body.responses).toBeUndefined();
  });
  it('short amount, wrong payee, wrong token or network in the signed authorization or the echoed terms -> refused before the facilitator', async () => {
    const s = await setup(SEPOLIA);
    const bad = [{ value: '99999' }, { to: B }];
    for (const a of bad) expect(((await s.buy(req(s.first.body, { 'payment-signature': s.header(a) }))) as any).status).toBe(402);
    for (const acc of [{ asset: '0x' + '77'.repeat(20) }, { network: BASE }, { amount: '1' }, { payTo: B }]) {
      const h = encodePaymentSignatureHeader({ x402Version: 2, accepted: { ...s.pr.accepts[0], ...acc }, payload: { signature: '0x', authorization: fullAuth({ ...s.pr.accepts[0], ...acc } as any, { from: A }) }, resource: s.pr.resource } as any);
      const r: any = await s.buy(req(s.first.body, { 'payment-signature': h }));
      expect(r.status, JSON.stringify(acc)).toBe(402);
    }
    expect(s.h.calls).toEqual([]);
  });
  it('F2: an authorization valid for years is refused (it could be settled after the lookup window: paid, no credits)', async () => {
    const now = Date.parse('2026-12-24T00:00:00Z'), t = now / 1000;
    const R = { amount: '100000', payTo, maxTimeoutSeconds: 300 };
    const ok = { from: A, to: payTo, value: '100000', validAfter: '0', nonce: '0x' + '33'.repeat(32) };
    expect(authorizationError({ ...ok, validBefore: String(t + 300) }, R, now)).toBeUndefined();
    expect(authorizationError({ ...ok, validBefore: String(t + 900) }, R, now)).toBeUndefined(); // a fast clock
    expect(authorizationError({ ...ok, validBefore: String(t + 901) }, R, now)).toMatch(/too long/);
    expect(authorizationError({ ...ok, validBefore: '4102444800' }, R, now)).toMatch(/too long/);
    const s = await setup(SEPOLIA);
    const r: any = await s.buy(req(s.first.body, { 'payment-signature': s.header({ validBefore: '4102444800' }) }));
    expect(r.status).toBe(402); expect(s.h.calls).toEqual([]);
  });
});

describe('SEC-self Q2: one authorization or settlement never yields credits twice', () => {
  it('the same authorization with another set of blinded requests, one after the other and at the same time', async () => {
    const s = await setup(SEPOLIA);
    const h = s.header({ nonce: '0x' + '03'.repeat(32) });
    const other = await Promise.all([1, 2, 3].map(() => blinded(s.issuer, PACKS[0].credits)));
    const all: any[] = await Promise.all([s.first, ...other].map((x) => s.buy(req(x.body, { 'payment-signature': h }))));
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    const won = all.findIndex((r) => r.status === 200), bodies = [s.first, ...other];
    for (const [i, x] of bodies.entries()) {
      const again: any = await s.buy(req(x.body, { 'payment-signature': h }));
      if (i === won) expect(again.body.responses).toEqual(all[won].body.responses); // asked again: the same signatures
      else expect(again.status).toBe(402);
    }
    expect(s.h.calls.filter((c) => c === 'settle')).toHaveLength(1);
  }, 60_000);
  it('the same payment answered again gives the same signatures (no new credits); the other kind\'s key never signs it', async () => {
    const shield = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    const issuer = await CreditIssuer.create(), h0 = hostileFac(SEPOLIA), ch = chain();
    const p = createPayments(issuer, { payTo, network: SEPOLIA, facilitator: h0.fac as any, lookup: ch.lookup, shielded: () => shield });
    const buy = p.routes['POST /credits/buy'];
    const { body } = await blinded(issuer, 100);
    const pr = decodePaymentRequiredHeader(((await buy(req(body))) as any).headers['payment-required']);
    const h = encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], { from: A, nonce: '0x' + '04'.repeat(32) }) }, resource: pr.resource } as any);
    const r1: any = await buy(req(body, { 'payment-signature': h })), r2: any = await buy(req(body, { 'payment-signature': h }));
    expect(r1.status).toBe(200); expect(r2.body.responses).toEqual(r1.body.responses);
    const r3: any = await buy(req(body, { 'payment-signature': h }, 'pack=p100&kind=shielded'));
    expect(r3.status).toBe(402); expect(r3.body.responses).toBeUndefined();
  }, 60_000);
  it('a crash between settlement and signing, then a restart: the device asks again and gets its credits once, booked once', async () => {
    const d = tmp(), sf = path.join(d, 'settled.txt'), ch = chain();
    const guard1 = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    const nonce = '0x' + '05'.repeat(32);
    // first process: the facilitator call times out (it may still land onchain); the chain does not show it yet
    const dying = hostileFac(BASE, { settle: () => { throw new Error('timeout'); } });
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const s1 = await setup(BASE, { guard: guard1, settledFile: sf, fac: dying, ch, origin: MAIN2_ORIGIN, issuer });
    const h = s1.header({ nonce });
    const lost: any = await s1.buy(req(s1.first.body, { 'payment-signature': h }));
    expect(lost.status).toBe(503); // F8: unknown, not "failed" (the device keeps the purchase and asks again)
    expect(guard1.reserve(A, 10)).toMatch(/at most/); // the reservation is still held
    ch.used.set(`${A}:${nonce}`, TX(5)); // it lands onchain afterwards; then the process restarts
    // restart: new process, same files
    const guard2 = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    const p2 = createPayments(issuer, { payTo, network: BASE, allowMainnet: true, facilitator: hostileFac(BASE).fac as any, guard: guard2, lookup: ch.lookup, settledFile: sf, confirmTries: 1, confirmWaitMs: 0 });
    const back: any = await p2.routes['POST /credits/buy'](req(s1.first.body, { 'payment-signature': h }));
    expect(back.status).toBe(200); expect(back.body.tx).toBe(TX(5));
    const again: any = await p2.routes['POST /credits/buy'](req(s1.first.body, { 'payment-signature': h }));
    expect(again.body.responses).toEqual(back.body.responses);
    expect(guard2.ledger()).toHaveLength(1);
  }, 60_000);
  it('F8: a clear 4xx refusal from the facilitator is "not paid" (402, reservation released); a 5xx is unknown (503, held)', async () => {
    const d = tmp(), guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    const { SettleError } = await import('@x402/core/types');
    let status = 400;
    const fac = hostileFac(BASE, { settle: () => { throw new SettleError(status, { success: false, errorReason: 'invalid_signature', transaction: '', network: BASE } as any); } });
    const s = await setup(BASE, { guard, fac, origin: MAIN2_ORIGIN });
    const r1: any = await s.buy(req(s.first.body, { 'payment-signature': s.header({ nonce: '0x' + '0a'.repeat(32) }) }));
    expect(r1.status).toBe(402); expect(typeof guard.reserve(A, 10)).toBe('object');
    status = 502;
    const g2 = new Main2Guard(path.join(d, 'l2'), path.join(d, 'off2'));
    const s2 = await setup(BASE, { guard: g2, fac, origin: MAIN2_ORIGIN });
    const r2: any = await s2.buy(req(s2.first.body, { 'payment-signature': s2.header({ nonce: '0x' + '0b'.repeat(32) }) }));
    expect(r2.status).toBe(503); expect(g2.reserve(A, 10)).toMatch(/at most/);
  }, 60_000);
  it('F4: the same transaction found paid twice (hold sweep, then the device after a restart) is booked once', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    g.paidLate(A, 0.1, TX(7), 100);
    const g2 = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    g2.paidLate(A, 0.1, TX(7), 100);
    expect(g2.ledger()).toHaveLength(1);
    expect(runReconcile(g2, [{ tx: TX(7), from: A, usd: 0.1 }], path.join(d, 'rf')).ok).toBe(true);
    expect(g2.stopped()).toBeUndefined();
  });
});

describe('SEC-self Q5: reconciliation against reorgs and odd USDC transfers', () => {
  const b = (tx: string, usd: number) => ({ at: '2026-12-24T00:00:00Z', from: A, usd, tx, credits: usd * 1000 });
  it('a booked purchase that a reorg removed stops sales', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    g.paidLate(A, 0.1, TX(8), 100);
    const r = runReconcile(g, [], path.join(d, 'rf'));
    expect(r.missing).toEqual([TX(8)]); expect(g.stopped()).toMatch(/1 booked not onchain/);
  });
  it('F3: a zero or dust transfer to the payee no longer stops sales; a pack-sized unbooked one still does (refund list)', () => {
    expect(reconcile([b(TX(1), 0.1)], [{ tx: TX(1), from: A, usd: 0.1 }, { tx: TX(2), from: B, usd: 0 }, { tx: TX(3), from: B, usd: 0.000001 }]))
      .toMatchObject({ ok: true, small: [TX(2), TX(3)], unbooked: [] });
    const d = tmp(), g = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    runReconcile(g, [{ tx: TX(2), from: B, usd: 0.05 }], path.join(d, 'rf'));
    expect(g.stopped()).toBeUndefined();
    runReconcile(g, [{ tx: TX(4), from: B, usd: 0.1 }], path.join(d, 'rf'));
    expect(g.stopped()).toMatch(/1 received not booked/);
    expect(fs.readFileSync(path.join(d, 'rf'), 'utf8')).toContain(TX(4));
  });
  it('review B3: a second transfer inside a booked transaction is an overpayment (refund list, no stop); less than booked stops sales', () => {
    expect(reconcile([b(TX(1), 0.1)], [{ tx: TX(1), from: A, usd: 0.1 }, { tx: TX(1), from: B, usd: 0.1 }])).toMatchObject({ ok: true, overpaid: [TX(1)], mismatched: [] });
    const d = tmp(), g = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    g.paidLate(A, 0.1, TX(1), 100);
    runReconcile(g, [{ tx: TX(1), from: A, usd: 0.1 }, { tx: TX(1), from: A, usd: 0.05 }], path.join(d, 'rf'));
    expect(g.stopped()).toBeUndefined(); expect(fs.readFileSync(path.join(d, 'rf'), 'utf8')).toMatch(/overpaid 0.05/);
    expect(reconcile([b(TX(2), 0.5)], [{ tx: TX(2), from: A, usd: 0.1 }])).toMatchObject({ ok: false, mismatched: [TX(2)] });
  });
});

describe('SEC-self F1: test-network sales have daily limits (test USDC is free, credits spend real provider balance)', () => {
  it('a wallet past its daily limit is refused before the facilitator is asked; the total holds over many wallets', async () => {
    expect(testSalesLimits({})).toEqual({ purchaseUsdMax: 1, walletUsdPerDay: TEST_LIMITS.walletUsdPerDay, totalUsdPerDay: TEST_LIMITS.totalUsdPerDay });
    expect(testSalesLimits({ R0_TEST_SALES_DAY_USD: '25', R0_TEST_SALES_WALLET_USD: 'lots' })).toMatchObject({ walletUsdPerDay: 3, totalUsdPerDay: 25 });
    const d = tmp(), cap = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'), Date.now, { purchaseUsdMax: 1, walletUsdPerDay: 0.2, totalUsdPerDay: 0.3 }, 'Test-network purchases');
    let n = 0;
    const ch = chain();
    const fac = hostileFac(SEPOLIA, { settle: () => { const tx = TX(100 + n); return { success: true, transaction: tx, network: SEPOLIA }; } });
    const s = await setup(SEPOLIA, { cap, fac, ch });
    const pay = async (from: string) => { n++; const x = await blinded(s.issuer, 100); return s.buy(req(x.body, { 'payment-signature': s.header({ from, nonce: '0x' + n.toString(16).padStart(64, '0') }) })) as any; };
    expect((await pay(A)).status).toBe(200);
    expect((await pay(A)).status).toBe(200);
    const third = await pay(A);
    expect(third.status).toBe(429); expect(third.body.error).toMatch(/This wallet can buy at most 0.2 USD/);
    expect((await pay(B)).status).toBe(200);
    const fourth = await pay('0x' + 'bb'.repeat(20));
    expect(fourth.status).toBe(429); expect(fourth.body.error).toMatch(/Today's limit/);
    expect(fac.calls.filter((c) => c === 'settle')).toHaveLength(3);
    expect(cap.ledger()).toHaveLength(3);
    cap.stop('by hand');
    expect((await pay(B)).body.error).toMatch(/Test-network purchases are paused/);
  }, 60_000);
});

describe('SEC-self: credits of one kind are never spent as another, forged or doubled credits fail', () => {
  async function tokens(iss: CreditIssuer, n: number, origin?: string[]) {
    const { pend } = await blinded(iss, n, origin);
    const resps = await iss.issue(pend.map((p) => p.request));
    return Promise.all(pend.map((p, i) => p.finalize(resps[i])));
  }
  it('main, mainnet and Shielded keys: each spends only where it belongs; mixed messages are refused', async () => {
    const main = await CreditIssuer.create(), mainnet = await CreditIssuer.create({ origin: MAIN2_ORIGIN }), shield = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    const keys = new SpendKeys(main, () => [mainnet]);
    const [m1, m2] = await tokens(main, 2), [n1] = await tokens(mainnet, 1, MAIN2_ORIGIN), [s1] = await tokens(shield, 1, SHIELDED_CREDIT_ORIGIN);
    expect((await keys.redeem([s1])).ok).toBe(false); // a Shielded credit on a Verified route
    expect((await shield.redeem([m1])).ok).toBe(false); // a Verified credit on the Shielded route
    expect((await shield.redeem([n1])).ok).toBe(false); // a mainnet credit on the Shielded route
    expect(await keys.redeem([m1, n1])).toEqual({ ok: false, reason: 'credits of two kinds in one message' });
    expect((await keys.redeem([n1])).ok).toBe(true);
    expect((await new SpendKeys(main).redeem([m2])).ok).toBe(true);
  }, 60_000);
  it('a token whose challenge names the mainnet origin but is signed by the free key fails', async () => {
    const main = await CreditIssuer.create(), mainnet = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    // the free key signs a request made for the mainnet origin (the free tier signs any blinded request it gets)
    const { pend } = await blinded(main, 1, MAIN2_ORIGIN);
    const [t] = await Promise.all(pend.map(async (p) => p.finalize((await main.issue([p.request]))[0])));
    expect((await new SpendKeys(main, () => [mainnet]).redeem([t])).ok).toBe(false);
  }, 30_000);
  it('the same token twice in one message, and in two messages at once, spends once', async () => {
    const main = await CreditIssuer.create();
    const [t, u] = await tokens(main, 2);
    expect((await main.redeem([t, t])).ok).toBe(false);
    const r = await Promise.all([main.redeem([t, u]), main.redeem([t]), main.redeem([u])]);
    expect(r.filter((x) => x.ok).length).toBeLessThanOrEqual(2);
    expect((await main.redeem([t])).ok).toBe(false); expect((await main.redeem([u])).ok).toBe(false);
  }, 30_000);
  it('review B1: a refused message paid with a free credit does not revive a spent mainnet credit of the same nonce', async () => {
    const main = await CreditIssuer.create(), mainnet = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const keys = new SpendKeys(main, () => [mainnet]);
    // The client picks token nonces, so the same id can exist under both keys; at the SpendKeys level (what app.ts
    // calls) that is a release of the mainnet token's id after a refused message paid by the free key.
    const [m] = await tokens(mainnet, 1, MAIN2_ORIGIN);
    const r1 = await keys.redeem([m]); expect(r1.ok).toBe(true);
    const [f] = await tokens(main, 1);
    const r2 = await keys.redeem([f]); expect(r2.ok).toBe(true);
    keys.release(r1.ids!, r2.key); // the free key's release, with the mainnet token's id (what a shared nonce gives)
    expect((await keys.redeem([m])).ok).toBe(false); // still spent
    keys.release(r1.ids!, r1.key); // un-burned on its own key: spendable again (the upstream failed for it)
    expect((await keys.redeem([m])).ok).toBe(true);
  }, 60_000);
  it('random bytes and a flipped signature bit are refused', async () => {
    const main = await CreditIssuer.create();
    const [t] = await tokens(main, 1);
    const x = b64urlDecode(t); x[x.length - 1] ^= 1;
    expect((await main.redeem([b64url(x)])).ok).toBe(false);
    expect((await main.redeem([b64url(crypto.getRandomValues(new Uint8Array(x.length)))])).ok).toBe(false);
  }, 30_000);
});

describe('SEC-self F5: the free tier has a ceiling for everyone together, and an IPv6 /64 counts as one', () => {
  it('freeKey groups IPv6 by /64, keeps IPv4 (also mapped) per address', () => {
    expect(freeKey('203.0.113.7')).toBe('203.0.113.7');
    expect(freeKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(freeKey('2001:db8:1:2::1')).toBe(freeKey('2001:db8:1:2:ffff:1:2:3'));
    expect(freeKey('2001:0db8:0001:0002:0:0:0:9')).toBe('2001:db8:1:2::/64');
    expect(freeKey('2001:db8:1:3::1')).not.toBe(freeKey('2001:db8:1:2::1'));
  });
  it('the day total refuses once reached, whatever the address', async () => {
    const t = new FreeTotal(30, () => Date.parse('2026-12-24T10:00:00Z'));
    expect(t.take(20)).toBe(true); expect(t.take(20)).toBe(false); expect(t.take(10)).toBe(true);
    const issuer = await CreditIssuer.create();
    const app = createApp({ upstream: await MockUpstream.create(0), issuer, freeCreditsPerDay: 20, freeTotalPerDay: 30, maxBody: 1_000_000 } as any);
    const claim = async (ip: string) => { const { body } = await blinded(issuer, 20); return app.handle({ method: 'POST', path: '/credits/free', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), ip, via: 'direct' }) as any; };
    expect((await claim('198.51.100.1')).status).toBe(200);
    const r = await claim('198.51.100.2');
    expect(r.status).toBe(429); expect(r.body.error).toBe(FREE_ALL_USED_UP);
  }, 30_000);
});

describe('SA-restart: the free total for everyone survives a gateway restart', () => {
  it('keeps the day across a restart, starts again the next UTC day, and holds no address', () => {
    const f = path.join(tmp(), 'free-total.json');
    let now = Date.parse('2026-12-24T10:00:00Z');
    const a = new FreeTotal(30, () => now, f);
    expect(a.take(20)).toBe(true);
    const b = new FreeTotal(30, () => now, f); // the restarted gateway
    expect(b.used).toBe(20); expect(b.take(20)).toBe(false); expect(b.take(10)).toBe(true);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ day: '2026-12-24', n: 30 });
    expect((fs.statSync(f).mode & 0o777).toString(8)).toBe('600');
    b.give(5); expect(new FreeTotal(30, () => now, f).used).toBe(25);
    now = Date.parse('2026-12-25T00:00:01Z');
    expect(new FreeTotal(30, () => now, f).take(30)).toBe(true);
  });
  it('treats a broken or hostile file as nothing used and never throws', () => {
    const d = tmp();
    for (const [i, body] of ['{', '{"day":"2026-12-24","n":-5}', '{"day":"2026-12-24","n":1e400}', '[]', 'null'].entries()) {
      const f = path.join(d, `f${i}.json`); fs.writeFileSync(f, body);
      const t = new FreeTotal(30, () => Date.parse('2026-12-24T10:00:00Z'), f);
      expect(t.used).toBe(0); expect(t.take(30)).toBe(true); expect(t.take(1)).toBe(false);
    }
    expect(new FreeTotal(30, () => Date.now(), path.join(d, 'missing', 'x.json')).take(1)).toBe(true); // unwritable: memory still counts
  });
  it('the app refuses after a restart once the day total was reached before it', async () => {
    const f = path.join(tmp(), 'free-total.json');
    const issuer = await CreditIssuer.create();
    const mk = async () => createApp({ upstream: await MockUpstream.create(0), issuer, freeCreditsPerDay: 20, freeTotalPerDay: 30, freeTotalFile: f, maxBody: 1_000_000 } as any);
    const claim = async (app: any, ip: string) => { const { body } = await blinded(issuer, 20); return app.handle({ method: 'POST', path: '/credits/free', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), ip, via: 'direct' }) as any; };
    expect((await claim(await mk(), '198.51.100.1')).status).toBe(200);
    const r = await claim(await mk(), '198.51.100.2');
    expect(r.status).toBe(429); expect(r.body.error).toBe(FREE_ALL_USED_UP);
  }, 30_000);
});

describe('SEC-self Q4: the client refuses a payment request that redirects the payment', () => {
  const ok = { x402Version: 2, accepts: [{ scheme: 'exact', network: SEPOLIA, asset: PAY_ASSET, amount: '100000', payTo: R0_PAY_TO, maxTimeoutSeconds: 300 }] };
  const tweak = (a: object) => ({ ...ok, accepts: [{ ...ok.accepts[0], ...a }] });
  it('pays only r0\'s pinned address, token, amount, network and time window', () => {
    expect(() => checkPaymentRequest(ok, 'p100', 'app.r0.computer')).not.toThrow();
    for (const a of [{ payTo: B }, { asset: '0x' + '77'.repeat(20) }, { amount: '1000000' }, { network: BASE }, { maxTimeoutSeconds: 86_400 }, { scheme: 'upto' }])
      expect(() => checkPaymentRequest(tweak(a), 'p100', 'app.r0.computer'), JSON.stringify(a)).toThrow(/nothing was signed/);
    expect(() => checkPaymentRequest({ ...ok, accepts: [...ok.accepts, { ...ok.accepts[0], payTo: B }] }, 'p100', 'app.r0.computer')).toThrow(/exactly one/);
    expect(() => checkPaymentRequest(ok, 'p100', 'app.r0.computer', 'main')).toThrow(); // mainnet: no payee pinned yet, refused
  });
  it('F7: other spellings of r0\'s hosts pin the address too', () => {
    for (const h of ['APP.R0.COMPUTER', 'app.r0.computer.', 'api.r0.computer']) expect(() => checkPaymentRequest(tweak({ payTo: B }), 'p100', h), h).toThrow(/not r0's address/);
    expect(() => checkPaymentRequest(tweak({ payTo: B }), 'p100', 'localhost')).not.toThrow(); // a self-hosted gateway
  });
});
