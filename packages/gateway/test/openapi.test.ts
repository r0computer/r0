import { describe, it, expect } from 'vitest';
import { openApiDoc } from '../src/openapi.ts';
import { createPayments, PACKS } from '../src/x402.ts';
import { CreditIssuer } from '../src/credits.ts';
import { decodePaymentRequiredHeader } from '@x402/core/http';

const fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; }, async verify() { throw new Error('no'); }, async settle() { throw new Error('no'); } };
const probe = (path: string) => ({ method: 'POST', path, query: new URLSearchParams(), headers: {}, body: new Uint8Array(), via: 'direct' as const });

describe('X-openapi', () => {
  const doc: any = openApiDoc({ network: 'eip155:84532', prefix: '/credits', packs: PACKS });

  it('has the top-level fields x402scan requires', () => {
    expect(doc.openapi).toMatch(/^3\.1\./);
    for (const k of ['title', 'version', 'x-guidance']) expect(typeof doc.info[k]).toBe('string');
    expect(doc.info['x-guidance']).toMatch(/@r0computer\/sdk/);
    expect(doc.info['x-guidance']).toMatch(/Base Sepolia/);
    expect(Object.keys(doc.paths).length).toBeGreaterThan(0);
  });

  it('paid operations: fixed USD price, x402 protocol, 402 response, input and output schemas; free routes security []', () => {
    for (const p of PACKS) {
      const op = doc.paths[`/credits/buy/${p.id}`].post;
      expect(op['x-payment-info']).toEqual({ price: { mode: 'fixed', currency: 'USD', amount: p.usd.toFixed(6) }, protocols: [{ x402: {} }] });
      expect(op.responses['402']).toBeTruthy();
      const inp = op.requestBody.content['application/json'].schema;
      expect(inp.properties.requests.minItems).toBe(p.credits);
      expect(inp.properties.requests.maxItems).toBe(p.credits);
      expect(op.responses['200'].content['application/json'].schema.properties.responses).toBeTruthy();
      expect(op.security).toBeUndefined();
    }
    for (const [path, item] of Object.entries<any>(doc.paths)) {
      if (path.includes('/buy/')) continue;
      expect(item.get.security).toEqual([]);
      expect(item.get['x-payment-info']).toBeUndefined();
    }
    expect(JSON.stringify(doc)).not.toMatch(/shielded/i); // paid Shielded credits stay invite-only
  });

  it('every listed paid path answers an empty probe with 402 whose atomic amount equals the listed USD price', async () => {
    const issuer = await CreditIssuer.create();
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
    for (const [path, item] of Object.entries<any>(doc.paths)) {
      if (!item.post) continue;
      const r: any = await routes[`POST ${path}`](probe(path));
      expect(r.status).toBe(402);
      const pr = decodePaymentRequiredHeader(r.headers['payment-required']);
      expect(pr.accepts[0].network).toBe('eip155:84532');
      expect(Number(pr.accepts[0].amount) / 1e6).toBe(Number(item.post['x-payment-info'].price.amount));
      expect(pr.resource.url).toBe(`https://app.r0.computer/api${path}`);
    }
  });

  it('the query form keeps working and its resource URL is unchanged', async () => {
    const issuer = await CreditIssuer.create();
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
    const r: any = await routes['POST /credits/buy']({ ...probe('/credits/buy'), query: new URLSearchParams('pack=p500') });
    expect(decodePaymentRequiredHeader(r.headers['payment-required']).resource.url).toBe('https://app.r0.computer/api/credits/buy?pack=p500');
    expect(((await routes['POST /credits/buy'](probe('/credits/buy'))) as any).status).toBe(400); // no pack: still 400
  });

  it('mainnet variant lists only /credits/base paths and names Base', () => {
    const m: any = openApiDoc({ network: 'eip155:8453', prefix: '/credits/base', packs: PACKS });
    const paid = Object.keys(m.paths).filter((k) => m.paths[k].post);
    expect(paid).toEqual(PACKS.map((p) => `/credits/base/buy/${p.id}`));
    expect(m.info['x-guidance']).not.toMatch(/Sepolia/);
  });
});

describe('X402-live: the paid jobs in openapi.json', () => {
  it('lists check, notary and report on the test network at the prices in x402Prices.ts, each with its free GET', async () => {
    const { JOB_DOCS } = await import('../src/openapi.ts');
    const { PRICES } = await import('../src/x402Prices.ts');
    const doc: any = openApiDoc({ network: 'eip155:84532', prefix: '/credits', packs: PACKS, jobs: JOB_DOCS(PRICES) });
    for (const id of ['check', 'notary', 'report'] as const) {
      const op = doc.paths[`/${id}`].post;
      expect(op['x-payment-info']).toEqual({ price: { mode: 'fixed', currency: 'USD', amount: PRICES[id].usd.toFixed(6) }, protocols: [{ x402: {} }], network: 'eip155:84532', testNetwork: true });
      expect(op.summary).toMatch(/test network/);
      expect(op.responses['402']).toBeTruthy();
      expect(op.requestBody.content['application/json'].schema.additionalProperties).toBe(false);
      expect(doc.paths[`/${id}`].get.security).toEqual([]);
    }
    expect(doc.paths['/notary/proof'].get.security).toEqual([]);
    expect(doc.info.title).toBe('r0 x402 shelf');
    expect(doc.info['x-guidance']).toMatch(/POST \/report \$0\.05/);
    // the mainnet variant (MAIN2 on) still sells the jobs on the test network only, and says so
    const m: any = openApiDoc({ network: 'eip155:8453', prefix: '/credits/base', packs: PACKS, jobs: JOB_DOCS(PRICES) });
    expect(m.paths['/notary'].post['x-payment-info'].network).toBe('eip155:84532');
    expect(m.paths['/notary/base']).toBeUndefined();
    // X402-live (b): with MAIN2 on, the jobs are also listed at /<job>/base on Base
    const on: any = openApiDoc({ network: 'eip155:8453', prefix: '/credits/base', packs: PACKS, jobs: JOB_DOCS(PRICES), jobsMain: true });
    for (const id of ['check', 'notary', 'report']) {
      expect(on.paths[`/${id}/base`].post['x-payment-info']).toMatchObject({ network: 'eip155:8453', testNetwork: false });
      expect(on.paths[`/${id}/base`].post.summary).not.toMatch(/test/);
      expect(on.paths[`/${id}`].post['x-payment-info'].testNetwork).toBe(true);
    }
    expect(JSON.stringify(doc)).not.toMatch(/shielded/i);
  });
});
