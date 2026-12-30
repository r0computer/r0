// The send queue's lock directory: two holders never overlap, a dead holder's lock is taken over, nothing waits forever.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock } from '../src/sendQueue.ts';

const dir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lock-')), 'send.lock');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('withFileLock', () => {
  it('lets one holder in at a time and frees the lock after', async () => {
    const d = dir(); const log: string[] = [];
    const job = (n: string) => withFileLock(d, async () => { log.push(n + '+'); await wait(60); log.push(n + '-'); return n; }, { pollMs: 10 });
    expect(await Promise.all([job('a'), job('b'), job('c')])).toEqual(['a', 'b', 'c']);
    for (let i = 0; i < log.length; i += 2) expect(log[i].slice(0, -1)).toBe(log[i + 1].slice(0, -1));
    expect(fs.existsSync(d)).toBe(false);
  });
  it('frees the lock when the work fails', async () => {
    const d = dir();
    await expect(withFileLock(d, async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(fs.existsSync(d)).toBe(false);
  });
  it('takes over a lock left by a process that died', async () => {
    const d = dir(); fs.mkdirSync(d); const old = new Date(Date.now() - 10_000); fs.utimesSync(d, old, old);
    expect(await withFileLock(d, async () => 'ok', { staleMs: 5000, pollMs: 10 })).toBe('ok');
  });
  it('gives up after waiting, and says nothing was sent', async () => {
    const d = dir(); fs.mkdirSync(d);
    await expect(withFileLock(d, async () => 'no', { waitMs: 100, pollMs: 10 })).rejects.toThrow(/nothing was sent/);
  });
});
