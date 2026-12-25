// S1-trial: the free Shielded trial on the device (only when r0's /config lists `shielded.trial`, which it does only
// after the owner opened the trial). A day's trial tokens (5) are asked for directly, like the Verified free credits:
// at app start, not next to a message, so the address that asked is not tied to when a message is sent. Each token
// pays for one Shielded message on a trial model (cheap and mid-priced ones, short answers), sent through the relay.
// Tokens are blind-signed with their own key, kept in the encrypted vault, never synced (a token works once).
import * as vault from './vault.ts';
import { API, type Config } from './api.ts';
import { oneAtATime } from './keyQueue.ts';
import { b64url, b64urlDecode } from '../../../attest/src/bytes.ts';
import type { SavedPending } from '../../../attest/src/credits.ts';
import { SHIELDED_TRIAL_ORIGIN } from '../../../attest/src/shieldedTrial.ts';
import { withLocalReset } from './utcReset.ts';

const KEY = 'shield-trial';
interface TrialState { key: string; tokens: string[]; /** UTC day of the last answered claim */ day?: string; pending?: { body: string; saved: SavedPending[] }; /** why today's claim was refused (a third-party relay) */ refused?: string }

export const TRIAL_USED_UP = "Today's free Shielded messages are used up. They are counted per network address, which phone networks, offices and VPNs often share. They reset at 00:00 UTC. With an invite code (Settings, under Shielded) you can go on. Nothing was sent.";
/** A relay run by someone else cannot hand out the trial (r0 counts it per IP address). A relay from before 2026-12-25
 *  answers 404 without a reason; newer ones answer 403 with this sentence. */
export const TRIAL_NOT_HERE = 'The free Shielded trial is given out by r0 per IP address, so it is not available through a third-party relay. Use an invite code (Settings, under Shielded), or try Shielded on app.r0.computer.';
export const NOT_IN_TRIAL = 'This Shielded model is not in the free trial. Pick a model marked "Free trial", or add an invite code in Settings, under Shielded. Nothing was sent.';

const locked = <T>(f: () => Promise<T>) => oneAtATime('shield-trial', f);
const today = () => new Date().toISOString().slice(0, 10);

export function trialOpen(c: Config | undefined): boolean { return !!c?.shielded?.trial?.key; }
export function inTrial(c: Config | undefined, id: string): boolean { return !!c?.shielded?.trial?.models.includes(id); }

async function state(c: Config): Promise<TrialState | undefined> {
  const s = await vault.get<TrialState>(KEY);
  return s && s.key === c.shielded?.trial?.key ? s : undefined; // a new key voids old tokens
}
/** Unspent trial tokens on this device. */
export async function trialCount(c: Config): Promise<number> { return (await state(c))?.tokens.length ?? 0; }

/** Asks for today's tokens once a day (direct request: the gateway counts per address). Returns how many arrived.
 *  The blinded requests are stored before sending, so a lost answer is asked for again with the same ones. */
export function claimTrial(c: Config): Promise<number> {
  const t = c.shielded?.trial;
  if (!t) return Promise.resolve(0);
  return locked(async () => {
    let s: TrialState = (await state(c)) ?? { key: t.key, tokens: [] };
    if (s.day === today() && !s.pending) return 0;
    if (!s.pending) {
      const { prepareTokens } = await import('./tokenWork.ts'); // U-tokenworker: in a worker
      const pend = await prepareTokens(b64urlDecode(t.key), SHIELDED_TRIAL_ORIGIN, t.perDay);
      s = { ...s, pending: { body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }), saved: pend.map((p) => p.save()) } };
      await vault.put(KEY, s);
    }
    let r: Response, j: any;
    try {
      r = await fetch(API + '/credits/shielded-trial', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: s.pending!.body });
      j = await r.json();
    } catch { return 0; } // asked again at the next start, with the same requests
    if (r.status === 429) { await vault.put(KEY, { ...s, pending: undefined, day: today(), refused: undefined }); return 0; }
    if (r.status === 403 || r.status === 404) {
      const why = r.status === 403 && typeof j?.error === 'string' && j.error.length < 400 ? j.error : TRIAL_NOT_HERE;
      await vault.put(KEY, { ...s, pending: undefined, day: today(), refused: why }); return 0; // not asked again today
    }
    if (!r.ok || !Array.isArray(j?.responses)) { if (r.status < 500) await vault.put(KEY, { ...s, pending: undefined }); return 0; }
    const { finalizeTokens } = await import('./tokenWork.ts');
    const got = await finalizeTokens(b64urlDecode(t.key), s.pending!.saved, j.responses.map((x: string) => b64urlDecode(x)), SHIELDED_TRIAL_ORIGIN)
      .catch(() => [] as string[]); // a wrong signature does not get better by asking again
    await vault.put(KEY, { key: t.key, tokens: [...s.tokens, ...got], day: today() });
    return got.length;
  });
}

/** One trial token for a message. Throws a plain sentence (nothing sent) when there is none. */
export function takeTrial(c: Config): Promise<string> {
  return locked(async () => {
    const s = await state(c);
    if (!s?.tokens.length && s?.refused && s.day === today()) throw Object.assign(new Error(`${s.refused} Nothing was sent.`), { code: 'trial-refused' });
    if (!s?.tokens.length) throw Object.assign(new Error(withLocalReset(TRIAL_USED_UP)), { code: 'trial-used-up' });
    await vault.put(KEY, { ...s, tokens: s.tokens.slice(1) });
    return s.tokens[0];
  });
}

/** A token the gateway did not spend (it refused before using it, or the provider failed). */
export function giveBackTrial(c: Config, tok: string): Promise<void> {
  return locked(async () => { const s = await state(c); if (s && !s.tokens.includes(tok)) await vault.put(KEY, { ...s, tokens: [tok, ...s.tokens] }); });
}
