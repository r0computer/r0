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

type Listed = ReturnType<Upstream['models']>[number];
const modelObject = (m: Listed) => ({
  id: m.id, object: 'model', created: m.checkedAt ? Math.floor(Date.parse(m.checkedAt) / 1000) : 0, owned_by: m.provider,
  r0: { name: m.name, credits: m.credits, context: m.context, max_output: m.maxOutput, images: !!m.images, ...(m.experimental ? { experimental: true } : {}), encryption: m.e2ee ?? 'near-v4', ...(m.checkedAt ? { checked_at: m.checkedAt } : {}), ...(m.checkedPartly ? { checked_partly: true } : {}) },
});

const API_ROUTES = 'GET /v1/models, GET /v1/models/{model} and POST /v1/chat/completions';

/** SA-apiedges: what the exact route table cannot match under /v1/. GET /v1/models/{model} (the OpenAI "retrieve model"
 *  call; r0's ids contain a slash, sent raw or as %2F) answers from the same list as GET /v1/models, so a model that
 *  stopped verifying is gone here too. A known path with the wrong method gets 405 + Allow, anything else an
 *  OpenAI-shaped 404 naming the routes. The asked id is never repeated back. */
export function v1Fallback(upstream: Pick<Upstream, 'models'>, r: Pick<Req, 'method' | 'path'>, known: (key: string) => boolean): Res | undefined {
  if (!r.path.startsWith('/v1/')) return undefined;
  // NIGHT-4af: the API page shows https://api.r0.computer/v1 as the base URL; opening it (nginx adds the slash) gave the
  // 404 above. The base itself now says what is there, in the same JSON style.
  if (r.path === '/v1/' && (r.method === 'GET' || r.method === 'HEAD')) {
    return json(200, { object: 'r0.api', routes: ['GET /v1/models', 'GET /v1/models/{model}', 'POST /v1/chat/completions'], note: 'Chat requests must be encrypted on your side to an enclave you checked: use the r0 client (npm install @r0computer/sdk) or the r0 endpoint on your own machine. A plain request is refused.', docs: BUILD_DOCS }, { 'cache-control': 'max-age=300', 'access-control-allow-origin': '*' });
  }
  const m = /^\/v1\/models\/(.+)$/.exec(r.path);
  if (m && (r.method === 'GET' || r.method === 'HEAD')) {
    let id: string | undefined;
    try { id = decodeURIComponent(m[1]); } catch { /* bad %-escape: not a listed id */ }
    const hit = id === undefined ? undefined : upstream.models().find((x) => x.id === id);
    if (hit) return json(200, modelObject(hit), { 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' });
    return problem(404, `r0 does not list that model now. r0 lists only models whose enclave passed its attestation check; see GET /v1/models. Docs: ${BUILD_DOCS}`, 'invalid_request_error', 'model_not_found');
  }
  const allow = ['GET', 'POST'].filter((x) => known(`${x} ${r.path}`) || (m && x === 'GET'));
  if (allow.length) return { ...problem(405, `Use ${allow.join(' or ')} for ${r.path.slice(0, 64)}. Docs: ${BUILD_DOCS}`, 'invalid_request_error', 'method_not_allowed'), headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', allow: allow.join(', ') } };
  return problem(404, `Unknown path. r0's OpenAI-shaped API has ${API_ROUTES}. Docs: ${BUILD_DOCS}`, 'invalid_request_error', 'not_found');
}

export function v1Routes(upstream: Pick<Upstream, 'models'>, chat: Handler): Record<string, Handler> {
  return {
    'GET /v1/models': async () => json(200, { object: 'list', data: upstream.models().map(modelObject) }, { 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' }),

    'POST /v1/chat/completions': async (r: Req) => {
      if (r.headers['x-r0-model']) return chat(r); // sealed by a client that checked the enclave: judged there like in the app
      return problem(400, `This request is not encrypted, so r0 refused it. r0 takes a chat only when it was encrypted on your side to an enclave you checked. Use the r0 client, or run the r0 endpoint on your own machine: ${BUILD_DOCS}`, 'invalid_request_error', 'encryption_required');
    },
  };
}
