// Self-review B (2026-12-24): attacks on x402 credit purchases (testnet + prepared mainnet path), run locally against
// fake hostile facilitators and a simulated chain. Convention: `it.fails('<secure property>')` marks a FINDING: the
// property does not hold today, so the test passes; once fixed, vitest reports it and it should become a plain `it`.
// Plain `it` tests are regressions: the attack is stopped today.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPayments, PACKS } from '../../src/x402.ts';
import { CreditIssuer } from '../../src/credits.ts';
import { Main2Guard, MAIN2_ORIGIN, runReconcile } from '../../src/main2.ts';
import { prepareToken, SHIELDED_CREDIT_ORIGIN } from '../../../attest/src/credits.ts';
import { b64url } from '../../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from '../helpers.ts';

/** SECB_STRICT=1 runs the findings as plain tests, to see each fail at its intended assertion. */
const finding = process.env.SECB_STRICT === '1' ? it : it.fails;

const BASE = 'eip155:8453', SEPOLIA = 'eip155:84532';
const payTo = '0x' + '11'.repeat(20), from = '0x' + '22'.repeat(20), TX = '0x' + '44'.repeat(32), OTHER_TX = '0x' + '55'.repeat(32);
const req = (body: object, headers: Record<string, string> = {}, q = 'pack=p100') => ({ method: 'POST', path: '/credits/buy', query: new URLSearchParams(q), headers, body: new TextEncoder().encode(JSON.stringify(body)), via: 'direct' as const });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-secB-'));
const supported = (net: string) => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: net }], extensions: [], signers: {} } as any);
async function blinded(issuer: CreditIssuer, origin?: string[]) {
  return { requests: (await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, origin)))).map((p) => b64url(p.request)) };
}
async function headerFor(buy: any, body: object, auth: Record<string, string> = {}, q?: string) {
  const pr = decodePaymentRequiredHeader(((await buy(req(body, {}, q))) as any).headers['payment-required']);
  return encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: { ...fullAuth(pr.accepts[0], { from, nonce: '0x' + '33'.repeat(32) }), ...auth } }, resource: pr.resource } as any);
}

