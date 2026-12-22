// M1b: connections of web assistants to r0's remote MCP server (gateway remoteMcp.ts). The consent page of the OAuth
// flow is this app: it shows who asks, says that checks then run on r0's server, and moves unspent credits from this
// device's wallet to the connection. Each connection's id and management secret stay in the encrypted vault (and in a
// backup that includes credits, since the secret can take credits back); never in sync. Every call goes through the
// relay, so r0 does not see this device's address next to the connection.
import * as vault from './vault.ts';
import { ohttp, type Config } from './api.ts';
import { ohttpFetch, collect } from '../../../attest/src/client.ts';
import { take, giveBack, importTokens } from './credits.ts';
import { valid, MAX_CONNECTIONS, type Connection } from './connectValid.ts';

export { valid, type Connection };

export interface Pending { client: string; redirectHost: string; label: string; expiresIn: number }
export interface Status { id: string; client: string; credits: number; calls: number; created: number; used: number; connected: boolean }

const KEY = 'mcp-connections';
/** Credits moved in one step; the server holds at most 2,000 per connection. */
export const MAX_MOVE = 500;

/** The pending id from "#/connect/<id>", or undefined. */
export function pendingIdOf(hash: string): string | undefined {
  const m = /^#\/connect\/([A-Za-z0-9_-]{20,60})$/.exec(hash);
  return m?.[1];
}

export async function list(): Promise<Connection[]> {
  return ((await vault.get<Connection[]>(KEY)) ?? []).filter(valid);
}
async function keep(c: Connection) {
  await vault.update<Connection[]>(KEY, (old) => [c, ...(old ?? []).filter(valid).filter((x) => x.id !== c.id)].slice(0, MAX_CONNECTIONS));
}
async function forget(id: string) {
  await vault.update<Connection[]>(KEY, (old) => (old ?? []).filter(valid).filter((x) => x.id !== id));
}

async function call(c: Config, method: 'GET' | 'POST', path: string, body?: object): Promise<{ status: number; json: any }> {
  const res = await ohttpFetch(ohttp(c), method, path, body ? [['content-type', 'application/json']] : [], body ? new TextEncoder().encode(JSON.stringify(body)) : new Uint8Array());
  const raw = new TextDecoder().decode(await collect(res.body));
  let json: any; try { json = JSON.parse(raw); } catch { json = {}; }
  return { status: res.status, json };
}
const said = (j: any, fallback: string) => (typeof j?.error === 'string' ? j.error.slice(0, 300) : fallback);

export async function pending(c: Config, id: string): Promise<Pending> {
  const r = await call(c, 'GET', `/oauth/pending?id=${encodeURIComponent(id)}`);
  if (r.status !== 200) throw new Error(said(r.json, `r0 could not read this request (error ${r.status}).`));
  const j = r.json;
  return { client: String(j.client ?? 'An assistant').slice(0, 80), redirectHost: String(j.redirectHost ?? '').slice(0, 200), label: String(j.label ?? ''), expiresIn: Number(j.expiresIn) || 0 };
}

/** Approves with `n` credits from this device's wallet. Returns where the browser goes next (back to the assistant). */
export async function approve(c: Config, id: string, n: number): Promise<string> {
  if (!Number.isInteger(n) || n < 0 || n > MAX_MOVE) throw new Error(`Move between 0 and ${MAX_MOVE} credits.`);
  const tokens = n ? await take(c, n, undefined, true) : []; // quiet: moving is not spending, so no usage line
  let r: { status: number; json: any };
  try { r = await call(c, 'POST', '/oauth/approve', { id, credits: tokens }); }
  catch (e) { await giveBack(c, tokens, undefined, true); throw e; } // if they did reach the connection, whichever side spends first wins
  if (r.status !== 200 || typeof r.json?.redirect !== 'string') {
    await giveBack(c, tokens, undefined, true);
    throw new Error(said(r.json, `r0 refused (error ${r.status}). Your credits stayed on this device.`));
  }
  const k = r.json.connection;
  if (k) await keep({ id: String(k.id), secret: String(k.secret), client: String(k.client ?? 'An assistant').slice(0, 80), created: new Date().toISOString() });
  return safeRedirect(r.json.redirect);
}

export async function decline(c: Config, id: string): Promise<string> {
  const r = await call(c, 'POST', '/oauth/approve', { id, deny: true });
  if (r.status !== 200 || typeof r.json?.redirect !== 'string') throw new Error(said(r.json, `r0 could not answer (error ${r.status}).`));
  return safeRedirect(r.json.redirect);
}

/** Only http(s) addresses: the server checked the address at registration, this is a second line. */
export function safeRedirect(u: string): string {
  const x = new URL(u);
  if (x.protocol !== 'https:' && x.protocol !== 'http:') throw new Error('The assistant gave an address r0 will not open.');
  return x.toString();
}

async function grant(c: Config, k: Connection, op: 'status' | 'add' | 'take' | 'delete', credits?: string[]) {
  const r = await call(c, 'POST', '/oauth/grant', { id: k.id, secret: k.secret, op, ...(credits ? { credits } : {}) });
  if (r.status === 404) { await forget(k.id); throw Object.assign(new Error(said(r.json, 'This connection does not exist any more.')), { gone: true }); }
  if (r.status !== 200) throw new Error(said(r.json, `r0 could not do this (error ${r.status}).`));
  return r.json;
}

export async function status(c: Config, k: Connection): Promise<Status> { return grant(c, k, 'status'); }

export async function addCredits(c: Config, k: Connection, n: number): Promise<Status> {
  if (!Number.isInteger(n) || n < 1 || n > MAX_MOVE) throw new Error(`Add between 1 and ${MAX_MOVE} credits.`);
  const tokens = await take(c, n, undefined, true);
  try { return await grant(c, k, 'add', tokens); } catch (e) { await giveBack(c, tokens, undefined, true); throw e; }
}

/** Unspent credits come back to this device's wallet. Returns how many. */
export async function takeBack(c: Config, k: Connection): Promise<number> {
  const j = await grant(c, k, 'take');
  return importTokens(c, Array.isArray(j.credits) ? j.credits.filter((t: unknown) => typeof t === 'string') : []);
}

/** U-restore: connections from a backup that this device does not have. */
export async function addEntries(add: Connection[]) {
  await vault.update<Connection[]>(KEY, (old) => {
    const cur = (old ?? []).filter(valid), ids = new Set(cur.map((x) => x.id));
    return [...cur, ...add.filter(valid).filter((x) => !ids.has(x.id))].slice(0, MAX_CONNECTIONS);
  });
}

/** Ends the connection: the assistant loses access, unspent credits come back. Returns how many. */
export async function disconnect(c: Config, k: Connection): Promise<number> {
  let back = 0;
  try {
    const j = await grant(c, k, 'delete');
    back = await importTokens(c, Array.isArray(j.credits) ? j.credits.filter((t: unknown) => typeof t === 'string') : []);
  } catch (e: any) { if (!e?.gone) throw e; }
  await forget(k.id);
  return back;
}
