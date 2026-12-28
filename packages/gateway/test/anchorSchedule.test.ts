import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { AnchorSchedule } from '../src/anchorSchedule.ts';
import { KeyLog } from '../src/keyLog.ts';

afterEach(() => { vi.useRealTimers(); });
const HOUR = 3600_000;

describe('anchoring rounds', () => {
  it('restarts more often than once an hour do not put the round off', async () => {
    const begin = 1_766_300_000_000;
    const file = fs.mkdtempSync(os.tmpdir() + '/r0s-') + '/round.json';
    const rounds: number[] = [];
    // six starts, 40 minutes apart; each old process is gone when the next one starts
    for (let i = 0; i < 6; i++) {
      vi.useRealTimers(); vi.useFakeTimers({ now: begin + i * 40 * 60_000 });
      new AnchorSchedule(file, HOUR).start(async () => { rounds.push((Date.now() - begin) / 60_000); return true; });
      await vi.advanceTimersByTimeAsync(40 * 60_000);
    }
    expect(rounds.length).toBe(4); // 0, 60, 120, 180 minutes after the first
    expect(Math.round(rounds[3] - rounds[0])).toBe(180);
  });
  it('goes on after a failed round, and ignores a damaged file or a time in the future', async () => {
    vi.useFakeTimers({ now: 1_766_300_000_000 });
    const file = fs.mkdtempSync(os.tmpdir() + '/r0s-') + '/round.json';
    for (const bad of ['{', '{"last":"x"}', JSON.stringify({ last: Date.now() + 9 * HOUR })]) {
      fs.writeFileSync(file, bad);
      expect(new AnchorSchedule(file, HOUR).nextAt()).toBe(Date.now());
    }
    let n = 0;
    new AnchorSchedule(file, HOUR).start(async () => { n++; throw new Error('x'); });
    await vi.advanceTimersByTimeAsync(2 * HOUR + 60_000);
    expect(n).toBe(3);
  });
});

it('a key log head is anchored with 0 receipts, once', async () => {
  const dir = fs.mkdtempSync(os.tmpdir() + '/r0s-');
  const log = new KeyLog(dir + '/k.json', { address: '0x' + '11'.repeat(20), sign: async () => '0x' });
  (log as any).entries = [{ at: '2026-12-21T00:00:00Z', type: 'app', key: 'aa' }];
  const sent: [string, number][] = [];
  const chain: any = { writable: true, info: { network: 'base-sepolia' }, isAnchored: async () => false, anchorRoot: async (r: string, n: number) => { sent.push([r, n]); return '0xab'; } };
  await log.anchor(chain); await log.anchor(chain);
  expect(sent).toHaveLength(1);
  expect(sent[0][1]).toBe(0);
});
