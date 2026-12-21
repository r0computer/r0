import { describe, it, expect } from 'vitest';
import { createPayments, PACKS } from '../src/x402.ts';
import { CreditIssuer } from '../src/credits.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';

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
    const payload = { x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: {} }, resource: pr.resource } as any;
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
});
