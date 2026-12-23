// X-openapi: a machine-readable description of r0's paid credit route for x402 directories (x402scan reads
// GET /openapi.json, then probes the live 402, which stays the source of truth). It describes the network the gateway
// sells on: Base Sepolia today; the Base mainnet route only when MAIN2 is switched on. Paid Shielded credits are
// invite-only and are not listed. No instructions to agents beyond how the route works.
import type { Pack } from './x402.ts';

export interface OpenApiOpts {
  /** CAIP-2 network the listed buy route settles on */ network: string;
  /** path prefix of the listed buy route, '/credits' (Base Sepolia) or '/credits/base' (Base mainnet) */ prefix: string;
  packs: Pack[];
  /** public origin + path the gateway is served under */ server?: string;
}

const NETWORK_NAMES: Record<string, string> = { 'eip155:84532': 'Base Sepolia (test network, test USDC)', 'eip155:8453': 'Base' };

const str = (description: string) => ({ type: 'string', description });
const ERROR = { type: 'object', properties: { error: str('What went wrong, in plain words') }, required: ['error'] };

export function openApiDoc(o: OpenApiOpts) {
  const net = NETWORK_NAMES[o.network] ?? o.network;
  const paths: Record<string, unknown> = {};
  for (const p of o.packs) {
    paths[`${o.prefix}/buy/${p.id}`] = {
      post: {
        operationId: `buyCredits_${p.id}`,
        summary: `Buy ${p.credits} r0 credits (${p.price} in USDC on ${net})`,
        description: `Pays ${p.price} in USDC with x402 (scheme "exact", ${o.network}) and returns ${p.credits} blind-signed credit tokens. `
          + `The body holds ${p.credits} blinded token requests made on the buyer's device, so r0 cannot link a later message to this payment. `
          + 'The r0 SDK (npm @r0computer/sdk) makes the requests and finishes the tokens; a plain HTTP client cannot use the answer.',
        tags: ['credits'],
        'x-payment-info': { price: { mode: 'fixed', currency: 'USD', amount: p.usd.toFixed(6) }, protocols: [{ x402: {} }] },
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['requests'],
            properties: { requests: { type: 'array', minItems: p.credits, maxItems: p.credits, description: `Exactly ${p.credits} blinded token requests (RSA blind signatures, RFC 9474), each base64url`, items: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' } } },
          } } },
        },
        responses: {
          200: { description: 'Paid: one blind signature per request, in the same order', content: { 'application/json': { schema: {
            type: 'object', required: ['responses'],
            properties: { responses: { type: 'array', minItems: p.credits, maxItems: p.credits, items: { type: 'string', description: 'Blind signature, base64url' } }, tx: str('Settlement transaction hash') },
          } } } },
          400: { description: 'The token requests are malformed (checked only once a payment is sent)', content: { 'application/json': { schema: ERROR } } },
          402: { description: 'Payment Required: x402 v2 requirements in the PAYMENT-REQUIRED header and the body' },
          503: { description: 'The facilitator or the chain did not answer; nothing is charged twice', content: { 'application/json': { schema: ERROR } } },
        },
      },
    };
  }
  const free = (summary: string, description: string) => ({ get: { summary, security: [], responses: { 200: { description, content: { 'application/json': { schema: { type: 'object' } } } } } } });
  paths['/credits/packs'] = free('Credit packs and prices', 'Packs, network, payee address and asset');
  paths['/config'] = free('Gateway configuration', 'Public keys, listed models and switches the r0 app reads');
  paths['/openapi.json'] = free('This document', 'OpenAPI 3.1 description of the paid routes');
  return {
    openapi: '3.1.0',
    info: {
      title: 'r0 credits',
      version: '1.0.0',
      description: 'Prepaid credits for r0, verifiable privacy for AI: open models in hardware enclaves whose attestation the user\'s device checks, reached through an OHTTP relay. Credits are blind-signed, so a payment is not linked to later messages.',
      'x-guidance': `POST ${o.prefix}/buy/<pack> with an x402 payment (USDC on ${net}) and a JSON body {"requests": [...]} of blinded token requests, one per credit. `
        + 'The requests must be made with the r0 SDK (npm @r0computer/sdk), which also finishes the returned signatures into credit tokens and spends them on sealed requests. '
        + 'Without a payment the route answers 402 with the requirements. Prices: ' + o.packs.map((p) => `${p.id} ${p.credits} credits ${p.price}`).join(', ') + '.',
      contact: { url: 'https://r0.computer' },
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    servers: [{ url: o.server ?? 'https://app.r0.computer/api' }],
    externalDocs: { url: 'https://docs.r0.computer', description: 'How r0 works' },
    tags: [{ name: 'credits', description: 'Blind-signed prepaid credits bought with x402' }],
    paths,
  };
}
