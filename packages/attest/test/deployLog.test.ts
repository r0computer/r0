import { describe, it, expect } from 'vitest';
import { deployLogOf, summarize, markOf, diffLog, actionLine, MAX_CHAIN, TAIL } from '../src/deployLog.ts';

const raw = (i: number) => ({ timestamp: `2026-12-18T1${i}:05:47.1+00:00`, action: 'compose_up', tag: 'x', commit: `${i}`.repeat(40), file: 'prod/p.yaml', file_sha256: 'f', services: [`svc-${i}`] });

describe('deploy log changes since your last chat (items 144, 146)', () => {
  const raws = (n: number) => Array.from({ length: n }, (_, i) => raw(i));
  const log = (n: number, instance = 'app:inst') => deployLogOf(instance, raws(n));
  it('summarises entries for display, tolerating odd ones', () => {
    expect(summarize(raw(1))).toEqual({ at: '2026-12-18T11:05:47.1+00:00', action: 'compose_up', commit: '1'.repeat(40), file: 'prod/p.yaml', fileSha256: 'f', services: ['svc-1'] });
    expect(summarize(null)).toEqual({ at: '', action: '', commit: '', file: '', fileSha256: '', services: [] });
    expect(summarize({ services: [1, 'a'] }).services).toEqual(['a']);
  });
  it('says nothing new, lists appended actions, or says the log does not continue', () => {
    const m = markOf(log(3), '2026-12-19T10:00:00Z')!;
    expect(m.count).toBe(3);
    expect(diffLog(undefined, log(3))).toBeUndefined();
    expect(diffLog(m, log(3))).toEqual({ kind: 'same', since: m.at, count: 3 });
    const g = diffLog(m, log(5))!;
    expect(g.kind === 'grew' && [g.addedCount, g.added.map((a) => a.services[0])]).toEqual([2, ['svc-3', 'svc-4']]);
    expect(diffLog(m, log(2))).toEqual({ kind: 'restarted', since: m.at, before: 3, count: 2 });
  });
  it('review 146: any change to an old entry is caught, also fields not shown or past a clip point', () => {
    const m = markOf(log(3), 'x')!;
    for (const change of [(e: any) => { e.file_sha256 = 'g'; }, (e: any) => { e.tag = 'y'; }, (e: any) => { e.commit = e.commit + 'z'.repeat(100); }, (e: any) => { e.extra = 1; }]) {
      const r = raws(4); change(r[1]);
      expect(diffLog(m, deployLogOf('app:inst', r))?.kind).toBe('restarted');
    }
    // key order does not matter (canonical JSON, like the attested actions_hash)
    const r = raws(3).map((e) => Object.fromEntries(Object.entries(e).reverse()));
    expect(diffLog(m, deployLogOf('app:inst', r))?.kind).toBe('same');
  });
  it('review 146: a long log keeps counting; one too long to compare is never called the same', () => {
    const big = deployLogOf('i', raws(6000));
    expect(big.count).toBe(6000);
    expect(big.tail.length).toBe(TAIL);
    const m = markOf(big, 'x')!;
    const more = deployLogOf('i', raws(6003));
    const g = diffLog(m, more)!;
    expect(g.kind === 'grew' && g.addedCount).toBe(3);
    const huge = { instance: 'i', count: MAX_CHAIN + 1, chain: [], tail: [] };
    expect(markOf(huge, 'x')).toBeUndefined();
    expect(diffLog(m, huge)).toEqual({ kind: 'too-long', count: MAX_CHAIN + 1 });
  });
  it('says when only another instance of the model was seen', () => {
    expect(diffLog(undefined, log(2), '2026-12-18T00:00:00Z')).toEqual({ kind: 'other-instance', since: '2026-12-18T00:00:00Z', count: 2 });
  });
  it('prints one short line per action, with the compose file hash', () => {
    expect(actionLine(summarize(raw(0)))).toBe('2026-12-18 10:05 UTC compose_up prod/p.yaml (file f) at 0000000000 (svc-0)');
    expect(actionLine({ at: 'x', action: '', commit: '', file: '', fileSha256: '', services: ['a', 'b', 'c', 'd', 'e'] })).toBe('action ? (a, b, c, d +1)');
  });
});

import { makeMockReport, verifyMockReport } from '../src/mock.ts';
import { generateServerKey } from '../src/ohttp.ts';
describe('simulated deploy log (demo)', () => {
  it('is used only when signed by the bound key for this nonce', async () => {
    const k = await generateServerKey(1), n = 'ab'.repeat(32);
    const root = new Uint8Array(32).fill(1), encl = new Uint8Array(32).fill(2);
    const r = makeMockReport(root, encl, 'm', n, k.config, [raw(1)]);
    expect(verifyMockReport(r, n, 'm').identity?.deployLog?.count).toBe(1);
    const bad = verifyMockReport({ ...r, deploy_actions: [raw(1), raw(2)] }, n, 'm');
    expect(bad.state).toBe('failed');
    expect(bad.checks.find((c) => c.id === 'code')?.status).toBe('fail');
  });
});
