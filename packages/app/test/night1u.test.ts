import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { sharedText, takeShare, sharedNow } from '../src/lib/shareTarget.ts';

describe('NIGHT-1u: Share → r0', () => {
  it('title, text and link each once', () => {
    expect(sharedText({ title: 'A page', text: 'Look at this https://x.org/a', url: 'https://x.org/a' })).toBe('A page\nLook at this https://x.org/a');
    expect(sharedText({ text: '  hi  ' })).toBe('hi');
    expect(sharedText({})).toBe('');
  });
  it('a load from a share asks the worker once and takes ?share=1 out of the address', async () => {
    const replace = vi.fn(); (globalThis as any).history = { state: null, replaceState: replace };
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const worker = { postMessage: (m: any, [port]: MessagePort[]) => { expect(m.type).toBe('r0-take-share'); port.postMessage({ text: 'hello', files: [file] }); } };
    takeShare({ search: '?share=1&x=2', pathname: '/', hash: '#/c' } as any, { ready: Promise.resolve({ active: worker }), controller: worker } as any);
    expect(replace).toHaveBeenCalledWith(null, '', '/?x=2#/c');
    const s: any = await sharedNow();
    expect(s.text).toBe('hello'); expect(s.files).toHaveLength(1); // the file itself crosses in the browser test (tests/browser/sharetarget.mjs)
    expect(await sharedNow()).toBeUndefined(); // once
  });
  it('no worker or an empty answer: "lost"; a normal load: nothing', async () => {
    (globalThis as any).history = { replaceState() {} };
    takeShare({ search: '?share=1', pathname: '/', hash: '' } as any, undefined); expect(await sharedNow()).toBe('lost');
    const w = { postMessage: (_: any, [p]: MessagePort[]) => p.postMessage(null) };
    takeShare({ search: '?share=1', pathname: '/', hash: '' } as any, { ready: Promise.resolve({ active: w }), controller: w } as any); expect(await sharedNow()).toBe('lost');
    takeShare({ search: '', pathname: '/', hash: '' } as any, undefined); expect(await sharedNow()).toBeUndefined();
  });
  it('the manifest offers r0 for shares, posted to the worker (never in an address)', () => {
    const m = JSON.parse(fs.readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
    expect(m.share_target).toMatchObject({ action: '/share-target', method: 'POST', enctype: 'multipart/form-data' });
    const sw = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    expect(sw).toMatch(/method === 'POST' && u\.origin === location\.origin && u\.pathname === '\/share-target'/);
  });
});
