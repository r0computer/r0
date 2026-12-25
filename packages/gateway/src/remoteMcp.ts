// M1: the remote MCP server (mcp.r0.computer) for web assistants that only take a URL. Design: research/m1-remote-mcp.md.
//
// Streamable HTTP, stateless: POST /mcp with one JSON-RPC message, answered as application/json. The tools are the
// command line's (packages/cli/src/mcp.ts) in remote mode: r0's server checks the enclave and encrypts, so it reads the
// prompt and the answer. Every tool text says so (REMOTE_LABEL); the local version keeps both on the user's machine.
//
// Authorization: OAuth 2.1 as the MCP authorization spec asks (protected resource metadata, authorization server
// metadata, dynamic client registration, PKCE S256, resource indicators). There are no accounts: the consent page is
// the user's r0 app (app.r0.computer/#/connect/<id>), which moves unspent credits from its wallet to the connection.
// The connection keeps them as unspent tokens (nothing burned) and spends them per message, as the app would.
// Stored: clients, connections with their credits, and only SHA-256 hashes of codes, access and refresh tokens and of
// the app's management secret. Never stored or logged: prompts, answers, IPs.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { json, type Handler, type Req, type Res } from './types.ts';
import { RateLimiter } from './ratelimit.ts';
import { log } from './log.ts';
import { mcpHandler, PROTOCOL_VERSIONS, REMOTE_LABEL, type McpOptions } from '../../cli/src/mcp.ts';
import type { TokenSource } from '../../cli/src/agent.ts';

export { REMOTE_LABEL };
export const ACCESS_TTL = 3_600_000;
export const REFRESH_TTL = 30 * 86_400_000;
export const CODE_TTL = 600_000;
export const PENDING_TTL = 600_000;
const MAX_CLIENTS = 10_000, MAX_POOL = 2_000, MAX_PENDING = 5_000, CLIENT_IDLE = 30 * 86_400_000;
const MAX_BUSY = 2; // messages at the same time per connection
export const EMPTY_IDLE = 7 * 86_400_000; // a connection without credits, unused this long, is removed
export const CALLS_PER_MIN = 30, CHECKS_PER_MIN = 6; // per connection: tool calls; fresh enclave checks (they fetch upstream evidence)
const SCOPE = 'r0';

export interface RemoteMcpOptions {
  /** Public origin of the server, e.g. https://mcp.r0.computer (no trailing slash). The resource is issuer + "/mcp". */
  issuer: string;
  /** Where the browser goes to approve, the pending id appended (e.g. https://app.r0.computer/#/connect/). */
  connectUrl: string;
  /** Verifies credits without burning them (CreditIssuer.check). */
  checkCredits(tokens: string[]): Promise<{ ok: boolean; reason?: string }>;
  /** Options for the tools (API address, fetch); tokens, remote and log are set here. */
  mcp: McpOptions;
  file?: string;
  /** Origins of browser clients allowed to call /mcp (DNS rebinding rule); server-side clients send none. */
  origins?: string[];
  now?: () => number;
  /** Most connections kept at once (default 50,000). */
  maxGrants?: number;
}

interface Client { id: string; name: string; redirectUris: string[]; created: number; used: number }
interface Pending { id: string; clientId: string; redirectUri: string; challenge: string; state?: string; created: number }
interface Code { grant: string; clientId: string; redirectUri: string; challenge: string; exp: number }
interface Secret { hash: string; exp: number }
interface Grant { id: string; clientId: string; clientName: string; secretHash: string; tokens: string[]; created: number; used: number; calls: number; access: Secret[]; refresh: Secret[] }
interface Saved { v: 1; clients: Client[]; grants: Grant[] }

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rand = (n = 32) => randomBytes(n).toString('base64url');
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const noStore = { 'cache-control': 'no-store' };
const oauthError = (status: number, error: string, description: string): Res => json(status, { error, error_description: description }, noStore);
const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);

/** https without credentials or fragment, or http on a loopback host (desktop clients). */
export function goodRedirect(u: string): boolean {
  if (typeof u !== 'string' || u.length > 500) return false;
  let x: URL;
  try { x = new URL(u); } catch { return false; }
  if (x.hash || x.username || x.password) return false;
  if (x.protocol === 'https:') return true;
  return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
}

