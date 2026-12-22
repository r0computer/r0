// M1: remote MCP (OAuth 2.1 + Streamable HTTP) against an in-process gateway with the mock upstream (no network).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes as nodeRandom } from 'node:crypto';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../src/ohttpLayer.ts';
import { KeyLog } from '../src/keyLog.ts';
import { setLogSink } from '../src/log.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { remoteMcp, goodRedirect, pkceOk, REMOTE_LABEL, ACCESS_TTL, EMPTY_IDLE, CALLS_PER_MIN, CHECKS_PER_MIN } from '../src/remoteMcp.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { inProcessFetch } from './helpers.ts';
import type { Req, Res } from '../src/types.ts';

const ISSUER = 'https://mcp.example.test';
const CONNECT = 'https://app.example.test/#/connect/';
const REDIRECT = 'https://assistant.example.com/oauth/callback';
const logs: string[] = [];
let issuer: CreditIssuer, handle: (r: Req) => Promise<Res>, gwFetch: typeof fetch, file: string, clock = Date.now();
let mcpOpts: any;

async function mint(n: number) {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes)));
  const resps = await issuer.issue(pend.map((p) => p.request));
  return Promise.all(pend.map((p, i) => p.finalize(resps[i])));
}

/** Calls the server as an outside client would (no /api prefix, as on mcp.r0.computer). */
/** The app's calls (pending, approve, grant) arrive through the relay; everything else directly. */
const APP_ONLY = /^\/oauth\/(pending|approve|grant)$/;
async function call(method: string, p: string, o: { body?: any; form?: Record<string, string>; headers?: Record<string, string>; ip?: string; via?: 'direct' | 'ohttp' } = {}) {
  const url = new URL(p, ISSUER);
  const body = o.form ? new URLSearchParams(o.form).toString() : o.body === undefined ? '' : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  const headers: Record<string, string> = { ...(o.form ? { 'content-type': 'application/x-www-form-urlencoded' } : o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) };
  const via = o.via ?? (APP_ONLY.test(url.pathname) ? 'ohttp' : 'direct');
  const res = await handle({ method, path: url.pathname, query: url.searchParams, headers, body: new TextEncoder().encode(body), ...(via === 'direct' ? { ip: o.ip ?? '198.51.100.9' } : {}), via });
  const raw = res.body === undefined ? '' : typeof res.body === 'string' ? res.body : res.body instanceof Uint8Array ? new TextDecoder().decode(res.body) : JSON.stringify(res.body);
  let j: any; try { j = raw ? JSON.parse(raw) : undefined; } catch { j = undefined; }
  return { status: res.status, headers: res.headers ?? {}, json: j };
}

const verifier = () => nodeRandom(40).toString('base64url');
const challengeOf = (v: string) => createHash('sha256').update(v).digest('base64url');

