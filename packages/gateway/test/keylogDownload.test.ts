// Item 109: the deploy and rebuild scripts find a download entry on any page of the key log.
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS script
import { findDownload } from '../../../scripts/keylog-download.mjs';

const pages = (all: any[], per: number) => async (url: string) => {
  const start = Number(new URL(url).searchParams.get('start') ?? 0);
  return { ok: true, status: 200, json: async () => ({ start, entries: all.slice(start, start + per) }) } as any;
};
describe('finding a download in the key log (item 109)', () => {
  const h = 'ab'.repeat(32);
  const all = [...Array(2500)].map((_, i) => ({ kind: 'ohttp-key', value: String(i) }));
  it('reads past the first page', async () => {
    const log = [...all, { value: h, kind: 'download', note: 'r0.mjs (command line, commit 4c85d49cc115)' }];
    expect((await findDownload(h, 'http://x', pages(log, 1000)))?.note).toMatch(/commit 4c85d49cc115/);
  });
  it('not found, a non-download entry with the same value, and errors', async () => {
    expect(await findDownload(h, 'http://x', pages(all, 1000))).toBeUndefined();
    expect(await findDownload(h, 'http://x', pages([{ kind: 'ohttp-key', value: h }], 1000))).toBeUndefined();
    await expect(findDownload(h, 'http://x', async () => ({ ok: false, status: 503 }) as any)).rejects.toThrow(/503/);
    await expect(findDownload(h, 'http://x', async () => ({ ok: true, json: async () => ({}) }) as any)).rejects.toThrow(/no entries/);
  });
});
