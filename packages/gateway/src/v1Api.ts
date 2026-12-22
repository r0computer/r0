// X3 (1): the OpenAI-shaped routes on https://api.r0.computer/v1/. The list of models is plain. A chat request is taken
// only when its body is already encrypted to the model's enclave (same rules as /v1/chat): a readable request is
// refused, so an ordinary OpenAI client pointed here can never hand a conversation to r0 and get an answer back as if
// it had been private. Nothing of a refused body is logged or kept.
import { json, type Handler, type Req, type Res } from './types.ts';
import type { Upstream } from './upstream/types.ts';

export const API_HOST = process.env.R0_API_HOST ?? 'api.r0.computer';
export const BUILD_DOCS = 'https://docs.r0.computer/build.html';

/** The address to count a request under. nginx sets X-Forwarded-For to the caller's address on the app's host and, since
 *  2026-12-21, on the API host (R0_API_TRUST_PROXY=1 in ecosystem.config.cjs). Without that setting the header is not
 *  believed on the API host, because a caller could write it, and all callers there share one count. */
export function callerIp(headers: Record<string, string>, socketIp: string | undefined, trustProxy: boolean, apiTrusted = process.env.R0_API_TRUST_PROXY === '1'): string | undefined {
  if (!trustProxy) return socketIp;
  if ((headers.host ?? '').toLowerCase().split(':')[0] === API_HOST && !apiTrusted) return 'api-host';
  return headers['x-forwarded-for']?.split(',')[0].trim() || socketIp;
}

const problem = (status: number, message: string, type: string, code: string): Res => json(status, { error: { message, type, param: null, code } }, { 'access-control-allow-origin': '*' });

export function v1Routes(upstream: Pick<Upstream, 'models'>, chat: Handler): Record<string, Handler> {
  return {
    'GET /v1/models': async () => json(200, {
      object: 'list',
      data: upstream.models().map((m) => ({
        id: m.id, object: 'model', created: m.checkedAt ? Math.floor(Date.parse(m.checkedAt) / 1000) : 0, owned_by: m.provider,
        r0: { name: m.name, credits: m.credits, context: m.context, max_output: m.maxOutput, images: !!m.images, ...(m.experimental ? { experimental: true } : {}), encryption: m.e2ee ?? 'near-v4', ...(m.checkedAt ? { checked_at: m.checkedAt } : {}), ...(m.checkedPartly ? { checked_partly: true } : {}) },
      })),
    }, { 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' }),

    'POST /v1/chat/completions': async (r: Req) => {
      if (r.headers['x-r0-model']) return chat(r); // sealed by a client that checked the enclave: judged there like in the app
      return problem(400, `This request is not encrypted, so r0 refused it. r0 takes a chat only when it was encrypted on your side to an enclave you checked. Use the r0 client, or run the r0 endpoint on your own machine: ${BUILD_DOCS}`, 'invalid_request_error', 'encryption_required');
    },
  };
}