describe('secB x402: hostile facilitator on mainnet', () => {
  it('settle "success" pointing at a transaction that did not pay this authorization never signs credits, however often asked', async () => {
    const d = tmp();
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'));
    const fac = { getSupported: async () => supported(BASE), verify: async () => ({ isValid: true, payer: from }), settle: async () => ({ success: true, transaction: OTHER_TX, network: BASE }) };
    const lookup = { height: async () => 100n, paid: async () => undefined, confirm: async () => false };
    const buy = createPayments(issuer, { payTo, network: BASE, allowMainnet: true, facilitator: fac as any, guard, lookup, confirmTries: 1, settledFile: path.join(d, 'settled') }).routes['POST /credits/buy'];
    const body = await blinded(issuer, MAIN2_ORIGIN);
    const h = await headerFor(buy, body);
    for (let i = 0; i < 3; i++) {
      const r: any = await buy(req(body, { 'payment-signature': h }));
      expect(r.status).not.toBe(200); expect(r.body?.responses).toBeUndefined();
    }
    expect(guard.ledger()).toEqual([]);
  }, 60_000);

  it('FIXED (SEC-self), was FINDING low: the stop switch refuses a purchase that is asked again after an unknown outcome (it settles today)', async () => {
    const d = tmp();
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'));
    let facDown = true, rpcDown = true;
    const fac = { getSupported: async () => supported(BASE), verify: async () => ({ isValid: true, payer: from }),
      settle: async () => { if (facDown) throw new Error('timeout'); return { success: true, transaction: TX, network: BASE }; } };
    const lookup = { height: async () => 100n, paid: async () => { if (rpcDown) throw new Error('rpc down'); return undefined; }, confirm: async () => true };
    const buy = createPayments(issuer, { payTo, network: BASE, allowMainnet: true, facilitator: fac as any, guard, lookup, confirmTries: 1 }).routes['POST /credits/buy'];
    const body = await blinded(issuer, MAIN2_ORIGIN);
    const h = await headerFor(buy, body);
    expect(((await buy(req(body, { 'payment-signature': h }))) as any).status).toBe(503); // outcome unknown: hold
    guard.stop('owner pressed stop');
    facDown = false; rpcDown = false;
    const r: any = await buy(req(body, { 'payment-signature': h }));
    expect(r.status).not.toBe(200); // today: 200, settled and signed while stopped
  }, 60_000);

  it('FIXED (SEC-self F2), was FINDING low: an authorization valid until 2100 is refused before anything is held (it was held until a restart)', async () => {
    const d = tmp();
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'), Date.now, { walletUsdPerDay: 0.1, totalUsdPerDay: 100 });
    let rpcDown = true;
    const fac = { getSupported: async () => supported(BASE), verify: async () => ({ isValid: true, payer: from }), settle: async () => { throw new Error('timeout'); } };
    const lookup = { height: async () => 100n, paid: async () => { if (rpcDown) throw new Error('rpc down'); return undefined; }, confirm: async () => true };
    const { routes, sweepHolds } = createPayments(issuer, { payTo, network: BASE, allowMainnet: true, facilitator: fac as any, guard, lookup, confirmTries: 1 });
    const buy = routes['POST /credits/buy'];
    const body = await blinded(issuer, MAIN2_ORIGIN);
    const h = await headerFor(buy, body, { validBefore: '4102444800' });
    const r: any = await buy(req(body, { 'payment-signature': h }));
    expect(r.status).toBe(402); expect(r.body.error).toMatch(/valid for too long/);
    rpcDown = false;
    await sweepHolds(Date.now() + 2 * 3600_000);
    expect(typeof guard.reserve(from, 0.1)).toBe('object'); // nothing was held
  }, 60_000);

  it('FIXED (SEC-self), was FINDING low: a purchase resumed after a crash between booking and the settled line is booked once (twice today -> reconciliation stops sales)', async () => {
    const d = tmp(), settledFile = path.join(d, 'settled'), ledger = path.join(d, 'ledger'), off = path.join(d, 'off');
    const keyFile = path.join(d, 'key.json');
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN, keyFile });
    const fac = { getSupported: async () => supported(BASE), verify: async () => ({ isValid: true, payer: from }), settle: async () => ({ success: true, transaction: TX, network: BASE }) };
    const lookup = { height: async () => 100n, paid: async () => TX, confirm: async () => true };
    const mk = (g: Main2Guard, i: CreditIssuer) => createPayments(i, { payTo, network: BASE, allowMainnet: true, facilitator: fac as any, guard: g, lookup, settledFile }).routes['POST /credits/buy'];
    const buy1 = mk(new Main2Guard(ledger, off), issuer);
    const body = await blinded(issuer, MAIN2_ORIGIN);
    const h = await headerFor(buy1, body);
    expect(((await buy1(req(body, { 'payment-signature': h }))) as any).status).toBe(200);
    // the process died inside issued(): ledger written, settled line not yet
    fs.writeFileSync(settledFile, fs.readFileSync(settledFile, 'utf8').split('\n').filter((l) => l.startsWith('try ')).join('\n') + '\n');
    const g2 = new Main2Guard(ledger, off);
    const buy2 = mk(g2, await CreditIssuer.create({ origin: MAIN2_ORIGIN, keyFile }));
    expect(((await buy2(req(body, { 'payment-signature': h }))) as any).status).toBe(200); // same signatures again: fine
    const rec = runReconcile(g2, [{ tx: TX, from, usd: 0.1 }], path.join(d, 'refunds'));
    expect(g2.ledger()).toHaveLength(1);
    expect(rec.ok).toBe(true);
  }, 60_000);
});

