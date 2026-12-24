// Self-review B (2026-12-24): attacks on blind credits (Privacy Pass type 2) and on the client's payment check.
// `finding(...)` = a FINDING: the secure property does not hold today (it.fails passes). SECB_STRICT=1 runs them as
// plain tests to see each fail at its intended assertion. Plain `it` = regression: the attack is stopped today.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CreditIssuer, FileSpentStore, SpendKeys } from '../../src/credits.ts';
import { MAIN2_ORIGIN } from '../../src/main2.ts';
import { prepareToken, ORIGIN_INFO, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, PROGRAM_TICKET_ORIGIN } from '../../../attest/src/credits.ts';
import { checkPaymentRequest } from '../../../attest/src/payCheck.ts';

const finding = process.env.SECB_STRICT === '1' ? it : it.fails;

/** A token whose nonce the attacker picks: the issuer never sees the nonce (blinded), so a client can reuse it under
 *  several keys. The library takes the nonce from crypto.getRandomValues(new Uint8Array(32)). */
async function token(issuer: CreditIssuer, origin: string[], nonce?: number): Promise<string> {
  const real = crypto.getRandomValues.bind(crypto);
  const spy = nonce === undefined ? undefined : vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: any) => (a?.length === 32 ? (a.fill(nonce), a) : real(a))) as any);
  try {
    const p = await prepareToken(issuer.publicKeyBytes, origin);
    spy?.mockRestore();
    const [resp] = await issuer.issue([p.request]);
    return p.finalize(resp);
  } finally { spy?.mockRestore(); }
}

describe('secB credits: one kind is never spent as another', () => {
  it('a token verifies only under the key and origin it was made for', async () => {
    const kinds: [string, string[]][] = [['free/test', ORIGIN_INFO], ['mainnet', MAIN2_ORIGIN], ['shielded credit', SHIELDED_CREDIT_ORIGIN], ['ticket', TICKET_ORIGIN], ['program ticket', PROGRAM_TICKET_ORIGIN]];
    const issuers = await Promise.all(kinds.map(([, o]) => CreditIssuer.create({ origin: o })));
    const toks = await Promise.all(issuers.map((i, k) => token(i, kinds[k][1])));
    for (let a = 0; a < issuers.length; a++) for (let b = 0; b < issuers.length; b++) {
      const v = await issuers[a].check([toks[b]]);
      expect(v.ok, `${kinds[b][0]} token at the ${kinds[a][0]} key`).toBe(a === b);
    }
    // a token signed by key A but claiming origin B (attacker-built challenge) fails at B (signature) and at A (challenge)
    const forged = await token(issuers[0], MAIN2_ORIGIN);
    expect((await issuers[0].check([forged])).reason).toBe('wrong challenge');
    expect((await issuers[1].check([forged])).reason).toBe('invalid token');
    // mixing kinds in one message is refused
    const spend = new SpendKeys(issuers[0], () => [issuers[1]]);
    expect((await spend.redeem([toks[0], toks[1]])).ok).toBe(false);
  }, 60_000);

  it('double spend: in parallel, and after a restart (spent list on disk)', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-secB-')), keyFile = path.join(d, 'k.json'), spent = path.join(d, 'spent.txt');
    const i1 = await CreditIssuer.create({ keyFile, spent: new FileSpentStore(spent) });
    const t = await token(i1, ORIGIN_INFO);
    const rs = await Promise.all(Array.from({ length: 8 }, () => i1.redeem([t])));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const i2 = await CreditIssuer.create({ keyFile, spent: new FileSpentStore(spent) }); // restart
    expect((await i2.redeem([t])).ok).toBe(false);
    // the same token twice in one message counts once, and is refused
    const u = await token(i2, ORIGIN_INFO);
    expect((await i2.redeem([u, u])).ok).toBe(false);
  }, 60_000);

  it('FIXED (SEC-self), was FINDING high (once MAIN2 is open): giving back a failed free-credit spend does not un-spend a mainnet credit with the same nonce', async () => {
    const free = await CreditIssuer.create(), main = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
    const spend = new SpendKeys(free, () => [main]); // server.ts: spendKeys: () => (mainIssuer ? [mainIssuer] : [])
    const paid = await token(main, MAIN2_ORIGIN, 7);   // one bought mainnet credit
    const gratis = await token(free, ORIGIN_INFO, 7);  // one free credit with the SAME nonce (chosen by the client)
    expect((await spend.redeem([paid])).ok).toBe(true);  // a real answer, paid
    expect((await spend.redeem([paid])).ok).toBe(false); // spent
    // a message with the free credit that the upstream refuses (garbage sealed body -> status >= 400): app.ts calls
    // spend.release(red.ids) and SpendKeys.release deletes the id from EVERY key's spent list
    const red = await spend.redeem([gratis]);
    expect(red.ok).toBe(true);
    spend.release(red.ids!, red.key); // SEC-self: release names the key that redeemed
    // before the fix: the paid credit is spendable again; repeat forever -> unlimited answers for one mainnet credit
    expect((await spend.redeem([paid])).ok).toBe(false);
  }, 60_000);
});

describe('secB client payment check (attest/src/payCheck.ts)', () => {
  const good = { scheme: 'exact', network: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', amount: '100000', maxTimeoutSeconds: 300, payTo: '0xd3a062b3753Cda79375A11cb62444FE7aC0890a3' };
  const pr = (a: object, more: object[] = []) => ({ x402Version: 2, accepts: [{ ...good, ...a }, ...more] });
  const evil = '0x' + '66'.repeat(20);
  it('refuses another payee, token, amount, network, a long window or a second option from app.r0.computer', () => {
    expect(() => checkPaymentRequest(pr({}), 'p100', 'app.r0.computer')).not.toThrow();
    for (const a of [{ payTo: evil }, { asset: evil }, { amount: '100001' }, { amount: '1000000' }, { network: 'eip155:8453' }, { scheme: 'upto' }, { maxTimeoutSeconds: 86400 }])
      expect(() => checkPaymentRequest(pr(a), 'p100', 'app.r0.computer'), JSON.stringify(a)).toThrow(/nothing was signed/);
    expect(() => checkPaymentRequest(pr({}, [{ ...good, payTo: evil }]), 'p100', 'app.r0.computer')).toThrow();
    // mainnet: refused from r0's host while no mainnet payee is pinned
    expect(() => checkPaymentRequest(pr({ network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }), 'p100', 'app.r0.computer', 'main')).toThrow();
  });
  it('FIXED (SEC-self), was FINDING low: r0\'s other API host (api.r0.computer, used by /v1 and the agent demo) is held to the pinned payee too', () => {
    expect(() => checkPaymentRequest(pr({ payTo: evil }), 'p100', 'api.r0.computer')).toThrow();
  });
});
