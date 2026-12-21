import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { readStatus } from '../src/status.ts';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const reply = (x: unknown, status = 200) => (async () => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status })) as typeof fetch;

describe('api.r0.computer home page (X3-home)', () => {
  it('says up only when the model list was really read', async () => {
    expect(await readStatus(reply({ data: [{}, {}] }))).toEqual({ up: true, text: 'API is up, 2 models' });
    expect((await readStatus(reply({ data: [{}] }))).text).toBe('API is up, 1 model');
    expect(await readStatus(reply({ data: [] }))).toEqual({ up: true, text: 'API is up, but no model passes the hardware check right now' });
    const down = { up: false, text: 'API is not answering' };
    for (const f of [reply({ data: [{}] }, 502), reply('<html>'), reply({}), reply('null'), (async () => { throw new TypeError('offline'); }) as typeof fetch]) expect(await readStatus(f)).toEqual(down);
    const never = ((_: string, o: RequestInit) => new Promise((_ok, no) => o.signal!.addEventListener('abort', () => no(o.signal!.reason)))) as typeof fetch;
    expect(await readStatus(never, 20)).toEqual(down);
  });
  it('talks only to its own origin and loads nothing from elsewhere', () => {
    expect(html).toContain("default-src 'none'"); expect(html).toContain("connect-src 'self';");
    for (const m of html.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)="([^"]+)"/g)) expect(m[1]).toMatch(/^\/(src|assets)\//);
  });
});
