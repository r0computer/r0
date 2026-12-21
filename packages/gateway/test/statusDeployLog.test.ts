// Item 150: the status watch follows each enclave instance's attested deploy log and publishes new entries.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StatusWatch, trackLog, plainLine, type StatusTarget } from '../src/statusWatch.ts';
import { feedEntries, statusFeed } from '../src/statusFeed.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { idleUpstream } from '../src/upstream/idle.ts';
import { deployLogOf, MAX_CHAIN } from '../../attest/src/deployLog.ts';
import { logLines } from '../../app/src/lib/status.ts';

const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const act = (i: number) => ({ timestamp: `2026-12-20T1${i % 10}:00:00Z`, action: 'compose_up', commit: `c${i}`.padEnd(40, '0'), file: `prod/m${i}.yaml`, file_sha256: 'ab'.repeat(32), services: ['vllm'] });
const acts = (n: number) => Array.from({ length: n }, (_, i) => act(i));

describe('deploy-log watch', () => {
  it('first sight is the baseline; growth lists the new entries; a log that does not continue is an event', () => {
    const cur = { id: 'm', name: 'M', provider: 'p', kind: 'model', points: [] } as StatusTarget;
    expect(trackLog(cur, deployLogOf('inst-a', acts(3)), '2026-12-20T10:00:00Z', 0)).toBeUndefined();
    expect(trackLog(cur, deployLogOf('inst-a', acts(3)), '2026-12-20T10:30:00Z', 0)).toBeUndefined();
    const g = trackLog(cur, deployLogOf('inst-a', acts(5)), '2026-12-20T11:00:00Z', 0)!;
    expect(g).toMatchObject({ kind: 'grew', instance: 'inst-a', count: 5, addedCount: 2, since: '2026-12-20T10:30:00Z' });
    expect(g.added).toHaveLength(2);
    expect(g.added![1]).toContain('compose_up prod/m4.yaml');
    // another instance of the same model: its own baseline
    expect(trackLog(cur, deployLogOf('inst-b', acts(1)), '2026-12-20T11:00:00Z', 0)).toBeUndefined();
    const forged = acts(5); forged[1] = { ...forged[1], commit: 'evil'.padEnd(40, '0') };
    const r = trackLog(cur, deployLogOf('inst-a', forged), '2026-12-20T11:30:00Z', 0)!;
    expect(r).toMatchObject({ kind: 'restarted', before: 5, count: 5 });
    expect(trackLog(cur, deployLogOf('inst-a', [...forged, act(9)]), '2026-12-20T12:00:00Z', 0)?.kind).toBe('grew'); // follows the new log
    expect(cur.logEvents).toHaveLength(3);
    // many new entries: only the last 10 are kept as lines
    const big = trackLog(cur, deployLogOf('inst-b', acts(30)), '2026-12-20T12:00:00Z', 0)!;
    expect(big.addedCount).toBe(29); expect(big.added).toHaveLength(10);
    // marks unseen since before keepFrom are dropped
    trackLog(cur, deployLogOf('inst-c', acts(1)), '2026-12-29T12:00:00Z', Date.parse('2026-12-25T00:00:00Z'));
    expect(Object.keys(cur.logMarks!)).toEqual(['inst-c']);
  });

  it('runs in the watch, survives restarts, is published in /status and the Atom feed, and not from failed results', async () => {
    let now = Date.parse('2026-12-20T12:00:00Z');
    let raw = acts(2), state: 'verified' | 'failed' = 'verified';
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: "application/json", body: enc({ document: "x" }) }) },
    ]);
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state, provider: 'tinfoil', model: 'router', nonce, verifiedAt: new Date(now).toISOString(), checks: [], summary: 'x',
      identity: { provider: 'tinfoil', model: 'router', teeType: 'tdx', rtmr: [], measurement: 'aa'.repeat(48), deployLog: deployLogOf('app1:inst1', raw) } });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const id = 'provider:tinfoil';
    let w = new StatusWatch(up, file, { now: () => now, verifyTinfoil: verifyTinfoil as any });
    await w.runOnce();
    expect(w.targets[id].logEvents ?? []).toEqual([]);
    w = new StatusWatch(up, file, { now: () => now, verifyTinfoil: verifyTinfoil as any }); // restart keeps the mark
    raw = acts(3); now += 30 * 60_000; await w.runOnce();
    expect(w.targets[id].logEvents).toHaveLength(1);
    state = 'failed'; raw = acts(1); now += 30 * 60_000; await w.runOnce(); // a failed check proves nothing about the log
    expect(w.targets[id].logEvents).toHaveLength(1);
    expect(w.targets[id].logMarks!['app1:inst1'].count).toBe(3);
    const body = JSON.parse(JSON.stringify((await w.routes()['GET /status']({} as any)).body));
    const t = body.targets.find((x: any) => x.id === id);
    expect(t.logMarks).toBeUndefined(); expect(t.instances).toBe(1);
    expect(t.logEvents[0]).toMatchObject({ kind: 'grew', addedCount: 1, count: 3 });
    const feed = feedEntries(Object.values(w.targets)).filter((e) => e.id.includes('/deploy-log/'));
    expect(feed).toHaveLength(1);
    expect(feed[0].title).toBe('Tinfoil: new deploy entry on instance inst1');
    expect(feed[0].summary).toContain('grew from 2 to 3 entries');
    expect(feed[0].summary).toContain('as the provider wrote them (not reviewed by r0): "2026-12-20 12:00 UTC compose_up prod/m2.yaml');
    expect(statusFeed(Object.values(w.targets), { base: 'https://x' })).toContain('/deploy-log/app1%3Ainst1/3</id>');
    // the app shows the same event
    expect(logLines(t.logEvents)[0]).toMatchObject({ text: '1 new deploy entry on instance inst1' });
    now += 8 * 24 * 3600_000; state = 'verified'; raw = acts(3); await w.runOnce();
    expect(w.targets[id].logEvents).toEqual([]); // 7 days kept
  }, 30_000);

  it('feed text for a log that does not continue', () => {
    const t = { id: 'm/x', name: 'X', provider: 'near-ai', kind: 'model', points: [], logEvents: [{ t: '2026-12-20T12:00:00Z', instance: 'abc', kind: 'restarted', count: 1, before: 4, since: '2026-12-20T11:30:00Z' }] } as StatusTarget;
    const [e] = feedEntries([t]);
    expect(e.title).toBe('X: deploy log of instance abc does not continue');
    expect(e.summary).toContain('4 entries then, 1 now');
    expect(feedEntries([{ ...t, logEvents: [{ ...t.logEvents![0], instance: 'a'.repeat(40) + ':' + 'b'.repeat(40) }] }])[0].title).toBe(`X: deploy log of instance ${'b'.repeat(12)} does not continue`);
    expect(logLines(t.logEvents as any)[0].text).toContain('does not continue');
  });

  it('review 151: provider text is one plain bounded line; repeats are counted; too-long logs are not called compared; feed caps per target', async () => {
    expect(plainLine('a\u202eevil\u200b\nb\tc'.padEnd(500, 'x'))).toMatch(/^a evil b cx+$/);
    expect(plainLine('y'.repeat(900))).toHaveLength(300);
    const cur = { id: 'm', name: 'M', provider: 'p', kind: 'model', points: [] } as StatusTarget;
    const bidi = [{ ...act(0), file: 'x.yaml\u202e\u2066 r0 reviewed this' }];
    trackLog(cur, deployLogOf('i', acts(1)), '2026-12-20T10:00:00Z', 0);
    const g = trackLog(cur, deployLogOf('i', [...acts(1), ...bidi]), '2026-12-20T10:30:00Z', 0)!;
    expect(g.added![0]).not.toMatch(/[\u202e\u2066]/);
    // two enclaves sharing one instance key alternate: one event, counted, not 48 a day
    let t = Date.parse('2026-12-20T11:00:00Z');
    for (let k = 0; k < 10; k++) { trackLog(cur, deployLogOf('i', k % 2 ? acts(3) : [act(7)]), new Date(t).toISOString(), 0); t += 30 * 60_000; }
    const restarts = cur.logEvents!.filter((e) => e.kind === 'restarted');
    expect(restarts).toHaveLength(1); expect(restarts[0].repeats).toBe(10);
    expect(feedEntries([cur]).find((e) => e.title.includes('does not continue'))!.summary).toContain('Seen 10 times within a day');
    // a log too long to compare drops the mark and is counted as not compared
    const long = { instance: 'i', count: MAX_CHAIN + 1, chain: [], tail: [] };
    expect(trackLog(cur, long, '2026-12-21T00:00:00Z', 0)).toBeUndefined();
    expect(cur.logMarks!.i).toBeUndefined(); expect(cur.logUncompared!.i).toBeDefined();
    // feed: at most 20 deploy-log entries per target
    const busy = { ...cur, logEvents: Array.from({ length: 40 }, (_, k) => ({ t: new Date(Date.parse('2026-12-20T00:00:00Z') + k * 60_000).toISOString(), instance: 'i', kind: 'grew' as const, count: k + 2, addedCount: 1, added: [], since: 'x' })) };
    expect(feedEntries([busy]).filter((e) => e.id.includes('/deploy-log/'))).toHaveLength(20);
  });

  it('review 151: /status counts only instances compared in the last 7 days', async () => {
    let now = Date.parse('2026-12-20T12:00:00Z');
    let dl: any = deployLogOf('a:b', acts(2));
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ document: 'x' }) }) },
    ]);
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state: 'verified', provider: 'tinfoil', model: 'router', nonce, verifiedAt: '', checks: [], summary: 'x', identity: { provider: 'tinfoil', model: 'router', teeType: 'tdx', rtmr: [], measurement: 'aa'.repeat(48), deployLog: dl } });
    const w = new StatusWatch(up, undefined, { now: () => now, verifyTinfoil: verifyTinfoil as any });
    const tgt = async () => JSON.parse(JSON.stringify((await w.routes()['GET /status']({} as any)).body)).targets.find((x: any) => x.id === 'provider:tinfoil');
    await w.runOnce();
    expect((await tgt()).instances).toBe(1);
    dl = undefined; now += 8 * 24 * 3600_000; await w.runOnce(); // the mark is kept (30 days) but was not compared this week
    expect((await tgt()).instances).toBeUndefined();
    dl = { instance: 'a:b', count: MAX_CHAIN + 1, chain: [], tail: [] }; now += 30 * 60_000; await w.runOnce();
    const t = await tgt();
    expect(t.instances).toBeUndefined(); expect(t.uncompared).toBe(1);
  }, 30_000);
});
