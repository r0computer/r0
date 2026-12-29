// S1d part 2: Shielded invite tickets on the device. Shielded models are invite-only. The invite code and the unspent
// tickets live in the encrypted vault (never synced: a ticket is spent once, on one device). Tickets are blind-signed
// (Privacy Pass, like credits, with a separate issuer key), so r0 sees which code asked for a batch, but not which
// message a ticket later pays for.
//
// Timing: the first batch is asked for when the code is entered; later batches when fewer than LOW are left, after a
// random wait, so asking for a batch does not sit right next to a message.
import * as vault from './vault.ts';
import { ohttp, type Config } from './api.ts';
import { oneAtATime } from './keyQueue.ts';
import { b64url, b64urlDecode } from '../../../attest/src/bytes.ts';
import type { SavedPending } from '../../../attest/src/credits.ts';
import { withLocalReset } from './utcReset.ts';
/** = TICKET_ORIGIN in attest/credits.ts (a unit test checks it; importing it here would load the token libraries on the page) */
export const TICKET_ORIGIN = ['shielded-ticket.r0.computer'];

const KEY = 'shield-invite';
export const BATCH = 10;
export const LOW = 3;

interface Pending { body: string; saved: SavedPending[] }
export interface InviteState { code: string; ticketKey: string; tokens: string[]; pending?: Pending; /** the code has no tickets left today */ limitDay?: string }

export const NO_INVITE = 'Shielded models are invite-only. Add your invite code in Settings, under Shielded. Nothing was sent.';
export const LIMIT = 'Your invite code has used its tickets for today. More are given from midnight UTC. Nothing was sent.';

/** Same shape as the gateway's check (shieldedTickets.ts normalCode). */
export function normalCode(code: string): string { const u = code.toUpperCase(), i = u.lastIndexOf('R0I'); return (i < 0 ? u : u.slice(i + 3)).replace(/[^A-Z2-7]/g, ''); } // NIGHT-53d
export function looksLikeCode(code: string): boolean { const n = normalCode(code).length; return n >= 20 && n <= 40; }

const locked = <T>(f: () => Promise<T>) => oneAtATime('shield-tickets', f);
const today = () => new Date().toISOString().slice(0, 10);

export async function invite(): Promise<InviteState | undefined> { return vault.get<InviteState>(KEY); }
/** Unspent tickets for the server's current ticket key (a new key voids old tickets). */
export async function ticketCount(c: Config): Promise<number> { const s = await invite(); return s && s.ticketKey === c.shielded?.ticketKey ? s.tokens.length : 0; }
export function removeInvite(): Promise<void> { return locked(() => vault.del(KEY)); }

/** Asks for one batch. Must run under the lock. The blinded requests are stored before sending, so a lost answer is asked
 *  for again with the same ones (the gateway does not count them twice). */
async function fill(c: Config, s: InviteState): Promise<InviteState> {
  const key = c.shielded?.ticketKey;
  if (!key) throw new Error('Shielded models are not switched on.');
  if (s.ticketKey !== key) s = { code: s.code, ticketKey: key, tokens: [] }; // key changed: old tickets and requests are void
  if (!s.pending) {
    const { prepareTokens } = await import('./tokenWork.ts'); // U-tokenworker: in a worker
    const pend = await prepareTokens(b64urlDecode(key), TICKET_ORIGIN, BATCH);
    s = { ...s, pending: { body: JSON.stringify(pend.map((p) => b64url(p.request))), saved: pend.map((p) => p.save()) } };
    await vault.put(KEY, s);
  }
  const { shieldedTickets } = await import('../../../attest/src/shieldedChat.ts');
  const r = await shieldedTickets(ohttp(c), s.code, JSON.parse(s.pending!.body)).catch(() => { throw Object.assign(new Error('No complete answer from r0. Nothing was sent; try again.'), { code: 'lost' }); });
  if (r.status === 429) { s = { ...s, limitDay: today() }; await vault.put(KEY, s); throw Object.assign(new Error(withLocalReset(LIMIT)), { code: 'limit' }); }
  if (r.status === 403) throw Object.assign(new Error(String(r.json?.error ?? 'This invite code is not known.')), { code: 'unknown' });
  if (r.status !== 200 || !Array.isArray(r.json?.responses)) throw new Error(String(r.json?.error ?? `r0 answered ${r.status}`));
  const { finalizeTokens } = await import('./tokenWork.ts');
  const got = await finalizeTokens(b64urlDecode(key), s.pending!.saved, r.json.responses.map((x: string) => b64urlDecode(x)), TICKET_ORIGIN)
    .catch(async (e) => { await vault.put(KEY, { ...s, pending: undefined }); throw e; }); // a wrong signature does not get better by asking again
  s = { code: s.code, ticketKey: key, tokens: [...s.tokens, ...got] };
  await vault.put(KEY, s);
  return s;
}

/** Saves a code after r0 accepted it (the first batch of tickets comes with it). A code at its daily limit is kept. */
export function setInvite(c: Config, code: string): Promise<number> {
  return locked(async () => {
    const clean = code.trim();
    if (!looksLikeCode(clean)) throw new Error('That does not look like an invite code (r0i- followed by groups of four letters and digits).');
    const old = await invite();
    const start: InviteState = { code: clean, ticketKey: c.shielded?.ticketKey ?? '', tokens: old && old.ticketKey === c.shielded?.ticketKey ? old.tokens : [] };
    try { return (await fill(c, start)).tokens.length; }
    catch (e: any) {
      if (e?.code === 'limit') { await vault.put(KEY, { ...start, pending: undefined, limitDay: today() }); return start.tokens.length; }
      // A lost answer keeps the code and its blinded requests, so asking again does not count twice. A refused code is
      // not kept: what was here before comes back.
      if (e?.code !== 'lost') { if (old) await vault.put(KEY, old); else await vault.del(KEY); }
      throw e;
    }
  });
}

let later: ReturnType<typeof setTimeout> | undefined;
/** Fills up in the background after a random wait (5-90 s), so a batch is not asked for right next to a message. */
function topUpLater(c: Config) {
  if (later) return;
  later = setTimeout(() => { later = undefined; void locked(async () => { const s = await invite(); if (s && s.tokens.length < LOW && s.limitDay !== today()) await fill(c, s); }).catch(() => {}); }, 5_000 + Math.random() * 85_000);
}

/** Takes one ticket for a Shielded message. Errors carry a plain sentence and nothing has been sent. */
export function takeTicket(c: Config): Promise<string> {
  return locked(async () => {
    let s = await invite();
    if (!s) throw Object.assign(new Error(NO_INVITE), { code: 'no-invite' });
    if (s.ticketKey !== c.shielded?.ticketKey || !s.tokens.length) {
      if (s.limitDay === today() && s.ticketKey === c.shielded?.ticketKey) throw Object.assign(new Error(withLocalReset(LIMIT)), { code: 'limit' });
      s = await fill(c, s);
    }
    const t = s.tokens[0];
    await vault.put(KEY, { ...s, tokens: s.tokens.slice(1) });
    if (s.tokens.length - 1 < LOW) topUpLater(c);
    return t;
  });
}

/** A ticket the gateway did not spend (it answered before using it, or gave it back on a provider failure). */
export function giveBackTicket(c: Config, t: string): Promise<void> {
  return locked(async () => { const s = await invite(); if (s && s.ticketKey === c.shielded?.ticketKey && !s.tokens.includes(t)) await vault.put(KEY, { ...s, tokens: [t, ...s.tokens] }); });
}
