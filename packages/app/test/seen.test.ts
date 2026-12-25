import { describe, it, expect } from 'vitest';
import { noteSend, compareSeen } from '../src/lib/seen.ts';
import { deployLogOf } from '../../attest/src/deployLog.ts';
import type { VerificationResult } from '../../attest/src/types.ts';

const ver = (id: Record<string, unknown>, state: VerificationResult['state'] = 'verified'): VerificationResult =>
  ({ state, provider: 'near-ai', model: 'm', nonce: 'n', verifiedAt: '2026-12-19T10:00:00Z', checks: [], summary: 'ok', identity: { provider: 'near-ai', model: 'm', teeType: 'tdx', rtmr: [], measurement: 'aa', ...id } as any });
const tdx = (svn: number) => ({ tdxModule: { id: 'TDX_01', svn, teeTcbSvn: '', mrSeam: 'ab'.repeat(24) } });

describe('changed since your last chat', () => {
  it('says nothing for a model never used here, then reports what changed since the last message', () => {
    expect(compareSeen(undefined, ver({}))).toBeUndefined();
    const r1 = noteSend(undefined, { measurement: 'aa', tdx: 'TDX_01 SVN 11, MRSEAM ' + 'ab'.repeat(8) }, '2026-12-18T10:00:00Z')!;
    expect(compareSeen(r1, ver(tdx(11)), Date.parse('2026-12-19T10:00:00Z'))).toMatchObject({ lastAt: '2026-12-18T10:00:00Z', changes: [], compared: ['measurement', 'tdx'] });
    const now = compareSeen(r1, ver(tdx(13)), Date.parse('2026-12-19T10:00:00Z'))!;
    expect(now.changes).toEqual([{ what: 'tdx', from: 'TDX_01 SVN 11, MRSEAM ' + 'ab'.repeat(8), to: expect.stringMatching(/^TDX_01 SVN 13/) }]);
  });
  it('keeps the last change for a week after sending, and does not count facts that were not measured', () => {
    const r1 = noteSend(undefined, { measurement: 'aa', gpu: 'driver 1' }, '2026-12-18T10:00:00Z')!;
    // no GPU check this time: not a change, and the GPU fact is carried over
    const r2 = noteSend(r1, { measurement: 'aa' }, '2026-12-18T11:00:00Z')!;
    expect(r2.lastChange).toBeUndefined();
    expect(r2.facts.gpu).toBe('driver 1');
    const r3 = noteSend(r2, { measurement: 'bb' }, '2026-12-19T10:00:00Z')!;
    expect(r3.lastChange).toEqual({ at: '2026-12-19T10:00:00Z', since: '2026-12-18T11:00:00Z', changes: [{ what: 'measurement', from: 'aa', to: 'bb' }] });
    const r4 = noteSend(r3, { measurement: 'bb' }, '2026-12-20T10:00:00Z')!;
    expect(r4.lastChange).toEqual(r3.lastChange);
    expect(compareSeen(r4, ver({ measurement: 'bb' }), Date.parse('2026-12-20T11:00:00Z'))!.lastChange).toEqual(r3.lastChange);
    expect(compareSeen(r4, ver({ measurement: 'bb' }), Date.parse('2026-12-30T11:00:00Z'))!.lastChange).toBeUndefined();
    expect(noteSend(r4, { measurement: 'bb' }, '2026-12-30T10:00:00Z')!.lastChange).toBeUndefined();
    // a failed check measures nothing: the record is unchanged
    expect(noteSend(r4, {}, '2026-12-21T10:00:00Z')).toBe(r4);
  });
});

