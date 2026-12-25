import { describe, it, expect } from 'vitest';
import { BAZAAR_RESOURCE, bazaarExtension } from '../src/bazaar.ts';
import { createPayments, PACKS } from '../src/x402.ts';
import { CreditIssuer } from '../src/credits.ts';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

// A strict checker for the JSON Schema subset the extension uses. Any keyword it does not implement fails the test,
// so it cannot pass a schema it does not understand.
const KNOWN = new Set(['$schema', 'type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'pattern', 'description']);
function check(schema: any, v: any, at = '$'): string[] {
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) return [`${at}: unsupported keyword ${k}`];
  const e: string[] = [];
  const t = schema.type;
  const typeOk = t === undefined || (t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : t === 'array' ? Array.isArray(v) : typeof v === t);
  if (!typeOk) return [`${at}: expected ${t}`];
  if ('const' in schema && v !== schema.const) e.push(`${at}: not ${schema.const}`);
  if (schema.enum && !schema.enum.includes(v)) e.push(`${at}: not in enum`);
  if (schema.pattern && !new RegExp(schema.pattern).test(v)) e.push(`${at}: pattern`);
  if (t === 'object') {
    for (const r of schema.required ?? []) if (!(r in v)) e.push(`${at}.${r}: missing`);
    for (const [k, val] of Object.entries(v)) {
      const sub = schema.properties?.[k];
      if (sub) e.push(...check(sub, val, `${at}.${k}`));
      else if (schema.additionalProperties === false) e.push(`${at}.${k}: not allowed`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') e.push(...check(schema.additionalProperties, val, `${at}.${k}`));
    }
  }
  if (t === 'array' && schema.items) v.forEach((x: any, i: number) => e.push(...check(schema.items, x, `${at}[${i}]`)));
  return e;
}
const printable = (s: string) => /^[\x20-\x7e]+$/.test(s);
const fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; }, async verify() { return { isValid: true, payer: '0xabc' } as any; }, async settle() { return { success: true, transaction: '0xtx', network: 'eip155:84532', payer: '0xabc' } as any; } };
const probe = (path: string, query = '') => ({ method: 'POST', path, query: new URLSearchParams(query), headers: {}, body: new Uint8Array(), via: 'direct' as const });

