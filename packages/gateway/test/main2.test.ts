// MAIN2 (prepared, switched off): the gate, CDP facilitator auth, launch limits, stop switch, ledger, reconciliation,
// and attacks on a mainnet purchase: parallel purchases, replay, wrong network, wrong amount, stop, foreign credits.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, verify as cverify } from 'node:crypto';
import { main2Gate, cdpJwt, cdpAuthHeaders, Main2Guard, reconcile, runReconcile, MAIN2_ORIGIN, USDC_BASE, BASE_MAINNET, GO_LINE, LIMITS } from '../src/main2.ts';
import { createPayments, PACKS } from '../src/x402.ts';
import { CreditIssuer } from '../src/credits.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-main2-'));
const PAYTO = '0x' + '11'.repeat(20);

describe('MAIN2 gate', () => {
  const d = tmp(), task = path.join(d, 'TASK.md'), off = path.join(d, 'off'), cdp = path.join(d, 'cdp.env');
  const gate = (env: Record<string, string>, hot: string[] = []) => main2Gate({ env, taskFile: task, offFile: off, cdpFile: cdp, hot }) as { on: boolean; why?: string };
  it('stays off until every condition holds, the owner line included', () => {
    fs.writeFileSync(task, 'notes\nMAIN2 GO soon?\n');
    expect(gate({})).toEqual({ on: false, why: 'R0_MAIN2 is not 1' });
    expect(gate({ R0_MAIN2: '1' }).why).toMatch(/has not written "MAIN2 GO"/); // a line that only mentions it is not the line
    fs.writeFileSync(task, `notes\n${GO_LINE}\n`);
    expect(gate({ R0_MAIN2: '1' }).why).toMatch(/PAYTO is not an address/);
    expect(gate({ R0_MAIN2: '1', R0_MAIN2_PAYTO: '0x' + '00'.repeat(20) }).why).toMatch(/not an address/);
    expect(gate({ R0_MAIN2: '1', R0_MAIN2_PAYTO: PAYTO }, [PAYTO.toUpperCase().replace('0X', '0x')]).why).toMatch(/cold wallet/);
    expect(gate({ R0_MAIN2: '1', R0_MAIN2_PAYTO: PAYTO }).why).toMatch(/CDP API key missing/);
    fs.writeFileSync(cdp, 'CDP_API_KEY_ID=k1\nCDP_API_KEY_SECRET="abc"\n');
    const g = gate({ R0_MAIN2: '1', R0_MAIN2_PAYTO: PAYTO });
    expect(g.on).toBe(true);
    fs.writeFileSync(off, 'reconciliation: 1 received not booked\n');
    expect(gate({ R0_MAIN2: '1', R0_MAIN2_PAYTO: PAYTO }).why).toBe('stopped: reconciliation: 1 received not booked');
  });
});

