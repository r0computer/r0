// NIGHT-4t: the api option as developers write it, and a wrong one named instead of "Unexpected token '<'".
import { describe, it, expect } from 'vitest';
import { R0, R0Error } from '../src/client.ts';
import { config } from '../src/sdk.ts';

const fake = (seen: string[], answer: (u: string) => Response) => (async (u: any) => { seen.push(String(u)); return answer(String(u)); }) as typeof fetch;
const page = () => new Response('<!doctype html><html></html>', { headers: { 'content-type': 'text/html' } });

describe('NIGHT-4t: the api option', () => {
  it('drops a trailing slash and /v1', async () => {
    for (const api of ['http://127.0.0.1:9/api/', 'http://127.0.0.1:9/api/v1', ' http://127.0.0.1:9/api// ']) {
      const seen: string[] = [];
      const r0 = new R0({ free: true, api, fetchImpl: fake(seen, () => Response.json({ models: [] })) });
      await r0.models.list();
      expect(seen[0], api).toBe('http://127.0.0.1:9/api/config');
    }
  });
  it('an address without http(s):// is named at once', () => {
    for (const api of ['app.r0.computer/api', '127.0.0.1:8787', '', 42 as any]) {
      let e: any; try { new R0({ free: true, api }); } catch (x) { e = x; }
      expect(e, String(api)).toBeInstanceOf(R0Error);
      expect(e.message).toMatch(/^api must be a full address starting with https:\/\/ .* such as https:\/\/app\.r0\.computer\/api; got /);
    }
  });
  it('the site instead of its API, a 404 and non-JSON say which address answered', async () => {
    await expect(config({ api: 'https://app.r0.computer', fetchImpl: fake([], page) })).rejects.toThrow("https://app.r0.computer/config answered with a web page, not r0's configuration. Is api the address of r0's API? For r0 itself it is https://app.r0.computer/api");
    await expect(config({ api: 'http://x/api/v2', fetchImpl: fake([], () => new Response('nope', { status: 404 })) })).rejects.toThrow('http://x/api/v2/config was not found (404). Is api the address');
    await expect(config({ api: 'http://x', fetchImpl: fake([], () => new Response('hello')) })).rejects.toThrow(/answered with something that is not JSON/);
    await expect(config({ api: 'http://x', fetchImpl: fake([], () => new Response('', { status: 503 })) })).rejects.toThrow('r0 gateway unreachable (status 503 from http://x/config)');
  });
  it('the model list carries the reason', async () => {
    const r0 = new R0({ free: true, api: 'https://app.r0.computer', fetchImpl: fake([], page) });
    await expect(r0.models.list()).rejects.toThrow(/^r0 could not be reached: the model list did not load \(https:\/\/app\.r0\.computer\/config answered with a web page/);
  });
});