describe('X-bazaar', () => {
  it('resource metadata passes the spec validation rules', () => {
    const { serviceName, tags, iconUrl } = BAZAAR_RESOURCE;
    expect(printable(serviceName) && serviceName.length <= 32).toBe(true);
    expect(tags.length).toBeLessThanOrEqual(5);
    for (const t of tags) expect(printable(t) && t.length <= 32).toBe(true);
    expect(new Set(tags.map((t) => t.toLowerCase())).size).toBe(tags.length);
    const u = new URL(iconUrl);
    expect(u.protocol).toBe('https:');
    expect(u.username + u.password).toBe('');
    expect(iconUrl.length).toBeLessThanOrEqual(2048);
    expect(u.hostname).not.toMatch(/^[\d.]+$|^\[|^0x|^localhost/i);
    expect(u.pathname).toMatch(/\.png$/);
  });

  it('info validates against its own schema, which follows the spec (2020-12, http POST, no external refs)', () => {
    for (const p of PACKS) {
      const { info, schema } = bazaarExtension(p.credits).bazaar;
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(schema.required).toContain('input');
      expect(schema.properties.input.properties.type.const).toBe('http');
      expect(schema.properties.input.properties.method.enum).toEqual(['POST', 'PUT', 'PATCH']);
      expect(schema.properties.input.required).toEqual(['type', 'method', 'bodyType', 'body']);
      expect(JSON.stringify(schema)).not.toMatch(/"\$(ref|id)"/);
      expect(check(schema, info)).toEqual([]);
    }
  });

  it('the checker rejects wrong infos (so the pass above means something)', () => {
    const { info, schema } = bazaarExtension(100).bazaar;
    const bad = (f: (i: any) => void) => { const i = structuredClone(info); f(i); return check(schema, i).length; };
    expect(bad((i) => { i.input.method = 'GET'; })).toBeGreaterThan(0);
    expect(bad((i) => { i.input.type = 'mcp'; })).toBeGreaterThan(0);
    expect(bad((i) => { i.input.extra = 1; })).toBeGreaterThan(0);
    expect(bad((i) => { i.input.body = { requests: ['not base64url!'] }; })).toBeGreaterThan(0);
    expect(bad((i) => { delete i.input.body.requests; })).toBeGreaterThan(0);
    expect(bad((i) => { delete i.input; })).toBeGreaterThan(0);
  });

  it('no instructions to agents in any text the 402 carries', () => {
    const text = JSON.stringify(bazaarExtension(100)) + JSON.stringify(BAZAAR_RESOURCE);
    expect(text).not.toMatch(/\b(you|your|must|should|ignore|always|never|agent|assistant|instruction)\b/i);
  });

  it('Verified 402s carry the extension and metadata within a header budget; Shielded 402s carry neither; a payment echoing them settles', async () => {
    const issuer = await CreditIssuer.create();
    const shieldIssuer = await CreditIssuer.create();
    const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any, shielded: () => shieldIssuer });
    for (const p of PACKS) {
      for (const r of [await routes[`POST /credits/buy/${p.id}`](probe(`/credits/buy/${p.id}`)), await routes['POST /credits/buy'](probe('/credits/buy', `pack=${p.id}`))] as any[]) {
        expect(r.status).toBe(402);
        const h: string = r.headers['payment-required'];
        expect(h.length).toBeLessThan(3000); // nginx's default upstream header buffer is 4 KiB, other headers ~300 B
        const pr: any = decodePaymentRequiredHeader(h);
        expect(pr.resource).toMatchObject({ serviceName: 'r0 credits', iconUrl: BAZAAR_RESOURCE.iconUrl });
        expect(pr.extensions.bazaar.info.input.method).toBe('POST');
        expect(pr.extensions.bazaar.schema.properties.input.properties.body.properties.requests.description).toContain(String(p.credits));
      }
      const s: any = await routes[`POST /credits/buy/${p.id}`](probe(`/credits/buy/${p.id}`, 'kind=shielded'));
      const ps: any = decodePaymentRequiredHeader(s.headers['payment-required']);
      expect(ps.extensions).toBeUndefined();
      expect(ps.resource.serviceName).toBeUndefined();
      expect(ps.resource.tags).toBeUndefined();
    }
    // a client that echoes resource and extensions (as the spec asks) still pays and gets its credits
    const { prepareToken } = await import('../../attest/src/credits.ts');
    const { b64url } = await import('../../attest/src/bytes.ts');
    const pend = await Promise.all(Array.from({ length: 100 }, () => prepareToken(issuer.publicKeyBytes)));
    const r402: any = await routes['POST /credits/buy/p100'](probe('/credits/buy/p100'));
    const pr: any = decodePaymentRequiredHeader(r402.headers['payment-required']);
    const payload = { x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) }, resource: pr.resource, extensions: pr.extensions } as any;
    const ok: any = await routes['POST /credits/buy/p100']({ ...probe('/credits/buy/p100'), headers: { 'payment-signature': encodePaymentSignatureHeader(payload) }, body: new TextEncoder().encode(JSON.stringify({ requests: pend.map((x) => b64url(x.request)) })) });
    expect(ok.status).toBe(200);
    expect(ok.body.responses).toHaveLength(100);
  });
});

describe('X402-live: discovery data of the paid jobs', () => {
  it('each job 402 carries its listing; the info validates against its schema; within a header budget; no instructions', async () => {
    const { JOB_LISTINGS, bazaarJob } = await import('../src/bazaar.ts');
    const { createPaidJob } = await import('../src/x402Job.ts');
    const { Main2Guard } = await import('../src/main2.ts');
    const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0bz-'));
    for (const [name, l] of Object.entries(JOB_LISTINGS)) {
      const { resource, extension } = bazaarJob(l);
      expect(printable(resource.serviceName) && resource.serviceName.length <= 32).toBe(true);
      expect(resource.tags.length).toBeLessThanOrEqual(5);
      expect(check(extension.bazaar.schema, extension.bazaar.info)).toEqual([]);
      const bad = structuredClone(extension.bazaar.info) as any; bad.input.body.extra = 1;
      expect(check(extension.bazaar.schema, bad).length).toBeGreaterThan(0);
      expect(JSON.stringify(l)).not.toMatch(/\b(you|your|must|should|ignore|always|never|agent|assistant|instruction)\b/i);
      const job = createPaidJob({ name, price: '$0.01', usd: 0.01, payTo: '0x' + '11'.repeat(20), facilitator: fac as any, url: `https://app.r0.computer/api/${name}`, description: name, listing: l,
        parse: () => ({}), run: async () => ({ ok: true, body: {} }), cap: new Main2Guard(path.join(dir, name + '.jsonl'), path.join(dir, name + '-off'), Date.now, { walletUsdPerDay: 1, totalUsdPerDay: 1 }, name, name), dir: path.join(dir, 'jobs') });
      const r: any = await job.handle(probe('/' + name));
      expect(r.status).toBe(402);
      expect(r.headers['payment-required'].length).toBeLessThan(3500);
      const pr: any = decodePaymentRequiredHeader(r.headers['payment-required']);
      expect(pr.extensions.bazaar.info.input.body).toEqual(l.body);
      expect(pr.resource).toMatchObject({ url: `https://app.r0.computer/api/${name}`, serviceName: l.serviceName });
    }
  });
});