describe('secB x402: one authorization, many requests (testnet path, which trusts its facilitator)', () => {
  it('two different requests with one authorization at the same time: exactly one is signed', async () => {
    const issuer = await CreditIssuer.create();
    let settles = 0;
    const fac = { getSupported: async () => supported(SEPOLIA), verify: async () => ({ isValid: true, payer: from }), settle: async () => { settles++; return { success: true, transaction: TX, network: SEPOLIA }; } };
    const lookup = { height: async () => { await new Promise((ok) => setTimeout(ok, 20)); return 100n; }, paid: async () => TX };
    const buy = createPayments(issuer, { payTo, network: SEPOLIA, facilitator: fac as any, lookup }).routes['POST /credits/buy'];
    const b1 = await blinded(issuer), b2 = await blinded(issuer), b3 = await blinded(issuer);
    const h = await headerFor(buy, b1);
    const rs: any[] = await Promise.all([b1, b2, b3].map((b) => buy(req(b, { 'payment-signature': h }))));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(settles).toBe(1);
    // later, the "lost answer" path with another body is refused too (the authorization is bound to the first body)
    const late: any = await buy(req(await blinded(issuer), { 'payment-signature': h }));
    expect(late.status).toBe(402);
  }, 120_000);

  it('a verified purchase cannot be answered again by the Shielded credit key (kind switch), also after a restart', async () => {
    const d = tmp(), settledFile = path.join(d, 'settled');
    const issuer = await CreditIssuer.create(), shield = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    const fac = { getSupported: async () => supported(SEPOLIA), verify: async () => ({ isValid: true, payer: from }), settle: async () => ({ success: true, transaction: TX, network: SEPOLIA }) };
    const lookup = { height: async () => 100n, paid: async () => TX };
    const mk = () => createPayments(issuer, { payTo, network: SEPOLIA, facilitator: fac as any, lookup, settledFile, shielded: () => shield }).routes['POST /credits/buy'];
    const buy = mk();
    const body = await blinded(issuer);
    const h = await headerFor(buy, body);
    expect(((await buy(req(body, { 'payment-signature': h }))) as any).status).toBe(200);
    const sBody = await blinded(shield, SHIELDED_CREDIT_ORIGIN);
    for (const b of [buy, mk()]) {
      const r: any = await b(req(sBody, { 'payment-signature': h }, 'pack=p100&kind=shielded'));
      expect(r.status).toBe(402); expect(r.body.responses).toBeUndefined();
    }
  }, 120_000);
});

describe('secB reconciliation (mainnet)', () => {
  const booked = (g: Main2Guard) => { const r = g.reserve(from, 0.1); g.commit(r as any, TX, 100); };
  it('FIXED (SEC-self), was FINDING medium: a 0.000001 USDC gift from a stranger to the payee does not stop all mainnet sales (it does today: griefing)', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'));
    booked(g);
    runReconcile(g, [{ tx: TX, from, usd: 0.1 }, { tx: '0x' + '66'.repeat(32), from: '0x' + '77'.repeat(20), usd: 0.000001 }], path.join(d, 'refunds'));
    expect(g.stopped()).toBeUndefined();
  });
  it('FIXED (SEC-self), was FINDING medium: an extra USDC transfer to the payee inside the buyer\'s own purchase transaction does not stop sales (it does today)', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'));
    booked(g);
    runReconcile(g, [{ tx: TX, from, usd: 0.1 }, { tx: TX, from, usd: 0.000001 }], path.join(d, 'refunds'));
    expect(g.stopped()).toBeUndefined();
  });
  it('credits booked for a transaction the chain does not show (fake facilitator, reorg) stop sales', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger'), path.join(d, 'off'));
    booked(g);
    const r = runReconcile(g, [], path.join(d, 'refunds'));
    expect(r.missing).toEqual([TX.toLowerCase()]); expect(g.stopped()).toMatch(/reconciliation/);
    expect(g.reserve(from, 0.1)).toMatch(/paused/);
  });
});
