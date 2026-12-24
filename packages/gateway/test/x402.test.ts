import { describe, it, expect } from 'vitest';
import { createPayments, PACKS } from '../src/x402.ts';
import { CreditIssuer } from '../src/credits.ts';
import { prepareToken, SHIELDED_CREDIT_ORIGIN } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

const fakeFacilitator = (ok = true) => ({
  calls: [] as string[],
  async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
  async verify() { this.calls.push('verify'); return { isValid: ok, invalidReason: ok ? undefined : 'insufficient_funds', payer: '0xabc' } as any; },
  async settle() { this.calls.push('settle'); return { success: true, transaction: '0xtx', network: 'eip155:84532', payer: '0xabc' } as any; },
});

function req(query: string, body: object, headers: Record<string, string> = {}) {
  return { method: 'POST', path: '/credits/buy', query: new URLSearchParams(query), headers, body: new TextEncoder().encode(JSON.stringify(body)), via: 'direct' as const };
}

describe('x402 credit purchase', () => {
  it('refuses mainnet unless explicitly allowed', async () => {
    expect(() => createPayments({} as any, { payTo: '0x' + '11'.repeat(20), network: 'eip155:8453' })).toThrow(/Base Sepolia/);
  });
  it('402 -> pay -> blinded credits; invalid payment issues nothing', async () => {
    const issuer = await CreditIssuer.create();
    const fac = fakeFacilitator();
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
    const pack = PACKS[0];
    const pend = await Promise.all(Array.from({ length: pack.credits }, () => prepareToken(issuer.publicKeyBytes)));
    const body = { requests: pend.map((p) => b64url(p.request)) };
    const r402: any = await routes['POST /credits/buy'](req('pack=p100', body));
    expect(r402.status).toBe(402);
    const pr = decodePaymentRequiredHeader(r402.headers['payment-required']);
    expect(pr.accepts[0].network).toBe('eip155:84532');
    expect(pr.accepts[0].amount).toBe('100000'); // 0.10 USDC, 6 decimals
    const payload = { x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) }, resource: pr.resource } as any;
    const ok: any = await routes['POST /credits/buy'](req('pack=p100', body, { 'payment-signature': encodePaymentSignatureHeader(payload) }));
    expect(ok.status).toBe(200);
    expect(fac.calls).toEqual(['verify', 'settle']);
    const tokens = await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(ok.body.responses[i]))));
    expect((await issuer.redeem(tokens.slice(0, 3))).ok).toBe(true);
    const bad = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fakeFacilitator(false) as any });
    const no: any = await bad.routes['POST /credits/buy'](req('pack=p100', body, { 'payment-signature': encodePaymentSignatureHeader(payload) }));
    expect(no.status).toBe(402);
    expect(no.body.responses).toBeUndefined();
  });
  it('X-402first: no payment header -> 402 whatever the body (directory probes); with a payment the body is checked first', async () => {
    const issuer = await CreditIssuer.create();
    const fac = fakeFacilitator();
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
    const empty = { ...req('pack=p100', {}), body: new Uint8Array() };
    const probe: any = await routes['POST /credits/buy'](empty);
    expect(probe.status).toBe(402);
    const pr = decodePaymentRequiredHeader(probe.headers['payment-required']);
    expect(pr.accepts[0].amount).toBe('100000');
    for (const b of [{}, { requests: ['x'] }]) expect(((await routes['POST /credits/buy'](req('pack=p500', b))) as any).status).toBe(402);
    expect(((await routes['POST /credits/buy'](req('pack=nope', {}))) as any).status).toBe(400); // unknown pack stays 400
    const payload = { x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) }, resource: pr.resource } as any;
    const h = { 'payment-signature': encodePaymentSignatureHeader(payload) };
    expect(((await routes['POST /credits/buy']({ ...req('pack=p100', {}, h), body: new TextEncoder().encode('not json') })) as any).status).toBe(400);
    expect(((await routes['POST /credits/buy'](req('pack=p100', { requests: ['x'] }, h))) as any).status).toBe(400);
    expect(fac.calls).toEqual([]); // nothing verified or settled for a bad body
  });
  it('S1f: kind=shielded signs with the Shielded credit key; off without it; one payment never gets both keys', async () => {
    const issuer = await CreditIssuer.create(), sIssuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    let on = false;
    const auth = { from: '0x' + '22'.repeat(20), nonce: '0x' + '33'.repeat(32) };
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fakeFacilitator() as any, shielded: () => (on ? sIssuer : undefined) });
    const pack = PACKS[0];
    const pend = await Promise.all(Array.from({ length: pack.credits }, () => prepareToken(sIssuer.publicKeyBytes, SHIELDED_CREDIT_ORIGIN)));
    const body = { requests: pend.map((p) => b64url(p.request)) };
    expect((await routes['POST /credits/buy'](req('pack=p100&kind=shielded', body)) as any).status).toBe(404); // Shielded off: not on sale
    expect((await routes['POST /credits/buy'](req('pack=p100&kind=other', body)) as any).status).toBe(400);
    on = true;
    const r402: any = await routes['POST /credits/buy'](req('pack=p100&kind=shielded', body));
    expect(r402.status).toBe(402);
    const pr = decodePaymentRequiredHeader(r402.headers['payment-required']);
    expect(pr.resource.url).toContain('kind=shielded');
    expect(pr.resource.description).toBe('100 r0 Shielded credits');
    const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], auth) }, resource: pr.resource } as any);
    const ok: any = await routes['POST /credits/buy'](req('pack=p100&kind=shielded', body, { 'payment-signature': header }));
    expect(ok.status).toBe(200);
    const tokens = await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(ok.body.responses[i]))));
    expect((await sIssuer.redeem(tokens.slice(0, 2))).ok).toBe(true);
    expect((await issuer.redeem(tokens.slice(2, 3))).ok).toBe(false); // not a Verified credit
    // the same payment sent again as a Verified purchase: refused, it paid for the Shielded request
    const vPend = await Promise.all(Array.from({ length: pack.credits }, () => prepareToken(issuer.publicKeyBytes)));
    const vBody = { requests: vPend.map((p) => b64url(p.request)) };
    const again: any = await routes['POST /credits/buy'](req('pack=p100', vBody, { 'payment-signature': header }));
    expect(again.status).toBe(402);
    expect(again.body.responses).toBeUndefined();
    // and the same Shielded request again is answered again (lost answer), not paid twice
    const same: any = await routes['POST /credits/buy'](req('pack=p100&kind=shielded', body, { 'payment-signature': header }));
    expect(same.status).toBe(200);
    expect(same.body.responses).toEqual(ok.body.responses);
  }, 30_000); // 200 blinded requests and two RSA keys
});
