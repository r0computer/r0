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
  /** X402-live: the paid jobs (always on the Base Sepolia test network until MAIN2 GO) */ jobs?: JobDoc[];
  /** X402-live (b): the jobs are also sold on Base mainnet at /<job>/base (only while MAIN2 is on) */ jobsMain?: boolean;
}

/** X402-live: one paid job route in the document (POST /<id>, with GET /<id> describing it for free) */
export interface JobDoc { id: 'check' | 'notary' | 'report'; price: string; usd: number; summary: string; description: string; body: Record<string, unknown>; required: string[]; output: string }

const TEST_NET = 'eip155:84532';
export const JOB_DOCS = (prices: Record<'check' | 'notary' | 'report', { price: string; usd: number }>): JobDoc[] => [
  { id: 'check', ...prices.check, summary: 'One machine check of an AI enclave (TEE)',
    description: 'r0 fetches the model\'s attestation report (on your nonce, or a fresh one) and runs every check: chip vendor, enclave measurement, GPU, freshness. Returns each check as passed, warning, not checked or failed, the raw evidence and r0\'s Ed25519 signature (check-key in the key log). `r0 verify-check` repeats every check offline. Charged also for a finished check whose result is failed; a check that cannot run costs nothing.',
    body: { model: str('A model id r0 lists (GET /config)'), nonce: { type: 'string', pattern: '^[0-9a-fA-F]{64}$', description: 'Optional: 64 hex characters the report must contain' }, report: { type: 'object', description: 'Optional: the attestation report you fetched yourself with your nonce (then nonce is required). r0 never fetches a URL you send.' } },
    required: ['model'], output: 'The signed machine check: check (input, items, outcome), evidence, signature' },
  { id: 'notary', ...prices.notary, summary: 'A timestamp on Base for one 32-byte hash',
    description: 'Send one 32-byte hash made on your side (no file, text or name). A note signed by r0 (notary-key in the key log) comes back at once; after the payment is settled the hash enters r0\'s next receipt batch on Base (usually within a minute), with a leaf that can never pass as an r0 answer receipt. GET /notary/proof?hash= then gives the Merkle proof and the transaction. It proves the hash existed by that time, not who made the work or that it is good.',
    body: { hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', description: '0x and 64 hex characters' } },
    required: ['hash'], output: 'The signed note: note (hash, leaf, receivedAt, batchDue, proofUrl), signature' },
  { id: 'report', ...prices.report, summary: 'A short report on one Base contract or address',
    description: 'Code reads the facts from a public Base node, every state read pinned to one block; a Verified open model in a checked enclave writes a short text from those facts only, with its receipt. Onchain names and text are passed on as unchecked data, never as instructions. No price, no advice, no "safe" verdict: a text that breaks the rules is not sold. The receipt proves model, hardware and unchanged text, not that the report is right. `r0 verify-report` checks it.',
    body: { address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'A token, another contract or an account on Base' } },
    required: ['address'], output: 'report (facts at one block, text, model, provider, limits) and receipt' },
];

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
  for (const j of o.jobs ?? []) for (const main of o.jobsMain ? [false, true] : [false]) {
    const net = main ? 'eip155:8453' : TEST_NET, where = main ? 'USDC on Base' : 'test USDC on Base Sepolia, the test network';
    paths[main ? `/${j.id}/base` : `/${j.id}`] = {
      post: {
        operationId: `paid_${j.id}${main ? '_base' : ''}`,
        summary: `${j.summary} (${j.price} in ${where})`,
        description: `${j.description} Paid with one x402 call (scheme "exact", ${net}, ${main ? 'USDC' : 'test USDC only'}; no account). Settled only for a finished result; the same payment sent again returns the same result for 7 days; one request at a time per wallet, daily limits per wallet and in total.`,
        tags: ['jobs'],
        'x-payment-info': { price: { mode: 'fixed', currency: 'USD', amount: j.usd.toFixed(6) }, protocols: [{ x402: {} }], network: net, testNetwork: !main },
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: j.required, properties: j.body } } } },
        responses: {
          200: { description: `Paid: ${j.output}, plus payment {network, testNetwork, tx}`, content: { 'application/json': { schema: { type: 'object' } } } },
          400: { description: 'The body does not fit (checked once a payment is sent; nothing is charged)', content: { 'application/json': { schema: ERROR } } },
          402: { description: 'Payment Required: x402 v2 requirements in the PAYMENT-REQUIRED header and the body' },
          429: { description: 'A limit was reached; nothing was charged', content: { 'application/json': { schema: ERROR } } },
          503: { description: 'The job could not run or its payment outcome is not known yet; nothing is charged twice', content: { 'application/json': { schema: ERROR } } },
        },
      },
      ...(main ? {} : { get: { summary: `What ${j.id} takes and costs`, security: [], responses: { 200: { description: 'Price, network, input, output and limits', content: { 'application/json': { schema: { type: 'object' } } } } } } }),
    };
  }
  if (o.jobs?.some((j) => j.id === 'notary')) paths['/notary/proof'] = { get: { summary: 'Where a notarized hash is: status, Merkle proof, root and transaction', security: [], parameters: [{ name: 'hash', in: 'query', required: true, schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' } }], responses: { 200: { description: 'Status and proof', content: { 'application/json': { schema: { type: 'object' } } } } } } };
  const free = (summary: string, description: string) => ({ get: { summary, security: [], responses: { 200: { description, content: { 'application/json': { schema: { type: 'object' } } } } } } });
  paths['/credits/packs'] = free('Credit packs and prices', 'Packs, network, payee address and asset');
  paths['/config'] = free('Gateway configuration', 'Public keys, listed models and switches the r0 app reads');
  paths['/openapi.json'] = free('This document', 'OpenAPI 3.1 description of the paid routes');
  return {
    openapi: '3.1.0',
    info: {
      title: o.jobs?.length ? 'r0 x402 shelf' : 'r0 credits',
      version: '1.0.0',
      description: 'Prepaid credits for r0, verifiable privacy for AI: open models in hardware enclaves whose attestation the user\'s device checks, reached through an OHTTP relay. Credits are blind-signed, so a payment is not linked to later messages.',
      'x-guidance': `POST ${o.prefix}/buy/<pack> with an x402 payment (USDC on ${net}) and a JSON body {"requests": [...]} of blinded token requests, one per credit. `
        + 'The requests must be made with the r0 SDK (npm @r0computer/sdk), which also finishes the returned signatures into credit tokens and spends them on sealed requests. '
        + 'Without a payment the route answers 402 with the requirements. Prices: ' + o.packs.map((p) => `${p.id} ${p.credits} credits ${p.price}`).join(', ') + '.'
        + (o.jobs?.length ? ' Paid jobs, each one x402 call on the Base Sepolia test network (test USDC only): ' + o.jobs.map((j) => `POST /${j.id} ${j.price}`).join(', ') + '. The SDK (r0.paid.check, r0.paid.notary, r0.paid.report) checks the price and payee before signing and verifies each result.' : ''),
      contact: { url: 'https://r0.computer' },
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    servers: [{ url: o.server ?? 'https://app.r0.computer/api' }],
    externalDocs: { url: 'https://docs.r0.computer', description: 'How r0 works' },
    tags: [{ name: 'credits', description: 'Blind-signed prepaid credits bought with x402' }, ...(o.jobs?.length ? [{ name: 'jobs', description: 'Paid jobs, one x402 call each (Base Sepolia test network)' }] : [])],
    paths,
  };
}
