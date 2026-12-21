// Item 103 / review 105a: the in-browser download check, with the key log check mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

const data = new TextEncoder().encode('console.log("published")\n');
const sha = createHash('sha256').update(data).digest('hex');
let last: any, log: any;
vi.mock('../src/lib/api.ts', () => ({ loadConfig: async () => ({}) }));
vi.mock('../src/lib/keyLog.ts', () => ({ keyLogCheck: async () => log, lastKeyLog: () => last }));
const { checkDownload } = await import('../src/lib/downloadCheck.ts');

describe('checking a downloaded file in the browser', () => {
  beforeEach(() => {
    log = { id: 'keylog', label: 'key log', status: 'pass' };
    last = { entries: [{ kind: 'download', value: sha, at: '2026-12-20T04:00:00Z', note: 'r0.mjs (command line)' }] };
  });
  it('passes for a logged file, fails for another', async () => {
    const r = await checkDownload('r0.mjs', data);
    expect(r.sha256).toBe(sha);
    expect(r.checks.at(-1)?.status).toBe('pass');
    expect((await checkDownload('x.mjs', new TextEncoder().encode('changed'))).checks.at(-1)?.detail).toMatch(/do not run this file/);
  });
  it('fails when the key log check fails', async () => {
    log = { ...log, status: 'fail', detail: 'bad signature' };
    expect((await checkDownload('r0.mjs', data)).checks.at(-1)?.status).toBe('fail');
  });
  it('review 105a: fails when your devices or a witness contradict the log, even for a logged file', async () => {
    for (const k of ['devices', 'witness']) {
      last = { ...last, [k]: { id: k, label: k === 'devices' ? 'Your devices see the same log' : 'Witnesses', status: 'fail', detail: 'different heads' } };
      const r = await checkDownload('r0.mjs', data);
      expect(r.checks.at(-1)?.status).toBe('fail');
      expect(r.checks.at(-1)?.detail).toMatch(/contradicted/);
      expect(r.checks.some((c) => c.id === k && c.status === 'fail')).toBe(true);
      delete last[k];
    }
    last = { ...last, devices: { id: 'devices', label: 'd', status: 'warn' } }; // a warning alone does not block
    expect((await checkDownload('r0.mjs', data)).checks.at(-1)?.status).toBe('pass');
  });
});
