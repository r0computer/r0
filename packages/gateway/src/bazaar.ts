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