/** The whole connect flow: register, authorize, the app approves with `credits`, then the code is exchanged. */
async function connect(credits: string[], name = 'Test Assistant') {
  const reg = await call('POST', '/oauth/register', { body: { client_name: name, redirect_uris: [REDIRECT] } });
  expect(reg.status).toBe(201);
  const v = verifier();
  const auth = await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challengeOf(v), code_challenge_method: 'S256', state: 'st-1', resource: ISSUER + '/mcp', scope: 'r0' })}`);
  expect(auth.status).toBe(302);
  expect(auth.headers.location.startsWith(CONNECT)).toBe(true);
  const pendingId = auth.headers.location.slice(CONNECT.length);
  const ap = await call('POST', '/oauth/approve', { body: { id: pendingId, credits } });
  expect(ap.status).toBe(200);
  const back = new URL(ap.json.redirect);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get('state')).toBe('st-1');
  expect(back.searchParams.get('iss')).toBe(ISSUER);
  const tok = await call('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: reg.json.client_id, code_verifier: v, resource: ISSUER + '/mcp' } });
  expect(tok.status).toBe(200);
  return { client: reg.json.client_id, tokens: tok.json, connection: ap.json.connection, code: back.searchParams.get('code')!, v };
}
const rpc = (access: string, id: number, method: string, params?: unknown, headers: Record<string, string> = {}) =>
  call('POST', '/mcp', { body: { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }, headers: { authorization: `Bearer ${access}`, ...headers } });

function build() {
  const r = remoteMcp({ issuer: ISSUER, connectUrl: CONNECT, file, checkCredits: (t) => issuer.check(t), mcp: mcpOpts, now: () => clock });
  return r;
}

beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-rmcp-')), 'remote-mcp.json');
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0rmcp-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0rmcp-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  // The tools reach the gateway as any client does; the remote routes are mounted on the same gateway.
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 0, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  gwFetch = inProcessFetch(app.handle, 'remote-mcp-server');
  mcpOpts = { api: 'http://gw/api', fetchImpl: gwFetch };
  const routes: Record<string, any> = build().routes;
  handle = async (r) => (routes[`${r.method} ${r.path}`] ? routes[`${r.method} ${r.path}`](r) : app.handle(r));
});

describe('M1 remote MCP: discovery and refusals', () => {
  it('answers 401 with the protected resource metadata address, and publishes both metadata documents', async () => {
    const r = await call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } });
    expect(r.status).toBe(401);
    expect(r.headers['www-authenticate']).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"`);
    const prm = await call('GET', '/.well-known/oauth-protected-resource/mcp');
    expect(prm.json).toMatchObject({ resource: ISSUER + '/mcp', authorization_servers: [ISSUER] });
    const as = await call('GET', '/.well-known/oauth-authorization-server');
    expect(as.json).toMatchObject({ issuer: ISSUER, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], registration_endpoint: ISSUER + '/oauth/register' });
    expect((await call('GET', '/mcp')).status).toBe(405);
    const bad = await call('POST', '/mcp', { body: {}, headers: { authorization: 'Bearer ' + 'x'.repeat(43) } });
    expect(bad.status).toBe(401);
    expect(bad.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  it('registers only safe redirect addresses and never redirects to an unregistered one', async () => {
    expect(goodRedirect('https://a.example/cb')).toBe(true);
    expect(goodRedirect('http://127.0.0.1:3334/cb')).toBe(true);
    expect(goodRedirect('http://evil.example/cb')).toBe(false);
    expect(goodRedirect('https://a.example/cb#frag')).toBe(false);
    expect(goodRedirect('javascript:alert(1)')).toBe(false);
    expect((await call('POST', '/oauth/register', { body: { redirect_uris: ['http://evil.example/cb'] } })).status).toBe(400);
    expect((await call('POST', '/oauth/register', { body: { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' } })).status).toBe(400);
    const reg = await call('POST', '/oauth/register', { body: { client_name: 'A\u202eB\u0000C', redirect_uris: [REDIRECT] } });
    expect(reg.json.client_name).toBe('ABC'); // control and direction characters removed before the app shows it
    const q = (x: Record<string, string>) => `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, code_challenge: challengeOf(verifier()), code_challenge_method: 'S256', ...x })}`;
    const other = await call('GET', q({ redirect_uri: 'https://other.example/cb' }));
    expect(other.status).toBe(400);
    expect(other.headers.location).toBeUndefined();
    const plain = await call('GET', q({ redirect_uri: REDIRECT, code_challenge_method: 'plain' }));
    expect(plain.status).toBe(302);
    expect(new URL(plain.headers.location).searchParams.get('error')).toBe('invalid_request');
    const wrongRes = await call('GET', q({ redirect_uri: REDIRECT, resource: 'https://other.example/mcp' }));
    expect(new URL(wrongRes.headers.location).searchParams.get('error')).toBe('invalid_target');
  });

  it('PKCE: only the right verifier', () => {
    const v = verifier();
    expect(pkceOk(v, challengeOf(v))).toBe(true);
    expect(pkceOk(verifier(), challengeOf(v))).toBe(false);
    expect(pkceOk('short', challengeOf('short'))).toBe(false);
  });
});

describe('M1 remote MCP: connect, use, manage', () => {
  it('connects with credits from the app, answers r0_chat with a receipt and spends one credit', async () => {
    const credits = await mint(3);
    const { tokens, connection } = await connect(credits);
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: ACCESS_TTL / 1000 });
    const init = await rpc(tokens.access_token, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.json.result.instructions).toContain(REMOTE_LABEL);
    const list = await rpc(tokens.access_token, 2, 'tools/list');
    const chatTool = list.json.result.tools.find((t: any) => t.name === 'r0_chat');
    expect(chatTool.description).toContain(REMOTE_LABEL);
    expect(chatTool.description).not.toContain('this computer');
    expect((await call('POST', '/mcp', { body: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(202);
    const before = logs.length;
    const c = await rpc(tokens.access_token, 3, 'tools/call', { name: 'r0_chat', arguments: { question: 'Say hello SECRET-WORD-123' } }, { 'mcp-protocol-version': '2025-06-18' });
    expect(c.json.result.isError).toBeUndefined();
    expect(c.json.result.structuredContent.receipt.core.kind).toBe('r0-answer-receipt');
    expect(c.json.result.content[1].text).toContain(REMOTE_LABEL);
    expect(logs.slice(before).join('\n')).not.toContain('SECRET-WORD');
    const st = await call('POST', '/oauth/grant', { body: { id: connection.id, secret: connection.secret, op: 'status' } });
    expect(st.json).toMatchObject({ credits: 2, calls: 1, connected: true, client: 'Test Assistant' });
    // the file keeps credits and hashes only: no access token, no secret, no prompt
    const saved = fs.readFileSync(file, 'utf8');
    expect(saved).not.toContain(tokens.access_token);
    expect(saved).not.toContain(tokens.refresh_token);
    expect(saved).not.toContain(connection.secret);
    expect(saved).not.toContain('SECRET-WORD');
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
  }, 60_000);

  it('a code works once and only with its verifier; refresh tokens rotate', async () => {
    const credits = await mint(1);
    const { client, tokens, code, v } = await connect(credits);
    const again = await call('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client, code_verifier: v } });
    expect(again.json.error).toBe('invalid_grant');
    const r1 = await call('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client } });
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).not.toBe(tokens.refresh_token);
    const reuse = await call('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token } });
    expect(reuse.json.error).toBe('invalid_grant');
    expect((await rpc(r1.json.access_token, 1, 'ping')).json.result).toEqual({});
    // revoking ends the client's access
    expect((await call('POST', '/oauth/revoke', { form: { token: r1.json.access_token } })).status).toBe(200);
    expect((await rpc(r1.json.access_token, 2, 'ping')).status).toBe(401);
    expect((await call('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: r1.json.refresh_token } })).json.error).toBe('invalid_grant');
  });

  it('a wrong verifier is refused and burns the code', async () => {
    const reg = await call('POST', '/oauth/register', { body: { redirect_uris: [REDIRECT] } });
    const v = verifier();
    const auth = await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challengeOf(v), code_challenge_method: 'S256' })}`);
    const ap = await call('POST', '/oauth/approve', { body: { id: auth.headers.location.slice(CONNECT.length), credits: [] } });
    const code = new URL(ap.json.redirect).searchParams.get('code')!;
    expect((await call('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: reg.json.client_id, code_verifier: verifier() } })).json.error).toBe('invalid_grant');
    expect((await call('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: reg.json.client_id, code_verifier: v } })).json.error).toBe('invalid_grant');
  });

  it('decline, spent or foreign credits, and expired requests move nothing', async () => {
    const reg = await call('POST', '/oauth/register', { body: { redirect_uris: [REDIRECT] } });
    const start = async () => (await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challengeOf(verifier()), code_challenge_method: 'S256', state: 's' })}`)).headers.location.slice(CONNECT.length);
    const p1 = await start();
    const pend = await call('GET', `/oauth/pending?id=${p1}`);
    expect(pend.json).toMatchObject({ client: 'An assistant', redirectHost: 'assistant.example.com', label: REMOTE_LABEL });
    const no = await call('POST', '/oauth/approve', { body: { id: p1, deny: true } });
    expect(new URL(no.json.redirect).searchParams.get('error')).toBe('access_denied');
    expect((await call('POST', '/oauth/approve', { body: { id: p1, credits: [] } })).status).toBe(404);
    const spent = await mint(1);
    await issuer.redeem(spent);
    const p2 = await start();
    expect((await call('POST', '/oauth/approve', { body: { id: p2, credits: spent } })).status).toBe(402);
    const other = await CreditIssuer.create();
    const pf = await prepareToken(other.publicKeyBytes);
    const foreign = await pf.finalize((await other.issue([pf.request]))[0]);
    expect((await call('POST', '/oauth/approve', { body: { id: p2, credits: [foreign] } })).status).toBe(402);
    const p3 = await start();
    clock += 11 * 60_000;
    try { expect((await call('POST', '/oauth/approve', { body: { id: p3, credits: [] } })).status).toBe(404); } finally { clock -= 11 * 60_000; }
  });

  it('out of credits says where to add more; credits can be added, taken back, and the connection deleted', async () => {
    const { tokens, connection } = await connect([]);
    const c = await rpc(tokens.access_token, 1, 'tools/call', { name: 'r0_chat', arguments: { question: 'hi' } });
    expect(c.json.result.isError).toBe(true);
    expect(c.json.result.content[0].text).toContain('Connected assistants');
    const add = await mint(2);
    const g = (op: string, x: object = {}) => call('POST', '/oauth/grant', { body: { id: connection.id, secret: connection.secret, op, ...x } });
    expect((await g('add', { credits: add })).json.credits).toBe(2);
    expect((await call('POST', '/oauth/grant', { body: { id: connection.id, secret: 'wrong', op: 'status' } })).status).toBe(404);
    const back = await g('take');
    expect(back.json.credits).toEqual(add);
    expect((await g('add', { credits: add })).json.credits).toBe(2);
    const del = await g('delete');
    expect(del.json).toMatchObject({ deleted: true, credits: add });
    expect((await rpc(tokens.access_token, 2, 'ping')).status).toBe(401);
    expect((await issuer.check(add)).ok).toBe(true); // nothing was burned by moving them around
  });

  it('refuses browser origins that are not allowed, and batches', async () => {
    const { tokens } = await connect([]);
    expect((await rpc(tokens.access_token, 1, 'ping', undefined, { origin: 'https://evil.example' })).status).toBe(403);
    const b = await call('POST', '/mcp', { body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }], headers: { authorization: `Bearer ${tokens.access_token}` } });
    expect(b.status).toBe(400);
  });

  it('keeps connections across a restart; access tokens expire after an hour', async () => {
    const { tokens, connection } = await connect(await mint(1));
    const second = build(); // reads the same file
    const h2 = second.routes['POST /mcp'];
    const ping = (t: string) => h2({ method: 'POST', path: '/mcp', query: new URLSearchParams(), headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })), via: 'direct' });
    expect((await ping(tokens.access_token)).status).toBe(200);
    const st = await second.routes['POST /oauth/grant']({ method: 'POST', path: '/oauth/grant', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: connection.id, secret: connection.secret, op: 'status' })), via: 'ohttp' });
    expect((st.body as any).credits).toBe(1);
    clock += ACCESS_TTL + 1000;
    try { expect((await ping(tokens.access_token)).status).toBe(401); } finally { clock -= ACCESS_TTL + 1000; }
  });

  it('the app routes answer only through the relay', async () => {
    const { connection } = await connect([]);
    expect((await call('POST', '/oauth/grant', { body: { id: connection.id, secret: connection.secret, op: 'status' }, via: 'direct' })).status).toBe(403);
    expect((await call('POST', '/oauth/approve', { body: { id: 'x', credits: [] }, via: 'direct' })).status).toBe(403);
    expect((await call('GET', '/oauth/pending?id=x', { via: 'direct' })).status).toBe(403);
  });

  it('limits tool calls per connection, fresh enclave checks more tightly', async () => {
    const { tokens } = await connect([]);
    let refused = 0;
    for (let i = 0; i < CHECKS_PER_MIN + 1; i++) {
      const r = await rpc(tokens.access_token, i, 'tools/call', { name: 'r0_verify_enclave', arguments: { model: 'none' } });
      if (/Too many calls/.test(r.json.result.content[0].text)) refused++;
    }
    expect(refused).toBe(1);
    for (let i = CHECKS_PER_MIN + 1; i < CALLS_PER_MIN + 1; i++) await rpc(tokens.access_token, i, 'tools/call', { name: 'r0_models', arguments: {} });
    const over = await rpc(tokens.access_token, 99, 'tools/call', { name: 'r0_models', arguments: {} });
    expect(over.json.result.content[0].text).toContain('Too many calls');
    expect((await rpc(tokens.access_token, 100, 'ping')).json.result).toEqual({}); // only tool calls count
  }, 60_000);

  it('removes connections without credits that nobody used for a week', async () => {
    const empty = await connect([]);
    const full = await connect(await mint(1));
    clock += EMPTY_IDLE + 60_000;
    try {
      await call('POST', '/oauth/register', { body: { redirect_uris: [REDIRECT] } }); // any approve or authorize prunes; start one
      const reg = await call('POST', '/oauth/register', { body: { redirect_uris: [REDIRECT] } });
      const auth = await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challengeOf(verifier()), code_challenge_method: 'S256' })}`);
      await call('POST', '/oauth/approve', { body: { id: auth.headers.location.slice(CONNECT.length), deny: true } });
      const g = (k: any) => call('POST', '/oauth/grant', { body: { id: k.id, secret: k.secret, op: 'status' } });
      expect((await g(empty.connection)).status).toBe(404);
      expect((await g(full.connection)).status).toBe(200);
    } finally { clock -= EMPTY_IDLE + 60_000; }
  });
});

describe('M1 remote MCP: connection slots and credits held once (U-mcpslots)', () => {
  /** A separate server with its own file and a small limit; the app routes through the relay, the rest directly. */
  function small(maxGrants: number) {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-rmcp-s-')), 'remote-mcp.json');
    const mk = () => remoteMcp({ issuer: ISSUER, connectUrl: CONNECT, file: f, checkCredits: (t) => issuer.check(t), mcp: mcpOpts, now: () => clock, maxGrants });
    let routes: Record<string, any> = mk().routes;
    const req = async (method: string, p: string, o: { body?: any; form?: Record<string, string>; headers?: Record<string, string> } = {}) => {
      const url = new URL(p, ISSUER);
      const body = o.form ? new URLSearchParams(o.form).toString() : o.body === undefined ? '' : JSON.stringify(o.body);
      const res: Res = await routes[`${method} ${url.pathname}`]({ method, path: url.pathname, query: url.searchParams, headers: { 'content-type': o.form ? 'application/x-www-form-urlencoded' : 'application/json', ...(o.headers ?? {}) }, body: new TextEncoder().encode(body), ...(APP_ONLY.test(url.pathname) ? { via: 'ohttp' } : { via: 'direct', ip: '198.51.100.' + (1 + Math.floor(Math.random() * 200)) }) });
      const raw = typeof res.body === 'string' ? res.body : res.body instanceof Uint8Array ? new TextDecoder().decode(res.body) : JSON.stringify(res.body ?? '');
      let j: any; try { j = JSON.parse(raw); } catch { j = undefined; }
      return { status: res.status, headers: res.headers ?? {}, json: j };
    };
    /** register + authorize + approve; returns the approve answer and what the token exchange needs. */
    const open = async (credits: string[]) => {
      const reg = await req('POST', '/oauth/register', { body: { client_name: 'X', redirect_uris: [REDIRECT] } });
      const v = verifier();
      const auth = await req('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challengeOf(v), code_challenge_method: 'S256' })}`);
      const ap = await req('POST', '/oauth/approve', { body: { id: auth.headers.location.slice(CONNECT.length), credits } });
      return { ap, client: reg.json.client_id, v };
    };
    const status = (k: any) => req('POST', '/oauth/grant', { body: { id: k.id, secret: k.secret, op: 'status' } });
    return { req, open, status, restart: () => { routes = mk().routes; } };
  }

  it('connections without credits cannot fill the server: the least recently used empty one makes room', async () => {
    const s = small(3);
    const funded = (await s.open(await mint(1))).ap.json.connection;
    const e1 = (await s.open([])).ap.json.connection;
    clock += 1000;
    const e2 = (await s.open([])).ap.json.connection;
    clock += 1000;
    try {
      const next = await s.open([]); // on the old code: 503 for everyone, for a week
      expect(next.ap.status).toBe(200);
      expect((await s.status(e1)).status).toBe(404); // oldest empty one went
      expect((await s.status(e2)).status).toBe(200);
      expect((await s.status(funded)).status).toBe(200); // a connection with credits is never removed for room
    } finally { clock -= 2000; }
  });

  it('one credit sits in one connection only, so it cannot keep many slots', async () => {
    const s = small(10);
    const one = await mint(1);
    const a = await s.open(one);
    expect(a.ap.status).toBe(200);
    const b = await s.open(one); // on the old code: 200, the same credit "in" a second connection
    expect(b.ap.status).toBe(409);
    expect(b.ap.json.error).toContain('another connection');
    const other = (await s.open([])).ap.json.connection;
    const add = await s.req('POST', '/oauth/grant', { body: { id: other.id, secret: other.secret, op: 'add', credits: one } });
    expect(add.status).toBe(409);
    // Taken back, the credit is free again for another connection.
    const k = a.ap.json.connection;
    const back = await s.req('POST', '/oauth/grant', { body: { id: k.id, secret: k.secret, op: 'take' } });
    expect(back.json.credits).toEqual(one);
    expect((await s.req('POST', '/oauth/grant', { body: { id: other.id, secret: other.secret, op: 'add', credits: one } })).json.credits).toBe(1);
    // A restart reads the same rule back from the file.
    s.restart();
    expect((await s.open(one)).ap.status).toBe(409);
    expect((await s.status(other)).json.credits).toBe(1);
  });

  it('refresh tokens that rotated out stop working and leave the lookups', async () => {
    const s = small(10);
    const o = await s.open([]);
    const code = new URL(o.ap.json.redirect).searchParams.get('code')!;
    let t = await s.req('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: o.client, code_verifier: o.v } });
    const first = t.json;
    for (let i = 0; i < 6; i++) t = await s.req('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: t.json.refresh_token, client_id: o.client } });
    expect(t.status).toBe(200);
    expect((await s.req('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: first.refresh_token } })).status).toBe(400);
    // The first access token is beyond the newest five: refused although not yet expired.
    const ping = (a: string) => s.req('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'ping' }, headers: { authorization: `Bearer ${a}` } });
    expect((await ping(first.access_token)).status).toBe(401);
    expect((await ping(t.json.access_token)).status).toBe(200);
  });
});
