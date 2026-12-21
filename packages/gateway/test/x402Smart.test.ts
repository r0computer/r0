import { describe, it, expect } from 'vitest';
import { isSmartPayment, routeSmartPayments, SMART_FACTORY } from '../src/x402Smart.ts';
import { createPayments } from '../src/x402.ts';

const eoaSig = '0x' + 'ab'.repeat(65);
const smartSig = '0x' + 'ab'.repeat(400);
const pl = (signature: string) => ({ payload: { signature, authorization: {} } });

describe('P4e: passkey-account payments are settled by r0 itself', () => {
  it('tells smart-account signatures from plain wallet signatures', () => {
    expect(isSmartPayment(pl(eoaSig))).toBe(false);
    expect(isSmartPayment(pl(smartSig))).toBe(true);
    expect(isSmartPayment(pl('0xzz' + 'ab'.repeat(400)))).toBe(false);
    expect(isSmartPayment({})).toBe(false);
    expect(SMART_FACTORY).toMatch(/^0x[0-9a-f]{40}$/);
  });

  it('routes smart payments to r0, others to the public facilitator; supported kinds fall back', async () => {
    const seen: string[] = [];
    const mk = (name: string, up = true) => ({
      verify: async () => { seen.push(name + ':verify'); return { isValid: true } as any; },
      settle: async () => { seen.push(name + ':settle'); return { success: true } as any; },
      getSupported: async () => { if (!up) throw new Error('down'); return { kinds: [{ name }] } as any; },
    });
    const f = routeSmartPayments(mk('pub'), mk('r0'));
    await f.verify(pl(eoaSig) as any, {} as any); await f.settle(pl(eoaSig) as any, {} as any);
    await f.verify(pl(smartSig) as any, {} as any); await f.settle(pl(smartSig) as any, {} as any);
    expect(seen).toEqual(['pub:verify', 'pub:settle', 'r0:verify', 'r0:settle']);
    expect((await routeSmartPayments(mk('pub', false), mk('r0')).getSupported() as any).kinds[0].name).toBe('r0');
  });

  it('the packs route says whether passkey accounts can pay', async () => {
    const issuer = { issue: async () => [] } as any;
    const fac = { verify: async () => ({}), settle: async () => ({}), getSupported: async () => ({ kinds: [], extensions: [], signers: {} }) } as any;
    const body = async (p: ReturnType<typeof createPayments>) => JSON.parse(JSON.stringify((await p.routes['GET /credits/packs']({} as any)).body ?? {}));
    const on = await body(createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac, smart: fac }));
    const off = await body(createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac }));
    expect(on.smartAccounts).toBe(true);
    expect(off.smartAccounts).toBe(false);
  });
});
