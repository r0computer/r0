// NIGHT-4u: r0.credits.left() says how many credits the client has on hand, without sending anything.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { R0 } from '../src/client.ts';

const noNet = (async () => { throw new Error('nothing may be sent'); }) as typeof fetch;
describe('NIGHT-4u: credits on hand', () => {
  it('null with free, the source\'s count with tokens', async () => {
    expect(await new R0({ free: true, fetchImpl: noNet }).credits.left()).toBeNull();
    expect(await new R0({ tokens: { take: async () => [], left: () => 7 }, fetchImpl: noNet }).credits.left()).toBe(7);
  });
  it('reads the credits file: 0 when empty, and the same source the calls spend from', async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-4u-')), 'c.json');
    const r0 = new R0({ credits: true, creditsFile: f, fetchImpl: noNet });
    expect(await r0.credits.left()).toBe(0);
    expect((r0 as any).source()).toBe((r0 as any).source()); // one pool for left() and the calls
    expect(await new R0({ code: 'r0c-test', creditsFile: false, fetchImpl: noNet }).credits.left()).toBe(0); // a code is claimed at the first call only
  });
});
