// The service worker answers navigations to the app's own page only: a page at another path of the origin (an owner
// preview under /_x/) goes to the network, also while the app is pinned.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function worker() {
  const on: Record<string, (e: any) => void> = {};
  const self = { addEventListener: (t: string, f: any) => { on[t] = f; }, location: { origin: 'https://app.r0.computer' }, clients: {}, skipWaiting() {} };
  const src = fs.readFileSync(path.resolve(__dirname, '../public/sw.js'), 'utf8');
  new Function('self', 'location', 'caches', 'fetch', src)(self, self.location, { open: async () => ({ match: async () => undefined }), keys: async () => [] }, async () => new Response(''));
  return (url: string, mode = 'navigate') => {
    let answered = false;
    on.fetch({ request: { url, method: 'GET', mode }, respondWith: () => { answered = true; } });
    return answered;
  };
}

describe('service worker paths', () => {
  const f = worker();
  it('answers the app page', () => { expect(f('https://app.r0.computer/')).toBe(true); expect(f('https://app.r0.computer/?share=1')).toBe(true); });
  it('leaves pages at other paths to the network', () => { expect(f('https://app.r0.computer/_look/')).toBe(false); expect(f('https://app.r0.computer/track/')).toBe(false); });
  it('still serves files and never the API', () => { expect(f('https://app.r0.computer/assets/index-abcdefgh.js', 'no-cors')).toBe(true); expect(f('https://app.r0.computer/api/config', 'cors')).toBe(false); });
});
