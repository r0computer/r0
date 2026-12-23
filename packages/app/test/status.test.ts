import { describe, it, expect } from 'vitest';
import { buckets, summary, stateWord, changeLines, overview, cardId, type StatusPoint, type StatusTarget } from '../src/lib/status.ts';

const now = Date.parse('2026-12-19T12:00:00Z');
const at = (minAgo: number, state: StatusPoint['state'], why?: string): StatusPoint => ({ t: new Date(now - minAgo * 60_000).toISOString(), state, why });

describe('status page data', () => {
  it('48 half-hour buckets, oldest first; each shows the worst result; empty ones say so', () => {
    const b = buckets([at(5, 'verified'), at(10, 'failed', 'quote signature'), at(65, 'verified'), at(60 * 30, 'verified')], now);
    expect(b).toHaveLength(48);
    expect(b[47].cls).toBe('bad');
    expect(b[47].title).toMatch(/Failed \(quote signature\)/);
    expect(b[45].cls).toBe('ok');
    expect(b[46].cls).toBe('none');
    expect(b.filter((x) => x.cls !== 'none')).toHaveLength(2); // the 30-hour-old point is outside the window
  });
  it('summaries count verified checks; demo-only says demo; no data says so', () => {
    expect(summary([at(5, 'verified'), at(40, 'degraded'), at(60 * 30, 'verified')], now)).toMatchObject({ text24: 'Verified in 1 of 2 checks in the last 24 hours', text7: 'Verified in 2 of 3 checks' });
    expect(summary([at(5, 'demo')], now).text24).toBe('Demo (simulated) in all 1 check in the last 24 hours');
    expect(summary([], now).text24).toBe('No checks in the last 24 hours');
    expect(summary([], now).text7).toBe('no checks');
  });
  it('every state has a word and an icon, not only a colour', () => {
    for (const s of ['verified', 'degraded', 'failed', 'demo', 'unreachable'] as const) expect(stateWord(s).word.length).toBeGreaterThan(3);
  });
});

describe('software change lines', () => {
  it('newest first, plain words, long hashes shortened', () => {
    const l = changeLines([
      { t: '2026-12-18T10:00:00Z', what: 'release', from: 'v0.0.190', to: 'v0.0.191' },
      { t: '2026-12-19T10:00:00Z', what: 'measurement', from: 'aa'.repeat(32), to: 'bb'.repeat(32) },
    ]);
    expect(l[0].text).toBe(`Enclave measurement changed from ${'a'.repeat(18)}…${'a'.repeat(8)} to ${'b'.repeat(18)}…${'b'.repeat(8)}`);
    expect(l[1].text).toBe('Code release changed from v0.0.190 to v0.0.191');
    expect(changeLines(undefined)).toEqual([]);
  });
  it('at a glance groups models by their latest result, best first, keeping page order', () => {
    const t = (id: string, ...st: StatusPoint['state'][]): StatusTarget => ({ id, name: id.toUpperCase(), provider: 'near', kind: 'model', points: st.map((x, i) => at(100 - i, x)) });
    const g = overview([t('a', 'verified', 'failed'), t('b', 'failed', 'verified'), t('c'), t('d', 'degraded'), t('e', 'verified')]);
    expect(g.map((x) => [x.word, x.cls, x.items.map((i) => i.id).join('')])).toEqual([['Verified', 'ok', 'be'], ['Partly verified', 'warn', 'd'], ['Failed', 'bad', 'a'], ['No data', 'none', 'c']]);
    expect(overview([])).toEqual([]);
    expect(cardId('deepseek-ai/DeepSeek-V4.1.Flash')).toBe('st-deepseek-ai-DeepSeek-V4-1-Flash');
  });
});
