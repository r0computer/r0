// S1-trial: a public free trial of Shielded models, OFF unless R0_SHIELDED_TRIAL=1 (set only after the owner writes
// "S1 PUBLIC" in TASK.md). Built like the Verified free tier: blind tokens handed out on direct requests, counted per
// IP per UTC day (the counter keys are salted hashes, renewed daily), spent later through the relay where the IP is not
// known, so r0 cannot link a trial message to an address. Its own key and its own counter: trial tokens are not
// Verified credits, not bought Shielded credits and not invite tickets, and none of those are trial tokens.
// One token pays for one message on a cheap or mid-priced model, with a short answer; the gateway's daily Shielded
// spend cap (shielded.ts) covers trial and invited messages together.
import { createHash } from 'node:crypto';
import { json, type Req, type Res } from './types.ts';
import { freeKey, RateLimiter } from './ratelimit.ts';
import type { CreditIssuer } from './credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { log } from './log.ts';

/** SA-sharedip: per network address, which phone networks, offices and VPNs share. */
export const TRIAL_USED_UP_GW = "Today's free Shielded messages are used up. They are counted per network address, and phone networks, offices and VPNs often share one, so someone else on yours may have taken them. They reset at 00:00 UTC.";
import { TRIAL_PER_DAY, TRIAL_MAX_CREDITS } from '../../attest/src/shieldedTrial.ts';

export class ShieldedTrial {
  private limit: RateLimiter;
  private answered = new Map<string, number>(); // claim hash -> time: a lost answer asked again is not counted twice
  constructor(readonly issuer: CreditIssuer, readonly perDay = TRIAL_PER_DAY, readonly maxCredits = TRIAL_MAX_CREDITS, private now = () => Date.now()) {
    this.limit = new RateLimiter(perDay, 24 * 3600 * 1000);
  }
  /** Is this model (by its normal price) in the trial? */
  allows(m: { credits: number }): boolean { return m.credits <= this.maxCredits; }

  /** POST /credits/shielded-trial { requests: [blinded, ...] }, direct only (the IP is the counter). */
  async issue(r: Req): Promise<Res> {
    if (r.via !== 'direct' || !r.ip) return json(400, { error: 'trial messages must be requested directly' });
    let reqs: unknown;
    try { reqs = JSON.parse(new TextDecoder().decode(r.body)).requests; } catch { return json(400, { error: 'bad json' }); }
    if (!Array.isArray(reqs) || reqs.length < 1 || reqs.length > this.perDay || !reqs.every((x) => typeof x === 'string' && x.length < 1000)) return json(400, { error: 'bad request count' });
    const claim = createHash('sha256').update(JSON.stringify(reqs)).digest('hex');
    const t = this.now();
    for (const [k, at] of this.answered) if (t - at > 24 * 3600_000 || this.answered.size > 50_000) this.answered.delete(k); else break;
    const again = this.answered.has(claim);
    // SA-memsoak: counted per IPv6 /64 like the free credits (per address, one IPv6 user could take 5 messages per
    // address and use up the visitors' shared daily cap); a full table answers busy, not "used up".
    const who = freeKey(r.ip);
    if (!again && this.limit.full(who)) return json(503, { error: 'busy, try again in a minute' }, { 'retry-after': '30' });
    const left = again ? Math.max(0, this.limit.remaining(who)) : this.limit.hit(who, reqs.length);
    if (left < 0) return json(429, { error: TRIAL_USED_UP_GW, remaining: Math.max(0, this.limit.remaining(who)) });
    try {
      const resps = await this.issuer.issue((reqs as string[]).map(b64urlDecode));
      this.answered.set(claim, t);
      log({ event: 'shielded_trial_tokens', count: reqs.length });
      return json(200, { responses: resps.map(b64url), remaining: left });
    } catch { if (!again) this.limit.give(who, reqs.length); return json(400, { error: 'invalid token request' }); }
  }
}
