import { describe, it, expect } from 'vitest';
import { feedEntries, statusFeed } from '../src/statusFeed.ts';
import { StatusWatch } from '../src/statusWatch.ts';
import type { StatusTarget } from '../src/statusWatch.ts';

const t: StatusTarget = {
  id: 'a/m<1>', name: 'Model & Co', provider: 'near-ai', kind: 'model',
  points: [
    { t: '2026-12-19T10:00:00Z', state: 'verified' },
    { t: '2026-12-19T10:30:00Z', state: 'verified' },
    { t: '2026-12-19T11:00:00Z', state: 'failed', why: 'quote <signature> & chain' },
    { t: '2026-12-19T11:30:00Z', state: 'verified', m: 'abcd' },
  ],
  changes: [{ t: '2026-12-19T11:30:00Z', what: 'compose', from: 'aaa', to: 'bbb' }],
};

describe('status feed (Atom)', () => {
  it('has one entry per result change and per software change, newest first', () => {
    const e = feedEntries([t]);
    expect(e.slice(0, 2).map((x) => x.title).sort()).toEqual(['Model & Co: container configuration (compose) changed', 'Model & Co: verified (was failed)']);
    expect(e[2].title).toBe('Model & Co: failed (was verified)');
    expect(e.find((x) => x.title.includes('failed (was'))!.summary).toMatch(/Reason: quote <signature> & chain\./);
    expect(new Set(e.map((x) => x.id)).size).toBe(3);
  });
  it('is escaped, well-formed Atom with stable ids', () => {
    const x = statusFeed([t], { base: 'https://app.r0.computer' });
    expect(x).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
    expect(x).toContain('Model &amp; Co: failed (was verified)');
    expect(x).toContain('quote &lt;signature&gt; &amp; chain');
    expect(x).toContain('<id>tag:r0.computer,2026:status/a%2Fm%3C1%3E/2026-12-19T11:00:00Z/state</id>');
    expect(x).not.toMatch(/<signature>/);
    expect(x.match(/<entry>/g)).toHaveLength(3);
    expect(x.match(/<\/entry>/g)).toHaveLength(3);
    expect(x).toContain('<updated>2026-12-19T11:30:00Z</updated>');
    expect(statusFeed([], { base: 'https://x', updated: '2026-12-19T00:00:00Z' })).toContain('<updated>2026-12-19T00:00:00Z</updated>');
  });
  it('links each entry to its card on the status page (APP-rest: the cards open from lines)', () => {
    const x = statusFeed([t], { base: 'https://app.r0.computer' });
    const id = t.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const links = [...x.matchAll(/<entry>[\s\S]*?<link rel="alternate" type="text\/html" href="([^"]+)"/g)].map((m) => m[1]);
    expect(links.length).toBe(feedEntries([t]).length);
    for (const l of links) expect(l).toBe(`https://app.r0.computer/#/status/st-${id}`);
    expect(x).toContain('<link rel="alternate" type="text/html" href="https://app.r0.computer/#/status"/>');
  });
  it('is served by the status watcher', async () => {
    const w = new StatusWatch({ models: () => [], mode: 'demo' } as any);
    w.targets = { [t.id]: t };
    const r = await w.routes()['GET /status/feed.xml']({} as any);
    expect(r.headers?.['content-type']).toMatch(/application\/atom\+xml/);
    expect(new TextDecoder().decode(r.body as Uint8Array)).toContain('<title>r0 attestation status</title>');
  });
  it('drops characters XML does not allow (non-characters, lone surrogates)', () => {
    const odd = { ...t, name: 'M\ud800x\uffffy\udc00z \ud83d\ude00' };
    const x = statusFeed([odd], { base: 'https://x' });
    expect(x).toContain('Mxyz \ud83d\ude00');
    expect(x).not.toMatch(/[\ufffe\uffff]/);
  });
});
