import { describe, it, expect } from 'vitest';
import { checkSummary, agoWords } from '../src/lib/checkLines.ts';

const at = '2026-12-29T20:00:00Z', now = Date.parse(at) + 30_000;
const ok = (id: string) => ({ id, status: 'pass' as const });
const NEAR = ['report', 'quote', 'intel', 'debug', 'fresh', 'binding', 'compose', 'eventlog', 'gpu', 'gpu-nonce', 'keylog'].map(ok);

describe('check sheet lines (APP-look Checked.html)', () => {
  it('all three lines, with the chip makers that signed', () => {
    const s = checkSummary({ state: 'verified', checks: NEAR, verifiedAt: at }, now);
    expect(s.title).toBe('Checked by your device');
    expect(s.lines.map((l) => [l.state, l.text])).toEqual([
      ['ok', 'Intel and NVIDIA signed its report a moment ago.'],
      ['ok', 'Its fingerprint is the published one.'],
      ['ok', 'The key was made inside it. r0 doesn\u2019t have it.'],
    ]);
  });
  it('says so when r0 compares the software with its own list', () => {
    const s = checkSummary({ state: 'verified', checks: [...NEAR, ok('registry')], verifiedAt: at }, now);
    expect(s.lines[1].text).toBe('Its fingerprint is on the list r0 publishes.');
  });
  it('a line that cannot be shown gets today\u2019s words and the title "Checked, with notes"', () => {
    const s = checkSummary({ state: 'degraded', checks: [...NEAR.filter((c) => c.id !== 'compose'), { id: 'compose', status: 'warn' }, { id: 'containers', status: 'skip' }], verifiedAt: at }, now);
    expect(s.title).toBe('Checked, with notes');
    // four fixes (4): one short sentence on the first level, today's words in `long` (Every check, one by one)
    expect(s.lines[1]).toMatchObject({ state: 'note', text: 'Two parts of this were not fully checked.', long: 'The configuration was reported but not measured at boot and the provider can update helper software after boot.' });
    expect(s.lines[0].state).toBe('ok');
  });
  it('a failed check: Stopped, the line in red words', () => {
    const s = checkSummary({ state: 'failed', checks: [...NEAR.filter((c) => c.id !== 'binding'), { id: 'binding', status: 'fail' }], verifiedAt: at }, now);
    expect(s.title).toBe('Stopped');
    expect(s.lines[2]).toMatchObject({ state: 'fail', text: 'Only this enclave can read your messages: failed.' });
  });
  it('AMD machines name AMD; time words', () => {
    const s = checkSummary({ state: 'verified', checks: [ok('amd'), ok('binding'), ok('compose')], verifiedAt: at }, now);
    expect(s.lines[0].text).toBe('AMD signed its report a moment ago.');
    expect(agoWords(at, Date.parse(at) + 5 * 60_000)).toBe('5 minutes ago');
    expect(agoWords(at, Date.parse(at) + 61 * 60_000)).toBe('an hour ago');
    expect(agoWords(at, Date.parse(at) + 3 * 3600_000)).toBe('3 hours ago');
  });
  it('a line not fully shown says it in one short sentence of at most 12 words (four fixes (4))', async () => {
    const { shortNote } = await import('../src/lib/checkLines.ts');
    const s = checkSummary({ state: 'degraded', checks: [...NEAR, { id: 'engine', status: 'warn' }], verifiedAt: at }, now);
    expect(s.lines[1]).toMatchObject({ state: 'note', text: 'It does not say which version it runs.' });
    expect(s.lines[1].long).toMatch(/does not name its version/);
    const ids = ['containers', 'engine', 'engine-advisory', 'intel', 'amd', 'compose', 'workload', 'weights', 'nvswitch', 'binding', 'code', 'gpu', 'ohttp-key', 'eventlog', 'something-new'];
    for (const id of ids) for (const status of ['warn', 'skip'] as const) for (const detail of ['', 'TCB out of date']) {
      const t = shortNote({ id, status, detail });
      expect(t.split(/\s+/).length, `${id} ${status}: ${t}`).toBeLessThanOrEqual(12);
      expect(t).toMatch(/^[A-Z].*\.$/);
    }
    const many = checkSummary({ state: 'degraded', checks: [...NEAR.filter((c) => c.id !== 'compose'), { id: 'compose', status: 'warn' }, { id: 'code', status: 'skip' }, { id: 'workload', status: 'skip' }], verifiedAt: at }, now);
    expect(many.lines[1].text).toBe('Three parts of this were not fully checked.');
    // a failed line keeps its full words on the first level
    const f = checkSummary({ state: 'failed', checks: [...NEAR.filter((c) => c.id !== 'binding'), { id: 'binding', status: 'fail' }], verifiedAt: at }, now);
    expect(f.lines[2].long).toBeUndefined();
  });
});
