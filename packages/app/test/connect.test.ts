// M1b: connections to r0's remote MCP server: the consent route, the redirect guard, and backups (with credits only).
import { describe, it, expect } from 'vitest';
import * as backup from '../src/lib/backup.ts';
import { valid } from '../src/lib/connectValid.ts';
import { pendingIdOf, safeRedirect } from '../src/lib/connect.ts';

const k = (n: number) => ({ id: 'r0g_' + 'a'.repeat(23) + n, secret: 's'.repeat(42) + n, client: 'Assistant ' + n, created: '2026-12-22T04:00:00Z' });
const FAST = { N: 2 ** 14, r: 8, p: 1 };

describe('M1b connections', () => {
  it('reads the pending id from the consent route only', () => {
    expect(pendingIdOf('#/connect/' + 'A'.repeat(32))).toBe('A'.repeat(32));
    expect(pendingIdOf('#/connect/short')).toBeUndefined();
    expect(pendingIdOf('#/connect/' + 'A'.repeat(32) + '/x')).toBeUndefined();
    expect(pendingIdOf('#/how')).toBeUndefined();
  });

  it('opens only http(s) addresses after approving', () => {
    expect(safeRedirect('https://assistant.example.com/cb?code=x')).toContain('code=x');
    expect(() => safeRedirect('javascript:alert(1)')).toThrow();
    expect(() => safeRedirect('data:text/html,hi')).toThrow();
  });

  it('checks stored entries', () => {
    expect(valid(k(1))).toBe(true);
    expect(valid({ ...k(1), id: 'other' })).toBe(false);
    expect(valid({ ...k(1), secret: 'x' })).toBe(false);
    expect(valid({ ...k(1), client: 'x'.repeat(81) })).toBe(false);
  });

  it('goes into a backup only with credits, and a restore adds only new ones', async () => {
    const all = { index: [], chats: [], folders: [], personas: [], connections: [k(1), k(2)] };
    expect(backup.pick(all, false).connections).toBeUndefined();
    const withC = backup.pick(all, true);
    expect(withC.connections).toEqual([k(1), k(2)]);
    const { skipped: _s, ...body } = withC;
    const opened = await backup.open(JSON.stringify(await backup.seal(body, 'correct horse battery', { kdf: FAST })), 'correct horse battery');
    expect(opened.connections).toEqual([k(1), k(2)]);
    const m = backup.merge({ index: [], folders: [], personas: [], connections: [k(1)] }, { ...opened, connections: [...opened.connections!, { ...k(3), id: 'bad' } as any] }, 'K');
    expect(m.newConnections).toEqual([k(2)]);
    expect(backup.describe(m.report)).toContain('1 connected assistant');
  });
});
