import { describe, it, expect } from 'vitest';
import { CreditIssuer, type SpentStore } from '../src/credits.ts';
import { prepareToken, decodeToken } from '../../attest/src/credits.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';

class SpyStore implements SpentStore { ids: string[] = []; has(i: string) { return this.ids.includes(i); } add(i: string) { this.ids.push(i); } }

async function buy(issuer: CreditIssuer, n: number, serverLog: string[]) {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes)));
  const reqs = pend.map((p) => p.request);
  serverLog.push(...reqs.map(bytesToHex));             // everything the issuer sees at purchase
  const resps = await issuer.issue(reqs);
  serverLog.push(...resps.map(bytesToHex));            // everything it sends back
  return Promise.all(pend.map((p, i) => p.finalize(resps[i])));
}

describe('unlinkable credits (Privacy Pass blind RSA)', () => {
  it('issues tokens that redeem once', async () => {
    const iss = await CreditIssuer.create();
    const [t] = await buy(iss, 1, []);
    expect((await iss.redeem([t])).ok).toBe(true);
    expect(await iss.redeem([t])).toEqual({ ok: false, reason: 'token already spent' });
  });
  it('requests at the same moment that share tokens: one goes through, the others burn nothing', async () => {
    const iss = await CreditIssuer.create();
    const [a, b, ...own] = await buy(iss, 12, []);
    const r = await Promise.all(own.map((t) => iss.redeem([a, b, t])));
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(r.filter((x) => !x.ok).every((x) => x.reason === 'token already spent')).toBe(true);
    // Only the tokens of the one that went through are spent.
    const after = await Promise.all(own.map((t) => iss.redeem([t])));
    expect(after.filter((x) => x.ok)).toHaveLength(own.length - 1);
  });
  it('rejects forged and foreign-issuer tokens', async () => {
    const a = await CreditIssuer.create(), b = await CreditIssuer.create();
    const [t] = await buy(b, 1, []);
    expect((await a.redeem([t])).ok).toBe(false);
    const bytes = Buffer.from(t, 'base64url'); bytes[bytes.length - 1] ^= 1;
    expect((await b.redeem([bytes.toString('base64url')])).ok).toBe(false);
  });
  it('server cannot link a spent token to its purchase', async () => {
    const store = new SpyStore();
    const iss = await CreditIssuer.create({ spent: store });
    const purchaseLog: string[] = [];
    const alice = await buy(iss, 3, purchaseLog);
    const bob = await buy(iss, 3, purchaseLog);
    // Redemption view: the token bytes and what the server stores.
    for (const t of [...bob, ...alice]) expect((await iss.redeem([t])).ok).toBe(true);
    const redemptionView = [...alice, ...bob].map((t) => {
      const tok = decodeToken(t);
      return [bytesToHex(tok.authInput.nonce), bytesToHex(tok.authenticator), bytesToHex(tok.serialize())];
    }).flat().concat(store.ids);
    // 1. No value seen at redemption (nonce, signature, token, stored id) appears in anything seen at purchase,
    //    not even as a 16-byte substring.
    for (const v of redemptionView) for (const p of purchaseLog) {
      for (let i = 0; i + 32 <= v.length; i += 32) expect(p.includes(v.slice(i, i + 32))).toBe(false);
    }
    // 2. Every token verifies under the same single key, so the key does not partition users.
    // 3. Stored state is only sha256(nonce): no time, IP, purchase id or amount.
    expect(store.ids.every((x) => /^[0-9a-f]{64}$/.test(x))).toBe(true);
    // 4. A token can be "explained" by either purchase: the blinding factor is uniformly random, so for each
    //    (blinded request, token) pair there exists a blinding r mapping one to the other. We check the
    //    observable consequence: blinded requests are statistically independent of tokens (no shared prefix).
    const reqPrefixes = new Set(purchaseLog.map((p) => p.slice(8, 24)));
    for (const t of alice.concat(bob)) expect(reqPrefixes.has(bytesToHex(decodeToken(t).authenticator).slice(0, 16))).toBe(false);
  });
});

describe('perfect blindness (math check)', () => {
  it('every spent token is consistent with every purchase: a blinding factor exists for each pairing', async () => {
    const iss = await CreditIssuer.create();
    const log: string[] = [];
    const toks = await buy(iss, 2, log);
    const toks2 = await buy(iss, 2, log);
    const all = [...toks, ...toks2];
    const reqs = log.filter((_, i) => i % 4 < 2).map((h) => h); // requests (first 2 of each 4-entry batch)
    const sigs = log.filter((_, i) => i % 4 >= 2);
    const jwk = (await iss.publicJwk()) as any;
    const big = (b: string | Uint8Array) => BigInt('0x' + (typeof b === 'string' ? b : Buffer.from(b).toString('hex')));
    const n = big(Buffer.from(jwk.n, 'base64url')), e = big(Buffer.from(jwk.e, 'base64url'));
    const pow = (b: bigint, x: bigint) => { let r = 1n; b %= n; while (x > 0n) { if (x & 1n) r = (r * b) % n; b = (b * b) % n; x >>= 1n; } return r; };
    const inv = (a: bigint) => { let [o, r] = [a % n, n], [s, t] = [1n, 0n]; while (r) { const q = o / r; [o, r] = [r, o - q * r]; [s, t] = [t, s - q * t]; } return ((s % n) + n) % n; };
    // TokenRequest = type(2) | key_id(1) | blinded_msg ; TokenResponse = blind_sig
    const blinded = reqs.map((h) => big(h.slice(6)));
    const bsig = sigs.map((h) => big(h));
    for (const t of all) {
      const s = big(decodeToken(t).authenticator);
      const em = pow(s, e);
      for (let i = 0; i < blinded.length; i++) {
        const r = (bsig[i] * inv(s)) % n;            // candidate blinding factor for pairing (purchase i, token t)
        expect((em * pow(r, e)) % n).toBe(blinded[i]); // it reproduces exactly what the issuer saw
      }
    }
  });
});
