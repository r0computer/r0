// P6b: the gateway passes Chutes evidence through unchanged, wrapped with the chute id and the published image list.
import { describe, it, expect } from 'vitest';
import { EvidenceDesk } from '../src/upstream/evidenceDesk.ts';
import { fetchChutesEvidence as fetchIt, CHUTES_BUSY } from '../src/upstream/chutes.ts';

// a fresh desk per call: these tests are about one fetch, not the provider's window (evidenceDesk.test.ts)
const fetchChutesEvidence = (f: typeof fetch, ch: string, m: string, n: string) => fetchIt(f, ch, m, n, { desk: new EvidenceDesk({ gatherMs: 0 }) });
const CH = '567d2b06-2bd7-5df8-9d45-a4164743116c', N = 'ab'.repeat(32);
const old = { instance_id: 'a', quote: 'AA==', workload: null }, named = { instance_id: 'b', quote: 'AA==', workload: { chute_id: CH } };
function fake(evidence: any[], ok = true) {
  const seen: string[] = [];
  const f = (async (u: any) => {
    seen.push(String(u));
    if (String(u).endsWith('/image_digests')) return new Response(JSON.stringify({ items: [{ chute_id: CH, versions: [{ version: 'v', image_digest: 'sha256:' + '7d'.repeat(32) }] }] }));
    return ok ? new Response(JSON.stringify({ evidence })) : new Response('no', { status: 500 });
  }) as typeof fetch;
  return { f, seen };
}
const body = (r: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(r.body));

describe('Chutes evidence through the gateway (P6b)', () => {
  it('wraps one instance unchanged, preferring one that names its workload, with the published images', async () => {
    const { f, seen } = fake([old, named]);
    const r = await fetchChutesEvidence(f, CH, 'chutes/x', N);
    expect(r.status).toBe(200);
    const b = body(r);
    expect(b).toMatchObject({ provider: 'chutes', model: 'chutes/x', chute_id: CH, evidence: named });
    expect(b.image_digests[0].image_digest).toMatch(/^sha256:/);
    expect(seen.some((u) => u === `https://api.chutes.ai/chutes/${CH}/evidence?nonce=${N}`)).toBe(true);
  });
  it('refuses a bad chute id or nonce before calling anyone; provider errors become 502', async () => {
    const { f, seen } = fake([old]);
    expect((await fetchChutesEvidence(f, '../x', 'm', N)).status).toBe(400);
    expect((await fetchChutesEvidence(f, CH, 'm', 'zz')).status).toBe(400);
    expect(seen).toHaveLength(0);
    expect((await fetchChutesEvidence(fake([], true).f, CH, 'm', N)).status).toBe(502);
    expect((await fetchChutesEvidence(fake([old], false).f, CH, 'm', N)).status).toBe(502);
    const limited = (async (u: any) => String(u).endsWith('/image_digests') ? new Response('{"items":[]}') : new Response('slow down', { status: 429 })) as typeof fetch;
    const r = await fetchChutesEvidence(limited, CH, 'm', N);
    expect(r.status).toBe(503);
    expect(body(r).error).toBe(CHUTES_BUSY);
  });
});
