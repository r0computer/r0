import { describe, it, expect } from 'vitest';
import { offlineNow } from '../src/lib/online.ts';
import { stateLabel } from '../src/ui/Badge.tsx';

describe('offline (U-offline)', () => {
  const calls: any[] = [];
  const get = (ok: boolean) => (async (u: any, o: any) => { calls.push([u, o.method]); if (!ok) throw new TypeError('Failed to fetch'); return new Response(null, { status: 503 }); }) as typeof fetch;
  it('believes "online" without a request, and confirms "offline" with one', async () => {
    expect(await offlineNow(get(false), true)).toBe(false); expect(calls).toEqual([]);
    expect(await offlineNow(get(false), false)).toBe(true); expect(calls).toEqual([['/api/config', 'HEAD']]);
  });
  it('a wrong "offline" flag does not lock anyone out: any answer means online', async () => { expect(await offlineNow(get(true), false)).toBe(false); });
  it('a check that could not run is not called a failed one', () => {
    expect(stateLabel({ state: 'failed', unreached: true }).text).toBe('Not checked: r0 could not be reached');
    expect(stateLabel({ state: 'failed' }).text).toBe('Not verified: blocked');
  });
});
