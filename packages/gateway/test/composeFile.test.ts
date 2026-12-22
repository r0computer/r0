// U-identity-a: deployed compose files are fetched through r0 (GitHub sees r0's server, not the user):
// only the allowlisted deploy repository, only commit + plain path shapes, cached, failures are 404/502.
import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey, bodyBytes } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { b64urlDecode } from '../../attest/src/bytes.ts';

const C = 'e943baae' + '0'.repeat(32);
describe('POST /attest/compose-file', async () => {
  setLogSink(() => {});
  const asked: string[] = [];
  let down = false;
  const fake = (async (url: string, init?: RequestInit) => {
    asked.push(url);
    expect(init?.redirect).toBe('error');
    if (down) throw new Error('offline');
    return url.endsWith('/prod/p.yaml') ? new Response('services:\n  engine: {}\n') : new Response('no', { status: 404 });
  }) as unknown as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_000_000, fetchImpl: fake });
  const post = async (b: unknown) => {
    const res = await app.inner({ method: 'POST', path: '/attest/compose-file', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(typeof b === 'string' ? b : JSON.stringify(b)), via: 'ohttp' });
    return { status: res.status, data: JSON.parse(new TextDecoder().decode(bodyBytes(res))) };
  };
  it('fetches the exact commit from raw.githubusercontent.com and caches it', async () => {
    const r = await post({ repo: 'nearai/cvm-compose-files', commit: C, file: 'prod/p.yaml' });
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(b64urlDecode(r.data.data))).toContain('engine');
    expect(asked).toEqual([`https://raw.githubusercontent.com/nearai/cvm-compose-files/${C}/prod/p.yaml`]);
    expect((await post({ repo: 'nearai/cvm-compose-files', commit: C, file: 'prod/p.yaml' })).status).toBe(200);
    expect(asked.length).toBe(1);
  });
  it('refuses other repositories, branch names, odd paths and bad JSON', async () => {
    expect((await post({ repo: 'evil/repo', commit: C, file: 'p.yaml' })).status).toBe(403);
    for (const [commit, file] of [['main', 'p.yaml'], [C, '../x'], [C, '/etc/passwd'], [C, 'a?b=1'], [C, ''], [C.toUpperCase(), 'p.yaml']])
      expect((await post({ repo: 'nearai/cvm-compose-files', commit, file })).status, `${commit} ${file}`).toBe(400);
    expect((await post('{nope')).status).toBe(400);
    expect(asked.length).toBe(1);
  });
  it('passes on a missing file as 404 and GitHub down as 502', async () => {
    expect((await post({ repo: 'nearai/cvm-compose-files', commit: C, file: 'prod/q.yaml' })).status).toBe(404);
    down = true;
    expect((await post({ repo: 'nearai/cvm-compose-files', commit: C, file: 'prod/r.yaml' })).status).toBe(502);
  });
});