export function pkceOk(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return sameHash(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

/** Reads a form body (the token endpoint); JSON is accepted too, as some clients send it. */
function formOf(r: Req): Record<string, string> {
  const t = text(r.body);
  if (/^application\/json/i.test(r.headers['content-type'] ?? '')) {
    try { const j = JSON.parse(t); return Object.fromEntries(Object.entries(j ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>; } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(t));
}
function jsonOf(r: Req): any { try { return JSON.parse(text(r.body)); } catch { return undefined; } }

export function remoteMcp(o: RemoteMcpOptions) {
  const now = o.now ?? Date.now;
  const MAX_GRANTS = o.maxGrants ?? 50_000;
  const resource = o.issuer + '/mcp';
  const prmUrl = o.issuer + '/.well-known/oauth-protected-resource/mcp';
  const clients = new Map<string, Client>();
  const grants = new Map<string, Grant>();
  const pending = new Map<string, Pending>();
  const codes = new Map<string, Code>(); // by hash
  const byAccess = new Map<string, string>(); // access hash -> grant id
  const byRefresh = new Map<string, string>();
  const busy = new Map<string, number>();
  // Each credit sits in at most one connection, so one credit cannot make many connections look funded (and keep them
  // from being removed when the server is full, below).
  const holder = new Map<string, string>(); // credit token -> grant id
  const hold = (g: Grant, ts: string[]) => { for (const t of ts) holder.set(t, g.id); };
  const release = (ts: string[]) => { for (const t of ts) holder.delete(t); };
  const heldElsewhere = (ts: string[], g?: Grant) => ts.some((t) => { const h = holder.get(t); return h !== undefined && h !== g?.id && grants.has(h); });
  const regLimit = new RateLimiter(20, 3_600_000), authLimit = new RateLimiter(120, 60_000), tokenLimit = new RateLimiter(120, 60_000);
  const callLimit = new RateLimiter(CALLS_PER_MIN, 60_000), checkLimit = new RateLimiter(CHECKS_PER_MIN, 60_000);
  // The app reaches these only through the relay, so r0 never sees an address next to a connection; direct calls are refused.
  const appOnly = (r: Req): Res | undefined => (r.via === 'ohttp' ? undefined : json(403, { error: 'Only the r0 app answers this, through its relay.' }, noStore));

  if (o.file && fs.existsSync(o.file)) {
    try {
      const s: Saved = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      for (const c of s.clients ?? []) clients.set(c.id, c);
      for (const g of s.grants ?? []) {
        g.tokens = g.tokens.filter((t) => !holder.has(t)); // a file from before U-mcpslots may hold one credit twice: first wins
        grants.set(g.id, g); hold(g, g.tokens);
        for (const a of g.access) byAccess.set(a.hash, g.id);
        for (const x of g.refresh) byRefresh.set(x.hash, g.id);
      }
    } catch { log({ event: 'remote_mcp_load_failed' }); }
  }
  function save() {
    if (!o.file) return;
    const t = now();
    for (const g of grants.values()) { // drop expired secrets before writing
      g.access = g.access.filter((a) => a.exp > t || (byAccess.delete(a.hash), false));
      g.refresh = g.refresh.filter((a) => a.exp > t || (byRefresh.delete(a.hash), false));
    }
    const tmp = o.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, clients: [...clients.values()], grants: [...grants.values()] } satisfies Saved), { mode: 0o600 });
    fs.renameSync(tmp, o.file);
  }
  function prune() {
    const t = now();
    for (const [k, p] of pending) if (p.created + PENDING_TTL < t) pending.delete(k);
    for (const [k, c] of codes) if (c.exp < t) codes.delete(k);
    let dropped = false;
    for (const g of [...grants.values()]) if (!g.tokens.length && g.used + EMPTY_IDLE < t) { forget(g); dropped = true; }
    if (dropped) save();
    if (clients.size > MAX_CLIENTS) { // clients nobody connected with, oldest first
      const inUse = new Set([...grants.values()].map((g) => g.clientId));
      for (const c of [...clients.values()].sort((a, b) => a.used - b.used)) if (!inUse.has(c.id) && c.used + CLIENT_IDLE < t) clients.delete(c.id);
    }
  }

  /** The connection's credits as the tools see them. A failed message puts back what the issuer still sees unspent. */
  function pool(g: Grant): TokenSource {
    return {
      left: () => g.tokens.length,
      async take(n) {
        if (g.tokens.length < n) {
          throw new Error(`this connection has ${g.tokens.length} r0 credit${g.tokens.length === 1 ? '' : 's'} left and this message needs ${n}. Add credits in the r0 app: Settings, Connected assistants.`);
        }
        const t = g.tokens.splice(0, n);
        release(t);
        save();
        return t;
      },
      failed(tokens) {
        void (async () => {
          const back: string[] = [];
          for (const t of tokens) if ((await o.checkCredits([t])).ok) back.push(t);
          const put = back.filter((t) => !holder.has(t));
          if (put.length && grants.get(g.id) === g) { g.tokens.unshift(...put); hold(g, put); save(); }
        })();
      },
    };
  }

  function bearer(r: Req): Grant | undefined {
    const m = /^Bearer\s+([A-Za-z0-9_-]{20,100})$/.exec(r.headers.authorization ?? '');
    if (!m) return undefined;
    const h = sha(m[1]), id = byAccess.get(h), g = id ? grants.get(id) : undefined;
    if (!g) return undefined;
    const a = g.access.find((x) => x.hash === h);
    return a && a.exp > now() ? g : undefined;
  }
  const challenge = (error?: string): Res => json(401, { error: error ?? 'unauthorized', error_description: 'Connect this assistant to r0 first; it will open the r0 app to approve.' },
    { 'www-authenticate': `Bearer resource_metadata="${prmUrl}", scope="${SCOPE}"${error ? `, error="${error}"` : ''}`, ...noStore });

  function issueTokens(g: Grant): Res {
    const access = rand(), refresh = rand(), t = now();
    g.access.push({ hash: sha(access), exp: t + ACCESS_TTL }); byAccess.set(sha(access), g.id);
    g.refresh.push({ hash: sha(refresh), exp: t + REFRESH_TTL }); byRefresh.set(sha(refresh), g.id);
    // Only the newest five of each work; the older ones are removed from the lookups too.
    for (const a of g.access.splice(0, Math.max(0, g.access.length - 5))) byAccess.delete(a.hash);
    for (const x of g.refresh.splice(0, Math.max(0, g.refresh.length - 5))) byRefresh.delete(x.hash);
    g.used = t;
    save();
    return json(200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: SCOPE }, noStore);
  }
  function forget(g: Grant) {
    for (const a of g.access) byAccess.delete(a.hash);
    for (const x of g.refresh) byRefresh.delete(x.hash);
    release(g.tokens);
    grants.delete(g.id);
  }
  /** At the limit, the connection without credits that was used least recently makes room (its assistant has to connect
   *  again). Connections that hold credits are never removed for this; when all do, new ones wait. */
  function makeRoom(): boolean {
    if (grants.size < MAX_GRANTS) return true;
    let old: Grant | undefined;
    for (const g of grants.values()) if (!g.tokens.length && !busy.has(g.id) && (!old || g.used < old.used)) old = g;
    if (!old) return false;
    forget(old);
    log({ event: 'remote_mcp_evict_empty' });
    return true;
  }

  const routes: Record<string, Handler> = {
    'GET /.well-known/oauth-protected-resource/mcp': async () => json(200, { resource, authorization_servers: [o.issuer], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'r0', resource_documentation: 'https://docs.r0.computer/mcp.html' }),
    'GET /.well-known/oauth-authorization-server': async () => json(200, {
      issuer: o.issuer, authorization_endpoint: o.issuer + '/oauth/authorize', token_endpoint: o.issuer + '/oauth/token',
      registration_endpoint: o.issuer + '/oauth/register', revocation_endpoint: o.issuer + '/oauth/revoke',
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: [SCOPE],
      authorization_response_iss_parameter_supported: true, service_documentation: 'https://docs.r0.computer/mcp.html',
    }),

    // RFC 7591, public clients only.
    'POST /oauth/register': async (r) => {
      if (r.ip && regLimit.hit(r.ip) < 0) return oauthError(429, 'slow_down', 'too many registrations from this address');
      const m = jsonOf(r);
      if (!m || typeof m !== 'object') return oauthError(400, 'invalid_client_metadata', 'send JSON client metadata');
      const uris = m.redirect_uris;
      if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(goodRedirect)) return oauthError(400, 'invalid_redirect_uri', 'redirect_uris: 1 to 5 https addresses (or http on localhost)');
      if (m.token_endpoint_auth_method && m.token_endpoint_auth_method !== 'none') return oauthError(400, 'invalid_client_metadata', 'only public clients (token_endpoint_auth_method none)');
      if (m.grant_types && (!Array.isArray(m.grant_types) || m.grant_types.some((g: unknown) => g !== 'authorization_code' && g !== 'refresh_token'))) return oauthError(400, 'invalid_client_metadata', 'grant_types: authorization_code and refresh_token only');
      prune();
      if (clients.size >= MAX_CLIENTS) return oauthError(503, 'temporarily_unavailable', 'too many clients; try again later');
      const c: Client = { id: 'r0c_' + rand(18), name: clean(m.client_name, 80) || 'An assistant', redirectUris: uris, created: now(), used: now() };
      clients.set(c.id, c);
      save();
      return json(201, { client_id: c.id, client_id_issued_at: Math.floor(c.created / 1000), client_name: c.name, redirect_uris: c.redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }, noStore);
    },

    'GET /oauth/authorize': async (r) => {
      if (r.ip && authLimit.hit(r.ip) < 0) return oauthError(429, 'slow_down', 'too many requests');
      const q = r.query, c = clients.get(q.get('client_id') ?? ''), uri = q.get('redirect_uri') ?? (c?.redirectUris.length === 1 ? c.redirectUris[0] : '');
      // Without a known client and one of its own addresses, never redirect (RFC 6749 4.1.2.1).
      if (!c) return oauthError(400, 'invalid_client', 'unknown client_id; register first');
      if (!c.redirectUris.includes(uri)) return oauthError(400, 'invalid_request', 'redirect_uri is not one this client registered');
      const back = (error: string, d: string): Res => {
        const u = new URL(uri);
        u.searchParams.set('error', error); u.searchParams.set('error_description', d); u.searchParams.set('iss', o.issuer);
        if (q.get('state')) u.searchParams.set('state', q.get('state')!);
        return { status: 302, headers: { location: u.toString(), ...noStore } };
      };
      if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'response_type must be code');
      const ch = q.get('code_challenge') ?? '';
      if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(ch)) return back('invalid_request', 'PKCE with S256 is required');
      const res = q.get('resource');
      if (res && res.replace(/\/$/, '') !== resource) return back('invalid_target', `resource must be ${resource}`);
      const scope = q.get('scope');
      if (scope && !scope.split(' ').every((s) => s === SCOPE || s === '')) return back('invalid_scope', `the only scope is ${SCOPE}`);
      prune();
      if (pending.size >= MAX_PENDING) return back('temporarily_unavailable', 'too many open requests; try again in a few minutes');
      const p: Pending = { id: rand(24), clientId: c.id, redirectUri: uri, challenge: ch, state: q.get('state')?.slice(0, 500) || undefined, created: now() };
      pending.set(p.id, p);
      c.used = now();
      return { status: 302, headers: { location: o.connectUrl + p.id, ...noStore } };
    },

    // The app's consent page reads what it is asked to approve. The pending id is the capability.
    'GET /oauth/pending': async (r) => {
      const no = appOnly(r); if (no) return no;
      const p = pending.get(r.query.get('id') ?? '');
      if (!p || p.created + PENDING_TTL < now()) return json(404, { error: 'This request has expired or was already answered. Start connecting again from the assistant.' }, noStore);
      const c = clients.get(p.clientId)!;
      return json(200, { client: c.name, redirectHost: new URL(p.redirectUri).host, label: REMOTE_LABEL, expiresIn: Math.max(0, Math.round((p.created + PENDING_TTL - now()) / 1000)) }, noStore);
    },

    // The app approves (with credits) or declines. Answers where the browser goes next.
    'POST /oauth/approve': async (r) => {
      const no = appOnly(r); if (no) return no;
      prune();
      const b = jsonOf(r), p = pending.get(b?.id ?? '');
      if (!p || p.created + PENDING_TTL < now()) return json(404, { error: 'This request has expired or was already answered. Start connecting again from the assistant.' }, noStore);
      const to = (params: Record<string, string>) => {
        const u = new URL(p.redirectUri);
        for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
        u.searchParams.set('iss', o.issuer);
        if (p.state) u.searchParams.set('state', p.state);
        return u.toString();
      };
      if (b.deny === true) { pending.delete(p.id); return json(200, { redirect: to({ error: 'access_denied', error_description: 'The user declined in the r0 app.' }) }, noStore); }
      const credits: unknown = b.credits;
      if (!Array.isArray(credits) || credits.length > MAX_POOL || !credits.every((t) => typeof t === 'string' && t.length < 1000)) return json(400, { error: `credits: up to ${MAX_POOL} credit tokens` }, noStore);
      const uniq = [...new Set(credits as string[])];
      if (heldElsewhere(uniq)) return json(409, { error: 'Some of these credits are already in another connection. Nothing was moved.' }, noStore);
      if (uniq.length) { const v = await o.checkCredits(uniq); if (!v.ok) return json(402, { error: `These credits were not accepted (${v.reason}). Nothing was moved.` }, noStore); }
      if (!pending.delete(p.id)) return json(404, { error: 'This request was already answered.' }, noStore); // two tabs
      if (heldElsewhere(uniq)) return json(409, { error: 'Some of these credits are already in another connection. Nothing was moved.' }, noStore); // moved meanwhile
      if (!makeRoom()) return json(503, { error: 'Too many connections right now; try again later.' }, noStore);
      const c = clients.get(p.clientId)!, secret = rand();
      const g: Grant = { id: 'r0g_' + rand(18), clientId: c.id, clientName: c.name, secretHash: sha(secret), tokens: uniq, created: now(), used: now(), calls: 0, access: [], refresh: [] };
      grants.set(g.id, g); hold(g, uniq);
      const code = rand();
      codes.set(sha(code), { grant: g.id, clientId: c.id, redirectUri: p.redirectUri, challenge: p.challenge, exp: now() + CODE_TTL });
      save();
      log({ event: 'remote_mcp_connect', credits: uniq.length });
      return json(200, { redirect: to({ code }), connection: { id: g.id, secret, client: c.name } }, noStore);
    },

    'POST /oauth/token': async (r) => {
      if (r.ip && tokenLimit.hit(r.ip) < 0) return oauthError(429, 'slow_down', 'too many requests');
      const f = formOf(r);
      if (f.resource && f.resource.replace(/\/$/, '') !== resource) return oauthError(400, 'invalid_target', `resource must be ${resource}`);
      if (f.grant_type === 'authorization_code') {
        const h = sha(f.code ?? ''), c = codes.get(h);
        codes.delete(h); // single use, also when the rest is wrong
        if (!c || c.exp < now() || c.clientId !== f.client_id) return oauthError(400, 'invalid_grant', 'unknown, used or expired code');
        if (f.redirect_uri && f.redirect_uri !== c.redirectUri) return oauthError(400, 'invalid_grant', 'redirect_uri differs from the authorization request');
        if (!pkceOk(f.code_verifier, c.challenge)) return oauthError(400, 'invalid_grant', 'PKCE verifier does not match');
        const g = grants.get(c.grant);
        if (!g) return oauthError(400, 'invalid_grant', 'this connection was removed');
        return issueTokens(g);
      }
      if (f.grant_type === 'refresh_token') {
        const h = sha(f.refresh_token ?? ''), id = byRefresh.get(h), g = id ? grants.get(id) : undefined;
        const x = g?.refresh.find((a) => a.hash === h);
        if (!g || !x || x.exp < now() || (f.client_id && f.client_id !== g.clientId)) return oauthError(400, 'invalid_grant', 'unknown or expired refresh token');
        g.refresh = g.refresh.filter((a) => a !== x); byRefresh.delete(h); // rotated
        return issueTokens(g);
      }
      return oauthError(400, 'unsupported_grant_type', 'authorization_code or refresh_token');
    },

    // RFC 7009: always 200. Revoking a token of a connection ends that client's access; the credits stay for the app.
    'POST /oauth/revoke': async (r) => {
      const h = sha(formOf(r).token ?? ''), id = byAccess.get(h) ?? byRefresh.get(h), g = id ? grants.get(id) : undefined;
      if (g) { for (const a of g.access) byAccess.delete(a.hash); for (const x of g.refresh) byRefresh.delete(x.hash); g.access = []; g.refresh = []; save(); }
      return { status: 200, headers: noStore, body: '' };
    },

    // The app manages a connection with its secret: status, add credits, take unspent credits back, disconnect.
    'POST /oauth/grant': async (r) => {
      const no = appOnly(r); if (no) return no;
      const b = jsonOf(r), g = grants.get(b?.id ?? '');
      if (!g || typeof b.secret !== 'string' || !sameHash(sha(b.secret), g.secretHash)) return json(404, { error: 'This connection does not exist any more.' }, noStore);
      const status = () => ({ id: g.id, client: g.clientName, credits: g.tokens.length, calls: g.calls, created: g.created, used: g.used, connected: g.refresh.some((x) => x.exp > now()) });
      switch (b.op) {
        case 'status': return json(200, status(), noStore);
        case 'add': {
          const add: unknown = b.credits;
          if (!Array.isArray(add) || !add.length || g.tokens.length + add.length > MAX_POOL || !add.every((t) => typeof t === 'string' && t.length < 1000)) return json(400, { error: `credits: a connection holds at most ${MAX_POOL}` }, noStore);
          const fresh = [...new Set(add as string[])].filter((t) => !g.tokens.includes(t));
          if (heldElsewhere(fresh, g)) return json(409, { error: 'Some of these credits are already in another connection. Nothing was moved.' }, noStore);
          const v = await o.checkCredits(fresh);
          if (!v.ok) return json(402, { error: `These credits were not accepted (${v.reason}). Nothing was moved.` }, noStore);
          if (grants.get(g.id) !== g || heldElsewhere(fresh, g)) return json(409, { error: 'This connection changed meanwhile. Nothing was moved.' }, noStore);
          const now2 = fresh.filter((t) => !g.tokens.includes(t));
          if (g.tokens.length + now2.length > MAX_POOL) return json(400, { error: `credits: a connection holds at most ${MAX_POOL}` }, noStore);
          g.tokens.push(...now2); hold(g, now2); save();
          return json(200, status(), noStore);
        }
        case 'take': case 'delete': {
          const back = g.tokens.splice(0);
          release(back);
          if (b.op === 'delete') forget(g);
          save();
          return json(200, { ...(b.op === 'delete' ? { deleted: true } : status()), credits: back }, noStore);
        }
        default: return json(400, { error: 'op: status, add, take or delete' }, noStore);
      }
    },

    'GET /mcp': async () => json(405, { error: 'this server answers POST only (no event stream)' }, { allow: 'POST' }),
    'DELETE /mcp': async () => json(405, { error: 'no sessions to end' }, { allow: 'POST' }),
    'POST /mcp': async (r) => {
      const origin = r.headers.origin;
      if (origin && !(o.origins ?? []).includes(origin)) return json(403, { error: 'this origin may not call r0\'s MCP server' });
      const g = bearer(r);
      if (!g) return challenge(r.headers.authorization ? 'invalid_token' : undefined);
      const pv = r.headers['mcp-protocol-version'];
      if (pv && !PROTOCOL_VERSIONS.includes(pv) && pv !== '2025-11-25') return json(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `unsupported MCP-Protocol-Version: ${pv.slice(0, 20)}` } });
      let msg: any;
      try { msg = JSON.parse(text(r.body)); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
      if (Array.isArray(msg)) return json(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batches are not supported' } });
      const isChat = msg?.method === 'tools/call' && msg?.params?.name === 'r0_chat';
      if (msg?.method === 'tools/call') {
        const slow = callLimit.hit(g.id) < 0 || (msg?.params?.name === 'r0_verify_enclave' && checkLimit.hit(g.id) < 0);
        if (slow) return json(200, { jsonrpc: '2.0', id: msg.id ?? null, result: { content: [{ type: 'text', text: `Too many calls on this connection: at most ${CALLS_PER_MIN} a minute, ${CHECKS_PER_MIN} of them fresh enclave checks. Wait a minute.` }], isError: true } });
      }
      if (isChat) {
        if ((busy.get(g.id) ?? 0) >= MAX_BUSY) return json(200, { jsonrpc: '2.0', id: msg.id ?? null, result: { content: [{ type: 'text', text: `This connection already has ${MAX_BUSY} messages in progress; wait for one to finish.` }], isError: true } });
        busy.set(g.id, (busy.get(g.id) ?? 0) + 1);
      }
      try {
        const reply = await mcpHandler({ ...o.mcp, tokens: pool(g), remote: true, log: (l) => log({ event: 'remote_mcp', reason: l.split(' ').slice(0, 2).join(' ').slice(0, 40) }) })(msg);
        if (isChat) { g.calls++; g.used = now(); save(); }
        return reply ? json(200, reply, noStore) : { status: 202, headers: noStore, body: '' };
      } finally {
        if (isChat) { const n = (busy.get(g.id) ?? 1) - 1; if (n) busy.set(g.id, n); else busy.delete(g.id); }
      }
    },
  };
  return { routes, sizes: () => ({ clients: clients.size, grants: grants.size, pending: pending.size }) };
}