describe('CDP facilitator auth', () => {
  const decode = (jwt: string) => jwt.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
  it('Ed25519 key (64 base64 bytes): a signed JWT for exactly one method, host and path, 2 minutes', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16), pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
    const k = { id: 'organizations/o/apiKeys/k', secret: Buffer.concat([seed, pub]).toString('base64') };
    const jwt = cdpJwt(k, 'POST', 'https://api.cdp.coinbase.com/platform/v2/x402/settle', 1000);
    const [h, b] = decode(jwt);
    expect(h).toMatchObject({ alg: 'EdDSA', kid: k.id, typ: 'JWT' });
    expect(b).toMatchObject({ sub: k.id, iss: 'cdp', aud: ['cdp_service'], nbf: 1000, exp: 1120, uris: ['POST api.cdp.coinbase.com/platform/v2/x402/settle'] });
    const [hp, bp, sig] = jwt.split('.');
    expect(cverify(null, Buffer.from(`${hp}.${bp}`), publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });
  it('EC key (PEM, ES256) and the per-path headers the x402 client wants', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const k = { id: 'kid', secret: privateKey.export({ format: 'pem', type: 'sec1' }) as string };
    const hs = await cdpAuthHeaders(k)();
    expect(Object.keys(hs)).toEqual(['verify', 'settle', 'supported']);
    const jwt = hs.supported.Authorization.slice(7);
    expect(decode(jwt)[1].uris).toEqual(['GET api.cdp.coinbase.com/platform/v2/x402/supported']);
    const [hp, bp, sig] = jwt.split('.');
    expect(cverify('sha256', Buffer.from(`${hp}.${bp}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true);
    expect(() => cdpJwt({ id: 'x', secret: 'short' }, 'GET', 'https://a/b')).toThrow(/CDP key secret/);
  });
});

describe('MAIN2 limits, stop and ledger', () => {
  const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bb'.repeat(20);
  it('MAIN-all: the default launch limits are the owner\'s: 10 USD per purchase and per wallet a day, 100 USD a day in total', () => {
    expect(LIMITS).toEqual({ purchaseUsdMax: 10, walletUsdPerDay: 10, totalUsdPerDay: 100 });
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'));
    expect(g.reserve(A, 10.5)).toMatch(/One purchase can be at most 10 USD/);
    g.commit(g.reserve(A, 10) as any, '0xa', 10_000);
    expect(g.reserve(A, 0.1)).toMatch(/at most 10 USD/);
    for (let i = 0; i < 9; i++) g.commit(g.reserve('0x' + (i + 16).toString(16).padStart(40, '0'), 10) as any, '0xb' + i, 10_000);
    expect(g.reserve(B, 0.1)).toMatch(/limit for credit sales is reached/);
  });
  it('1 USD per wallet and 25 USD in total per UTC day, reservations count, a new day starts fresh', () => {
    const d = tmp(); let now = Date.parse('2027-01-05T10:00:00Z');
    const g = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'), () => now, { walletUsdPerDay: 1, totalUsdPerDay: 25 });
    const r1 = g.reserve(A, 0.5) as any, r2 = g.reserve(A, 0.5) as any;
    expect(typeof r1).toBe('object'); expect(typeof r2).toBe('object');
    expect(g.reserve(A, 0.1)).toMatch(/at most 1 USD/); // two held reservations already fill the wallet's day
    g.release(r2);
    expect(typeof g.reserve(A, 0.5)).toBe('object');
    g.commit(r1, '0xt1', 500);
    for (let i = 0; i < 24; i++) g.commit(g.reserve('0x' + (i + 16).toString(16).padStart(40, '0'), 1) as any, '0xx' + i, 1000);
    expect(g.reserve(B, 0.5)).toMatch(/limit for credit sales is reached/);
    now += 24 * 3600_000;
    expect(typeof g.reserve(B, 1)).toBe('object');
    // a restart reads today's bookings back from the ledger
    const again = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'), () => Date.parse('2027-01-05T23:00:00Z'), { walletUsdPerDay: 1, totalUsdPerDay: 25 });
    expect(again.reserve(A, 0.6)).toMatch(/at most 1 USD/);
  });
  it('the stop file refuses everything; a broken ledger line stops sales', () => {
    const d = tmp(), led = path.join(d, 'ledger.jsonl'), off = path.join(d, 'off');
    const g = new Main2Guard(led, off);
    g.stop('by hand');
    expect(g.reserve(A, 0.1)).toMatch(/paused/);
    fs.rmSync(off);
    fs.writeFileSync(led, '{"at":"2027-01-05T00:00:00Z","from":"' + A + '","usd":0.1,"tx":"0x1","credits":100}\nnot json\n');
    new Main2Guard(led, off);
    expect(fs.readFileSync(off, 'utf8')).toMatch(/broken line/);
  });
  it('reconciliation: booked must equal received, transaction by transaction; unexplained money goes to the refund list', () => {
    const b = (tx: string, usd: number) => ({ at: '2027-01-05T00:00:00Z', from: A, usd, tx, credits: usd * 1000 });
    expect(reconcile([b('0x1', 0.1), b('0x2', 0.5)], [{ tx: '0x1', from: A, usd: 0.1 }, { tx: '0X2', from: A, usd: 0.5 }]).ok).toBe(true);
    const r = reconcile([b('0x1', 0.1), b('0x3', 1)], [{ tx: '0x1', from: A, usd: 0.5 }, { tx: '0x4', from: B, usd: 0.1 }]);
    expect(r).toMatchObject({ ok: false, missing: ['0x3'], unbooked: ['0x4'], mismatched: [], overpaid: ['0x1'] }); // SEC-self: more than booked is refunded, not a stop
    expect(reconcile([b('0x1', 0.5)], [{ tx: '0x1', from: A, usd: 0.1 }])).toMatchObject({ ok: false, mismatched: ['0x1'] }); // less than booked: stop
    const d = tmp(), g = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'));
    g.paidLate(A, 0.1, '0x1', 100);
    const rf = path.join(d, 'refunds.txt');
    runReconcile(g, [{ tx: '0x1', from: A, usd: 0.1 }, { tx: '0x9', from: B, usd: 0.5 }], rf);
    runReconcile(g, [{ tx: '0x1', from: A, usd: 0.1 }, { tx: '0x9', from: B, usd: 0.5 }], rf);
    expect(fs.readFileSync(rf, 'utf8')).toBe(`0x9 ${B} 0.5\n`); // once
    expect(g.stopped()).toMatch(/1 received not booked/);
    // MAIN-all: the owner is told once, when the mismatch stops sales
    const d2 = tmp(), g2 = new Main2Guard(path.join(d2, 'l'), path.join(d2, 'off')), lines: string[] = [];
    g2.paidLate(A, 0.1, '0x1', 100);
    for (let i = 0; i < 3; i++) runReconcile(g2, [], path.join(d2, 'rf'), undefined, (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ALERT .* mainnet credit sales STOPPED by reconciliation: booked 0.1 USD, received 0 USD; 1 booked not onchain/);
    runReconcile(new Main2Guard(path.join(d2, 'x'), path.join(d2, 'off2')), [], path.join(d2, 'rf'), undefined, (l) => lines.push(l));
    expect(lines).toHaveLength(1); // nothing booked, nothing received: no alert
  });
});

describe('a mainnet purchase through the guard (fake facilitator, nothing onchain)', () => {
  const fac = (network = BASE_MAINNET) => ({
    calls: [] as string[],
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network }], extensions: [], signers: {} } as any; },
    async verify(p: any) { this.calls.push('verify'); return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
    async settle(p: any) { this.calls.push('settle'); await new Promise((r) => setTimeout(r, 20)); return { success: true, transaction: '0x' + String(p?.payload?.authorization?.nonce).slice(2, 10).padEnd(64, '0'), network, payer: p?.payload?.authorization?.from } as any; },
  });
  const req = (body: object, headers: Record<string, string> = {}) => ({ method: 'POST', path: '/credits/buy', query: new URLSearchParams('pack=p100'), headers, body: new TextEncoder().encode(JSON.stringify(body)), via: 'direct' as const });
  it('facilitator down: an unknown outcome keeps the reservation; a payment the chain shows as not made releases it', async () => {
    const d = tmp(), issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'), Date.now, { walletUsdPerDay: 0.1, totalUsdPerDay: 1 });
    let chain: 'down' | 'none' = 'down';
    // SEC-self (F8): a dropped call is an unknown outcome; only a clear refusal (a 4xx answer) means "not settled"
    const { SettleError } = await import('@x402/core/types');
    const f = { ...fac(), async settle() { if (chain === 'none') throw new SettleError(400, { success: false, errorReason: 'invalid_exact_evm_payload_signature', transaction: '', network: BASE_MAINNET } as any); throw new Error('facilitator down'); } };
    const lookup = { height: async () => 100n, paid: async () => { if (chain === 'down') throw new Error('rpc down'); return undefined; } };
    const { routes } = createPayments(issuer, { payTo: PAYTO, network: BASE_MAINNET, allowMainnet: true, facilitator: f as any, guard, lookup });
    const pend = await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, MAIN2_ORIGIN)));
    const body = { requests: pend.map((p) => b64url(p.request)) };
    const pr = decodePaymentRequiredHeader(((await routes['POST /credits/buy'](req(body))) as any).headers['payment-required']);
    const W = '0x' + 'c1'.repeat(20);
    const h = (nonce: string) => encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], { from: W, nonce }) }, resource: pr.resource } as any);
    expect(((await routes['POST /credits/buy'](req(body, { 'payment-signature': h('0x' + '0a'.repeat(32)) }))) as any).status).toBe(503);
    expect(guard.reserve(W, 0.1)).toMatch(/at most/); // still held: it may have been paid
    chain = 'none';
    const pend2 = await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, MAIN2_ORIGIN)));
    const body2 = { requests: pend2.map((p) => b64url(p.request)) };
    const W2 = '0x' + 'c2'.repeat(20);
    const h2 = encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], { from: W2, nonce: '0x' + '0b'.repeat(32) }) }, resource: pr.resource } as any);
    expect(((await routes['POST /credits/buy'](req(body2, { 'payment-signature': h2 }))) as any).status).toBe(402);
    expect(typeof guard.reserve(W2, 0.1)).toBe('object'); // released: nothing was paid
    expect(guard.ledger()).toEqual([]);
  }, 60_000);
  it('MAIN-all: a facilitator\'s "settled" is checked on the chain first; not seen means no credits, and asking again finds the payment', async () => {
    const d = tmp(), issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const guard = new Main2Guard(path.join(d, 'l'), path.join(d, 'off'), Date.now, { walletUsdPerDay: 1, totalUsdPerDay: 5 });
    let onchain = false; const asked: any[] = [];
    const lookup = { height: async () => 100n, paid: async () => (onchain ? '0x' + 'f'.repeat(64) : undefined), confirm: async (tx: string, q: any) => { asked.push({ tx, ...q }); return onchain; } };
    const f = fac();
    const { routes } = createPayments(issuer, { payTo: PAYTO, network: BASE_MAINNET, allowMainnet: true, facilitator: f as any, guard, lookup, confirmTries: 2, confirmWaitMs: 1 });
    const pend = await Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, MAIN2_ORIGIN)));
    const body = { requests: pend.map((p) => b64url(p.request)) };
    const pr = decodePaymentRequiredHeader(((await routes['POST /credits/buy'](req(body))) as any).headers['payment-required']);
    const W = '0x' + 'c3'.repeat(20);
    const h = encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], { from: W, nonce: '0x' + '0c'.repeat(32) }) }, resource: pr.resource } as any);
    const r1: any = await routes['POST /credits/buy'](req(body, { 'payment-signature': h }));
    expect(r1.status).toBe(503); expect(r1.body.responses).toBeUndefined();
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ from: W, payTo: PAYTO, amount: '100000' });
    expect(asked[0].asset.toLowerCase()).toBe(USDC_BASE.toLowerCase());
    expect(guard.ledger()).toEqual([]);
    onchain = true; // the payment shows on the chain now: the same request gets its credits, booked once, not settled twice
    const r2: any = await routes['POST /credits/buy'](req(body, { 'payment-signature': h }));
    expect(r2.status).toBe(200); expect(r2.body.responses).toHaveLength(PACKS[0].credits);
    expect(f.calls.filter((c) => c === 'settle')).toHaveLength(1);
    expect(guard.ledger()).toHaveLength(1);
  }, 60_000);
  it('refuses to start on mainnet without the guard', async () => {
    expect(() => createPayments({} as any, { payTo: PAYTO, network: BASE_MAINNET, allowMainnet: true })).toThrow(/MAIN2 guard/);
  });
  it('limits hold under parallel purchases; replay, wrong network, wrong amount and the stop pay nothing; test credits are not mainnet credits', async () => {
    const d = tmp();
    const issuer = await CreditIssuer.create({ origin: MAIN2_ORIGIN }), test = await CreditIssuer.create();
    const guard = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'), Date.now, { walletUsdPerDay: 0.1, totalUsdPerDay: 0.3 });
    const f = fac();
    const { routes } = createPayments(issuer, { payTo: PAYTO, network: BASE_MAINNET, allowMainnet: true, facilitator: f as any, guard });
    const buy = routes['POST /credits/buy'];
    const pending = () => Promise.all(Array.from({ length: PACKS[0].credits }, () => prepareToken(issuer.publicKeyBytes, MAIN2_ORIGIN)));
    const p1 = await pending(), body1 = { requests: p1.map((p) => b64url(p.request)) };
    const r402: any = await buy(req(body1));
    const pr = decodePaymentRequiredHeader(r402.headers['payment-required']);
    expect(pr.accepts[0]).toMatchObject({ network: BASE_MAINNET, amount: '100000', payTo: PAYTO });
    expect(pr.accepts[0].asset.toLowerCase()).toBe(USDC_BASE.toLowerCase());
    const made = new Map<string, string>(); // one header per authorization: the same payment sent again is byte for byte the same
    const pay = (from: string, nonce: string, accepted = pr.accepts[0]) => made.get(from + nonce + accepted.network + accepted.amount) ?? made.set(from + nonce + accepted.network + accepted.amount, encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { signature: '0x', authorization: fullAuth(accepted, { from, nonce }) }, resource: pr.resource } as any)).get(from + nonce + accepted.network + accepted.amount)!;
    const W1 = '0x' + 'a1'.repeat(20), W2 = '0x' + 'a2'.repeat(20);
    // two purchases from one wallet at the same moment: the wallet's day allows one
    const p2 = await pending(), body2 = { requests: p2.map((p) => b64url(p.request)) };
    const [x, y]: any[] = await Promise.all([buy(req(body1, { 'payment-signature': pay(W1, '0x' + '01'.repeat(32)) })), buy(req(body2, { 'payment-signature': pay(W1, '0x' + '02'.repeat(32)) }))]);
    expect([x.status, y.status].sort()).toEqual([200, 429]);
    expect(f.calls.filter((c) => c === 'settle').length).toBe(1); // the refused one never reached settlement
    const ok = x.status === 200 ? x : y, okBody = x.status === 200 ? body1 : body2, okPend = x.status === 200 ? p1 : p2, okHeader = x.status === 200 ? pay(W1, '0x' + '01'.repeat(32)) : pay(W1, '0x' + '02'.repeat(32));
    // replay: the same payment again gives the same signatures (lost answer), books nothing new, settles nothing new
    const again: any = await buy(req(okBody, { 'payment-signature': okHeader }));
    expect(again.status).toBe(200); expect(again.body.responses).toEqual(ok.body.responses);
    expect(guard.ledger().length).toBe(1);
    // the same authorization with other token requests: refused
    const p3 = await pending(), body3 = { requests: p3.map((p) => b64url(p.request)) };
    expect(((await buy(req(body3, { 'payment-signature': okHeader }))) as any).status).toBe(402);
    // wrong network or wrong amount in the payment: no match, nothing settled
    const settles = f.calls.length;
    expect(((await buy(req(body3, { 'payment-signature': pay(W2, '0x' + '03'.repeat(32), { ...pr.accepts[0], network: 'eip155:84532' }) }))) as any).status).toBe(402);
    expect(((await buy(req(body3, { 'payment-signature': pay(W2, '0x' + '04'.repeat(32), { ...pr.accepts[0], amount: '1' }) }))) as any).status).toBe(402);
    expect(f.calls.length).toBe(settles);
    // credits work only under their own key and origin
    const tokens = await Promise.all(okPend.map((p, i) => p.finalize(b64urlDecode(ok.body.responses[i]))));
    expect((await test.redeem(tokens.slice(0, 1))).ok).toBe(false);
    expect((await issuer.redeem(tokens.slice(1, 2))).ok).toBe(true);
    const tp = await prepareToken(test.publicKeyBytes), [ts] = await test.issue([tp.request]);
    expect((await issuer.redeem([await tp.finalize(ts)])).ok).toBe(false);
    // the stop: refused before settlement
    guard.stop('by hand');
    const r: any = await buy(req(body3, { 'payment-signature': pay(W2, '0x' + '05'.repeat(32)) }));
    expect(r.status).toBe(429); expect(r.body.error).toMatch(/paused/);
    expect(f.calls.length).toBe(settles + 1); // verify only
  }, 60_000);
});

describe('MAIN2-b: spending credits of several keys', () => {
  it('a spend goes to the key its tokens were made for; mixed kinds and other keys are refused; release frees', async () => {
    const { SpendKeys } = await import('../src/credits.ts');
    const { SHIELDED_CREDIT_ORIGIN } = await import('../../attest/src/credits.ts');
    const main = await CreditIssuer.create(), mainnet = await CreditIssuer.create({ origin: MAIN2_ORIGIN }), sh = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    const make = async (i: CreditIssuer, origin?: string[]) => { const p = await prepareToken(i.publicKeyBytes, origin); const [s] = await i.issue([p.request]); return p.finalize(s); };
    let open = false;
    const spend = new SpendKeys(main, () => (open ? [mainnet] : []));
    const m1 = await make(mainnet, MAIN2_ORIGIN), m2 = await make(mainnet, MAIN2_ORIGIN), t1 = await make(main), s1 = await make(sh, SHIELDED_CREDIT_ORIGIN);
    expect((await spend.redeem([m1])).ok).toBe(false); // gate closed: mainnet credits do not spend
    open = true;
    expect((await spend.redeem([t1, m2])).reason).toMatch(/two kinds/);
    const r = await spend.redeem([m1, m2]);
    expect(r.ok).toBe(true);
    expect((await spend.redeem([m1])).ok).toBe(false); // spent
    spend.release(r.ids!, r.key);
    expect((await spend.redeem([m1])).ok).toBe(true);
    expect((await spend.redeem([t1])).ok).toBe(true);
    expect((await spend.redeem([s1])).ok).toBe(false); // Shielded credits never pay Verified answers
  });
});

describe('X402-mainnet: lost sales below 0.10 USD are matched by their nonce', () => {
  const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bb'.repeat(20), N1 = '0x' + '01'.repeat(32), N2 = '0x' + '02'.repeat(32);
  const b = (tx: string, usd: number) => ({ at: '2026-12-25T10:00:00.000Z', from: A, usd, tx, credits: 0 });
  it('intend: written once before settlement, kept across a restart, refused for bad input or an unwritable file', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'));
    expect(g.intentFile).toBe(path.join(d, 'ledger-intents.jsonl'));
    expect(g.intend(A.toUpperCase().replace('0X', '0x'), N1, 0.01)).toBe(true);
    expect(g.intend(A, N1, 0.01)).toBe(true);                      // the same payment asked again: no second line
    expect(g.intents()).toEqual([{ at: expect.any(String), from: A, nonce: N1, usd: 0.01 }]);
    expect(fs.statSync(g.intentFile).mode & 0o777).toBe(0o600);
    const again = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off'));
    expect(again.intend(A, N1, 0.01)).toBe(true); expect(again.intents()).toHaveLength(1);
    for (const [f, n] of [['nope', N1], [A, '0x12'], [A, 'x'.repeat(66)]]) expect(g.intend(f, n, 0.01)).toBe(false);
    const ro = tmp(); fs.writeFileSync(path.join(ro, 'ledger-intents.jsonl'), ''); fs.chmodSync(ro, 0o500);
    const g2 = new Main2Guard(path.join(ro, 'sub', 'ledger.jsonl'), path.join(ro, 'off'));
    expect(g2.intend(A, N2, 0.01)).toBe(false);                    // cannot be recorded: the caller settles nothing
    fs.chmodSync(ro, 0o700);
  });
  it('an unbooked 0.01 or 0.05 transfer r0 tried to settle stops sales and goes to the refund list; dust r0 never asked for does not', () => {
    const i = [{ at: '', from: A, nonce: N1, usd: 0.01 }, { at: '', from: B, nonce: N2, usd: 0.05 }];
    const lost = reconcile([b('0x1', 0.01)], [{ tx: '0x1', from: A, usd: 0.01 }, { tx: '0x2', from: A, usd: 0.01, nonce: N1 }, { tx: '0x3', from: B, usd: 0.05, nonce: N2.toUpperCase().replace('0X', '0x') }], 0.1, i);
    expect(lost).toMatchObject({ ok: false, unbooked: ['0x2', '0x3'], small: [] });
    // the same small transfers without r0's nonce (a gift, dust, another wallet's nonce) are listed only
    const dust = reconcile([], [{ tx: '0x4', from: A, usd: 0.01 }, { tx: '0x5', from: B, usd: 0.05, nonce: N1 }, { tx: '0x6', from: A, usd: 0.01, nonce: N2 }], 0.1, i);
    expect(dust).toMatchObject({ ok: true, unbooked: [], small: ['0x4', '0x5', '0x6'] });
    // a booked 0.01 sale matches transaction by transaction; less onchain than booked still stops
    expect(reconcile([b('0x7', 0.01)], [{ tx: '0x7', from: A, usd: 0.01 }]).ok).toBe(true);
    expect(reconcile([b('0x7', 0.05)], [{ tx: '0x7', from: A, usd: 0.01 }])).toMatchObject({ ok: false, mismatched: ['0x7'] });
    expect(reconcile([b('0x8', 0.01)], [])).toMatchObject({ ok: false, missing: ['0x8'] });
  });
  it('runReconcile uses the guard\'s intents: a lost 0.01 job sale stops sales and is put on the refund list', () => {
    const d = tmp(), g = new Main2Guard(path.join(d, 'ledger.jsonl'), path.join(d, 'off')), refunds = path.join(d, 'refunds.txt');
    g.intend(A, N1, 0.01);
    const r = runReconcile(g, [{ tx: '0x' + 'cd'.repeat(32), from: A, usd: 0.01, nonce: N1 }], refunds);
    expect(r.ok).toBe(false);
    expect(g.stopped()).toMatch(/1 received not booked/);
    expect(fs.readFileSync(refunds, 'utf8')).toContain('0x' + 'cd'.repeat(32));
  });
  it('addNonces reads the nonce of unbooked transfers from their receipts, only USDC and only the payer\'s own', async () => {
    const { addNonces } = await import('../src/main2.ts');
    const { encodeEventTopics } = await import('viem');
    const USED = { type: 'event', name: 'AuthorizationUsed', inputs: [{ name: 'authorizer', type: 'address', indexed: true }, { name: 'nonce', type: 'bytes32', indexed: true }] } as const;
    const log = (address: string, who: string, nonce: string) => ({ address, data: '0x', topics: encodeEventTopics({ abi: [USED], eventName: 'AuthorizationUsed', args: { authorizer: who as any, nonce: nonce as any } }), blockNumber: 1n, transactionHash: '0x', logIndex: 0, transactionIndex: 0, blockHash: '0x', removed: false });
    const receipts: Record<string, any> = {
      ['0x' + '01'.repeat(32)]: { logs: [log(USDC_BASE, A, N1)] },
      ['0x' + '02'.repeat(32)]: { logs: [log('0x' + '99'.repeat(20), B, N2)] },        // not USDC
      ['0x' + '03'.repeat(32)]: { logs: [log(USDC_BASE, A, N2)] },                      // another payer's authorization
    };
    const asked: string[] = [];
    const client = { async getTransactionReceipt({ hash }: any) { asked.push(hash); if (!receipts[hash]) throw new Error('not found'); return receipts[hash]; } };
    const got = await addNonces(client, [{ tx: '0x' + '01'.repeat(32), from: A, usd: 0.01 }, { tx: '0x' + '02'.repeat(32), from: B, usd: 0.01 }, { tx: '0x' + '03'.repeat(32), from: B, usd: 0.01 }, { tx: '0x' + '04'.repeat(32), from: A, usd: 1 }], [b('0x' + '04'.repeat(32), 1)]);
    expect(got.map((r) => r.nonce)).toEqual([N1, undefined, undefined, undefined]);
    expect(asked).not.toContain('0x' + '04'.repeat(32));          // booked: not looked up
    await expect(addNonces(client, [{ tx: '0x' + '05'.repeat(32), from: A, usd: 0.01 }], [])).rejects.toThrow(); // unreadable: tried next hour
  });
});
