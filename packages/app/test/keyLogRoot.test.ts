// REVIEW-E: the build's file list goes straight to r0's server, so it is read once per page, not with every check.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { appRoot, forgetAppRoot } from '../src/lib/keyLog.ts';

afterEach(() => { forgetAppRoot(); vi.unstubAllGlobals(); });
const answer = (x: unknown) => Promise.resolve({ json: () => Promise.resolve(x) } as Response);

describe('the file list of this build', () => {
  it('is read once while the page is open', async () => {
    const f = vi.fn(() => answer({ root: 'ab'.repeat(32) })); vi.stubGlobal('fetch', f);
    for (let i = 0; i < 4; i++) expect(await appRoot(i % 2 === 0)).toBe('ab'.repeat(32));
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('after a failed read asks again only when that gives nothing away', async () => {
    const f = vi.fn(() => Promise.reject(new Error('offline'))); vi.stubGlobal('fetch', f);
    expect(await appRoot(true)).toBeUndefined();
    expect(await appRoot(false)).toBeUndefined(); // the enclave relay is in use and a touch renewed the check
    expect(f).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn(() => answer({ root: 'cd'.repeat(32) })));
    expect(await appRoot(true)).toBe('cd'.repeat(32));
  });
});
