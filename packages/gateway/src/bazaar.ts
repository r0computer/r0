// X-bazaar: the x402 "bazaar" discovery extension (specs/extensions/bazaar.md) in the 402 of the Verified credit route,
// so a facilitator with a discovery catalog can list r0 after a settled purchase. Only facts about the route: no
// instructions to agents. The example holds one short placeholder item (the whole extension travels base64-encoded in
// the PAYMENT-REQUIRED header, which nginx caps at its upstream header buffer). Paid Shielded credits are invite-only
// and carry none of this.

/** Resource metadata (spec rules: serviceName printable ASCII <= 32; at most 5 tags, each <= 32; iconUrl absolute https, not an IP) */
export const BAZAAR_RESOURCE: Readonly<{ serviceName: string; tags: readonly string[]; iconUrl: string }> = {
  serviceName: 'r0 credits',
  tags: ['ai', 'privacy', 'tee', 'attestation', 'credits'],
  iconUrl: 'https://r0.computer/icon-512.png',
};
/** A fresh copy for one 402 (the library keeps the object it is given) */
export const bazaarResource = () => ({ ...BAZAAR_RESOURCE, tags: [...BAZAAR_RESOURCE.tags] });

const B64URL = '^[A-Za-z0-9_-]+$';

export function bazaarExtension(credits: number) {
  return {
    bazaar: {
      info: {
        input: { type: 'http', method: 'POST', bodyType: 'json', body: { requests: ['blindedTokenRequest'] } },
        output: { type: 'json', example: { responses: ['blindSignature'], tx: '0x' } },
      },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['POST', 'PUT', 'PATCH'] },
              bodyType: { type: 'string', enum: ['json', 'form-data', 'text'] },
              body: {
                type: 'object',
                properties: { requests: { type: 'array', description: `${credits} blinded token requests (RFC 9474), base64url; made by @r0computer/sdk`, items: { type: 'string', pattern: B64URL } } },
                required: ['requests'],
                additionalProperties: false,
              },
              queryParams: { type: 'object', additionalProperties: { type: 'string' } },
              headers: { type: 'object', additionalProperties: { type: 'string' } },
            },
            required: ['type', 'method', 'bodyType', 'body'],
            additionalProperties: false,
          },
          output: {
            type: 'object',
            properties: { type: { type: 'string' }, example: { type: 'object' } },
            required: ['type'],
          },
        },
        required: ['input'],
      },
    },
  };
}

/** X402-live: the same extension for one paid job (check, notary, report): its input body and an output example, so a
 *  catalog can list the route after a settled payment. Facts about the route only. */
export interface JobListing { serviceName: string; tags: string[]; body: Record<string, unknown>; properties: Record<string, object>; required: string[]; output: object }

export function bazaarJob(l: JobListing) {
  const resource = { serviceName: l.serviceName, tags: [...l.tags], iconUrl: BAZAAR_RESOURCE.iconUrl };
  const extension = {
    bazaar: {
      info: { input: { type: 'http', method: 'POST', bodyType: 'json', body: l.body }, output: { type: 'json', example: l.output } },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['POST'] },
              bodyType: { type: 'string', enum: ['json'] },
              body: { type: 'object', properties: l.properties, required: l.required, additionalProperties: false },
            },
            required: ['type', 'method', 'bodyType', 'body'],
            additionalProperties: false,
          },
          output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] },
        },
        required: ['input'],
      },
    },
  };
  return { resource, extension };
}

const HASH = { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' };
/** The listings of the three jobs (names <= 32 ASCII, <= 5 tags each). */
export const JOB_LISTINGS: Record<'check' | 'notary' | 'report', JobListing> = {
  check: { serviceName: 'r0 enclave check', tags: ['ai', 'tee', 'attestation', 'verification'], body: { model: 'Qwen/Qwen3.6-35B-A3B-FP8' },
    properties: { model: { type: 'string', description: 'a model id r0 lists (GET /api/config)' }, nonce: { type: 'string', pattern: '^[0-9a-fA-F]{64}$', description: 'optional 64 hex nonce for the attestation report' }, report: { type: 'object', description: 'optional attestation report fetched with that nonce (then nonce is required)' } },
    required: ['model'], output: { check: { result: 'passed' }, signature: { alg: 'Ed25519' } } },
  notary: { serviceName: 'r0 notary', tags: ['timestamp', 'notary', 'base', 'merkle'], body: { hash: '0x' + '0'.repeat(64) },
    properties: { hash: { ...HASH, description: 'one 32-byte hash of the work, the only field' } }, required: ['hash'],
    output: { note: { hash: '0x', leaf: '0x', batchDue: '' }, signature: { alg: 'Ed25519' } } },
  report: { serviceName: 'r0 chain report', tags: ['base', 'onchain', 'report', 'tee', 'ai'], body: { address: '0x' + '0'.repeat(40) },
    properties: { address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'a token, contract or account on Base' } }, required: ['address'],
    output: { report: { facts: {}, text: '' }, receipt: {} } },
};