describe('changed since your last chat: a model on several enclaves (SA-flap)', () => {
  it('does not report a change for software this device met for the model in the last week; does for new software', () => {
    let r = noteSend(undefined, { measurement: 'aa', gpu: 'driver 1' }, '2026-12-18T10:00:00Z')!;
    r = noteSend(r, { measurement: 'bb', gpu: 'driver 2' }, '2026-12-18T11:00:00Z')!; // a second enclave: new, reported
    expect(r.lastChange?.changes.map((c) => c.what)).toEqual(['measurement', 'gpu']);
    const first = r.lastChange;
    for (const [m, g, t] of [['aa', 'driver 1', '12'], ['bb', 'driver 2', '13'], ['aa', 'driver 1', '14']]) r = noteSend(r, { measurement: m, gpu: g }, `2026-12-18T${t}:00:00Z`)!;
    expect(r.lastChange).toEqual(first); // switching between the two is not a new change
    // the sheet: differs from the last chat (aa) but was met before, so not a change, and not called "same"
    const s = compareSeen(r, ver({ measurement: 'bb' }), Date.parse('2026-12-18T15:00:00Z'))!;
    expect(s).toMatchObject({ changes: [], earlier: ['measurement'], compared: [] });
    // software never met here is still a change
    expect(compareSeen(r, ver({ measurement: 'cc' }), Date.parse('2026-12-18T15:00:00Z'))!.changes).toEqual([{ what: 'measurement', from: 'aa', to: 'cc' }]);
    // a value last met more than a week ago is a change again
    r = noteSend(r, { measurement: 'cc' }, '2026-12-19T10:00:00Z')!;
    for (let d = 20; d <= 27; d++) r = noteSend(r, { measurement: 'cc' }, `2026-12-${d}T10:00:00Z`)!;
    expect(noteSend(r, { measurement: 'bb' }, '2026-12-28T10:00:00Z')!.lastChange?.changes).toEqual([{ what: 'measurement', from: 'cc', to: 'bb' }]);
  });
});

describe('changed since your last chat: nothing compared', () => {
  it('does not claim "same" when no fact was measured both times', () => {
    const r = noteSend(undefined, { gpu: 'driver 1' }, '2026-12-18T10:00:00Z')!;
    expect(compareSeen(r, ver({ measurement: '' }), Date.parse('2026-12-19T10:00:00Z'))).toMatchObject({ changes: [], compared: [] });
  });
});

describe('deploy log since your last chat (items 144, 146)', () => {
  const raws = (n: number) => Array.from({ length: n }, (_, i) => ({ timestamp: `2026-12-18T1${i % 10}:00:00Z`, action: 'compose_up', commit: `c${i}`, file: 'f.yaml', file_sha256: 'h', services: [`s${i}`] }));
  const L = (instance: string, n: number) => deployLogOf(instance, raws(n));
  it('remembers each instance and compares the same instance only', () => {
    const r1 = noteSend(undefined, { measurement: 'aa' }, '2026-12-18T10:00:00Z', L('i1', 2))!;
    expect(r1.logs?.i1.count).toBe(2);
    expect(compareSeen(r1, ver({ deployLog: L('i1', 4) }))!.log).toMatchObject({ kind: 'grew', addedCount: 2, count: 4 });
    expect(compareSeen(r1, ver({ deployLog: L('i2', 4) }))!.log).toEqual({ kind: 'other-instance', since: '2026-12-18T10:00:00Z', count: 4 });
    const r2 = noteSend(r1, { measurement: 'aa' }, '2026-12-18T11:00:00Z', L('i2', 1))!;
    expect(Object.keys(r2.logs!)).toEqual(['i2', 'i1']);
    expect(noteSend(r2, { measurement: 'aa' }, '2026-12-18T12:00:00Z')!.logs).toEqual(r2.logs);
    let r = r2;
    for (let i = 0; i < 12; i++) r = noteSend(r, { measurement: 'aa' }, `2026-12-19T${10 + i}:00:00Z`, L(`x${i}`, 1))!;
    expect(Object.keys(r.logs!)).toEqual(['x11', 'x10', 'x9', 'x8', 'x7', 'x6', 'x5', 'x4']);
  });
  it('review 146: a change met when sending is kept for a week, so the sheet still shows it', () => {
    const r1 = noteSend(undefined, { measurement: 'aa' }, '2026-12-18T10:00:00Z', L('i1', 2))!;
    const r2 = noteSend(r1, { measurement: 'aa' }, '2026-12-18T11:00:00Z', L('i1', 5))!; // sent without opening the sheet
    const s = compareSeen(r2, ver({ deployLog: L('i1', 5) }), Date.parse('2026-12-18T12:00:00Z'))!;
    expect(s.log?.kind).toBe('same');
    expect(s.lastLogChange).toMatchObject({ at: '2026-12-18T11:00:00Z', diff: { kind: 'grew', addedCount: 3 } });
    const r3 = noteSend(r2, { measurement: 'aa' }, '2026-12-18T13:00:00Z', L('i1', 1))!; // log does not continue
    expect(r3.lastLogChange?.diff.kind).toBe('restarted');
    expect(compareSeen(r3, ver({ deployLog: L('i1', 1) }), Date.parse('2026-12-26T13:00:00Z'))!.lastLogChange).toBeUndefined();
  });
});
