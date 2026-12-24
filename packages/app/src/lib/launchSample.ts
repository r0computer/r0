// LCARD v2: the sample card the launch page opens with. An invented token; nothing on it was checked, and the page says
// so. It shows every state a real card can show: kept, changed, a warning not followed, and after launch "kept",
// "changed" and "unknown".
import type { Opened, Plan } from '../../../attest/src/launchCard.ts';
import { NOTHING_PROMISED } from '../../../attest/src/launchCard.ts';
import type { Line } from './launchChain.ts';

const R = (n: number) => '0x' + String(n).repeat(64).slice(0, 64);
const plan: Plan = {
  v: 2, wallet: '0x' + '5'.repeat(40), promises: NOTHING_PROMISED, links: ['https://lantern.example'], shareAt: [], lockAt: '0x' + '6'.repeat(40),
  name: { chosen: { name: 'Lantern Square', ticker: 'LNSQ' }, ai: { name: 'Lantern Square', ticker: 'LNSQ' }, why: 'Short, tied to the town square, and easy to say.', r: R(1) },
  about: { chosen: 'A community token for the lantern festival in an invented town square.', ai: 'A community token whose fees help pay for a yearly lantern festival.', why: 'Says what the token is for and promises nothing.', r: R(1) },
  picture: { chosen: 'A paper lantern drawn in thin white lines on black.', ai: 'A paper lantern drawn in thin white lines on black.', why: 'Matches the name and reads well when small.', r: R(1) },
  share: { chosen: 20, ai: 5, why: 'A small creator share leaves most tokens with buyers.', r: R(1), warn: 'A 20% share with only 5% locked lets the creator sell 15% of the supply at any time.', on: 20, wr: R(2) },
  lock: { chosen: { percent: 5, months: 12 }, ai: { percent: 5, months: 12 }, why: 'Locking the whole share for a year shows the creator plans to stay.', r: R(1) },
  fees: { chosen: 'Half to the festival wallet, half to the creator.', ai: 'Half to the festival wallet, half to the creator.', why: 'Buyers can see where the fees go.', r: R(1) },
};
const lockedAt = '2026-12-20T09:12:00.000Z';
const ai = (k: keyof Plan) => plan[k] as any;
export const SAMPLE: { o: Opened; lines: Line[]; anchored: string; token: string; created: string } = {
  o: {
    plan, lockedAt, model: 'an open model in a checked enclave',
    rows: (['name', 'about', 'picture', 'share', 'lock', 'fees'] as const).map((k) => {
      const p = ai(k);
      const kept = JSON.stringify(p.ai) === JSON.stringify(p.chosen);
      return { field: k, chosen: p.chosen, ai: p.ai, why: p.why, kept, ...(p.warn ? { warn: p.warn, warnOn: p.on, ignored: true } : { ignored: false }), suggestedAt: lockedAt };
    }),
    check: { points: [{ title: 'Large share, small lock', why: 'The creator could sell 15% of the supply at any time after launch.', fix: 'Lock the whole 20% or lower the share to 5%.', part: 'share' }], ok: '', at: lockedAt },
  },
  anchored: '2026-12-20T10:00:00.000Z',
  token: '0x' + '7'.repeat(40),
  created: '2026-12-21T15:40:00.000Z',
  lines: [
    { label: 'Name', plan: 'Lantern Square', chain: 'Lantern Square', state: 'as planned', source: 'name() on the token (sample)' },
    { label: 'Ticker', plan: 'LNSQ', chain: 'LNSQ', state: 'as planned', source: 'symbol() on the token (sample)' },
    { label: 'Links', plan: 'https://lantern.example', chain: 'https://lantern.example', state: 'as planned', source: 'metadata() on the token (sample)' },
    { label: 'Creator share', plan: '20% at the launch wallet and 0x6666…6666', chain: '12% there now', state: 'changed', source: 'balanceOf() and totalSupply() (sample)' },
    { label: 'Lock', plan: '5% for 12 months at 0x6666…6666', chain: '5% at the lock address now, planned until 2027-12-21', state: 'as planned', source: "balanceOf() of the lock address (sample); the lock contract's own rules are not read" },
    { label: 'Fee split', plan: plan.fees.chosen, chain: 'not read', state: 'unknown', source: 'where fees go depends on the launch contract, which this card does not interpret' },
  ],
};
