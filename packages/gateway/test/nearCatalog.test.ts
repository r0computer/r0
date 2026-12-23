// Model listing from NEAR's full catalog: screening rules on the real catalog (2026-12-20), pagination, the full
// check deciding what is offered, models appearing and disappearing on refresh, and catalog-derived prices.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { NearUpstream } from '../src/upstream/near.ts';
import { fetchCatalog, parseCatalogEntry, screen, kindOf, toModelInfo, creditsFromPrices, creditsPer64kFromPrice } from '../src/upstream/nearCatalog.ts';
import type { VerificationResult } from '../../attest/src/types.ts';
import { creditsFor } from '../../attest/src/client.ts';
import { openModelsOnly, refusedReason } from '../../attest/src/modelPolicy.ts';

const CATALOG = JSON.parse(readFileSync(new URL('./fixtures/near-model-list-2026-12-20.json', import.meta.url), 'utf8'));
const entries = CATALOG.models.map(parseCatalogEntry);

describe('screening the real NEAR catalog', () => {
  it('reads all 65 models', () => expect(entries.length).toBe(65));

  it('only open, attested, non-abliterated chat models are candidates', () => {
    const cands = entries.filter((e: any) => !screen(e)).map((e: any) => e.id).sort();
    expect(cands).toEqual([
      'Qwen/Qwen3-VL-30B-A3B-Instruct', 'Qwen/Qwen3.6-35B-A3B-FP8', 'Qwen/Qwen3.8-27B',
      'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
      'deepseek/deepseek-v3.2', 'moonshotai/kimi-k2.6', 'moonshotai/kimi-k3', 'moonshotai/kimi-k3.1-pro',
      'z-ai/glm-5.3', 'z-ai/glm-5.3-flash',
    ]);
  });

  it('never a closed, proxied or abliterated model, whatever the catalog says', () => {
    for (const e of entries) {
      if (/^(anthropic|openai|google|x-ai)\//.test(e.id) || /abliterated/.test(e.id) || e.providerType === 'external') expect(screen(e), e.id).toBeTruthy();
    }
    expect(screen({ ...entries.find((e: any) => e.id === 'anthropic/claude-opus-5')!, providerType: 'vllm', attestationSupported: true })).toMatch(/closed/);
    expect(screen({ ...entries.find((e: any) => e.id === 'Qwen/Qwen3.8-27B-abliterated')! })).toMatch(/abliterated/);
    expect(screen(entries.find((e: any) => e.id === 'deepseek/deepseek-v4.1-flash')!)).toMatch(/proxied/);
  });

  it('non-chat models are named by kind', () => {
    const k = (id: string) => kindOf(entries.find((e: any) => e.id === id)!);
    expect(k('Qwen/Qwen3-Embedding-0.6B')).toBe('embedding');
    expect(k('Qwen/Qwen3-Reranker-0.6B')).toBe('reranker');
    expect(k('black-forest-labs/FLUX.2-klein-4B')).toBe('image generation');
    expect(k('openai/whisper-large-v3')).toBe('speech to text');
    expect(k('Qwen/Qwen3-VL-30B-A3B-Instruct')).toBe('chat, reads images');
    expect(k('Qwen/Qwen3.6-35B-A3B-FP8')).toBe('chat');
  });

  it('the browser applies the same abliterated rule to /config', () => {
    expect(refusedReason('Qwen/Qwen3.8-27B-abliterated')).toMatch(/abliterated/);
    expect(openModelsOnly([{ id: 'Qwen/Qwen3.8-27B-abliterated' }, { id: 'Qwen/Qwen3.8-27B' }]).map((x) => x.id)).toEqual(['Qwen/Qwen3.8-27B']);
  });
});

describe('prices from the catalog', () => {
  const info = (id: string) => toModelInfo(entries.find((e: any) => e.id === id)!, 'near-ai');
  it('keeps the per-message prices r0 already published', () => {
    expect(info('Qwen/Qwen3.8-27B').credits).toBe(2);
    expect(info('Qwen/Qwen3.6-35B-A3B-FP8').credits).toBe(1);
    expect(info('deepseek-ai/DeepSeek-V4.1-Flash-1017').credits).toBe(3);
  });
  it('new models are priced from token prices; documents scale with the input price', () => {
    expect(info('Qwen/Qwen3-VL-30B-A3B-Instruct').credits).toBe(creditsFromPrices(150e-9, 550e-9));
    expect(creditsFromPrices(150e-9, 550e-9)).toBe(2);
    expect(creditsFromPrices(3300e-9, 16500e-9)).toBe(32);
    expect(creditsPer64kFromPrice(300e-9)).toBe(5);
    expect(creditsPer64kFromPrice(40e-9)).toBe(1);
    expect(creditsFor(3, 200_000, 5)).toBe(3 + 5 * 3);
    expect(creditsFor(2, 100)).toBe(2);
  });
  it('carries context, image input, family and caps output', () => {
    const vl = info('Qwen/Qwen3-VL-30B-A3B-Instruct');
    expect(vl).toMatchObject({ images: true, family: 'Qwen', context: 16384, maxOutput: 4096 });
    expect(info('Qwen/Qwen3.6-35B-A3B-FP8').images).toBeUndefined();
    expect(info('z-ai/glm-5.3-flash').family).toBe('GLM');
  });
});

// A fake provider: catalog pages and attestation reports; the verifier decides per model.
function provider(ids: () => string[], pageSize = 2) {
  const reportsAskedFor: string[] = [];
  const entry = (id: string) => ({ modelId: id, inputCostPerToken: { amount: 100, scale: 9 }, outputCostPerToken: { amount: 100, scale: 9 },
    metadata: { modelDisplayName: id, attestationSupported: true, providerType: 'vllm', contextLength: 8192, architecture: { inputModalities: ['text'], outputModalities: ['text'] } } });
  const f = (async (url: string) => {
    const u = new URL(url);
    if (u.pathname === '/v1/model/list') {
      const all = ids(); const off = Number(u.searchParams.get('offset') ?? 0);
      return new Response(JSON.stringify({ models: all.slice(off, off + pageSize).map(entry), limit: pageSize, offset: off, total: all.length }), { status: 200 });
    }
    const m = u.searchParams.get('model')!;
    reportsAskedFor.push(m);
    return new Response(JSON.stringify({ model: m, nonce: u.searchParams.get('nonce') }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, reportsAskedFor };
}
const verdict = (pass: (m: string) => boolean) => async (body: Uint8Array, nonce: string, model: string): Promise<VerificationResult> => {
  const d = JSON.parse(new TextDecoder().decode(body));
  const ok = pass(model) && d.nonce === nonce && d.model === model;
  return { state: ok ? 'verified' : 'failed', provider: 'near-ai', model, nonce, verifiedAt: '', summary: '',
    checks: [{ id: 'quote', label: 'Intel quote', status: ok ? 'pass' : 'fail', detail: ok ? undefined : 'bad signature', by: 'test' }] };
};

describe('NearUpstream listing', () => {
  it('reads every catalog page', async () => {
    const { f } = provider(() => ['a/1', 'a/2', 'a/3', 'a/4', 'a/5']);
    expect((await fetchCatalog(f, 'https://p.test')).map((e) => e.id)).toEqual(['a/1', 'a/2', 'a/3', 'a/4', 'a/5']);
  });

  it('offers exactly the models whose full check passes, with a fresh nonce each, and records why for the rest', async () => {
    const { f, reportsAskedFor } = provider(() => ['Qwen/A', 'kimi/B', 'openai/gpt-9', 'Qwen/A-abliterated']);
    const up = new NearUpstream('k', f, 'https://p.test', { verify: verdict((m) => m !== 'kimi/B') });
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['Qwen/A']);
    expect(up.models()[0].checkedAt).toBeTruthy();
    expect(reportsAskedFor).toEqual(['Qwen/A', 'kimi/B']); // closed and abliterated are never even asked for
    const why = Object.fromEntries(up.lastCheck!.results.map((r) => [r.id, r.why]));
    expect(why['kimi/B']).toMatch(/Intel quote \(bad signature\)/);
    expect(why['openai/gpt-9']).toMatch(/closed/);
    expect(why['Qwen/A-abliterated']).toMatch(/abliterated/);
  });

  it('new verified models appear and failing ones disappear on the next refresh, without a deploy', async () => {
    let ids = ['Qwen/A'];
    let good = new Set(['Qwen/A']);
    const { f } = provider(() => ids);
    const up = new NearUpstream('k', f, 'https://p.test', { verify: verdict((m) => good.has(m)) });
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['Qwen/A']);
    ids = ['Qwen/A', 'deepseek-ai/New']; good = new Set(['deepseek-ai/New']);
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['deepseek-ai/New']);
  });

  it('keeps the last list when the catalog cannot be read, or when no check reaches a verdict', async () => {
    const { f } = provider(() => ['Qwen/A']);
    let down = false;
    const flaky = (async (u: string, i?: any) => { if (down) throw new Error('network'); return f(u, i); }) as unknown as typeof fetch;
    const up = new NearUpstream('k', flaky, 'https://p.test', { verify: verdict(() => true) });
    await up.refresh();
    down = true;
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['Qwen/A']);
  });
});

describe('reports r0 cannot read say why', () => {
  it('newer dstack format, another provider, or nothing at all', async () => {
    const { verifyNearReport } = await import('../../attest/src/near.ts');
    const run = async (ma: any) => (await verifyNearReport({ model_attestations: ma ? [ma] : [] }, { nonce: '00'.repeat(32), model: 'm/x', fetchCollateral: async () => { throw new Error('unused'); } })).checks[0];
    // the newer dstack format is now read (see near-snp tests); a broken blob fails at parsing
    const broken = await verifyNearReport({ model_attestations: [{ model_name: 'm/x', intel_quote: '', dstack_attestation: '0003' }] }, { nonce: '00'.repeat(32), model: 'm/x', fetchCollateral: async () => { throw new Error('unused'); } });
    expect(broken.checks.find((c) => c.id === 'quote')?.detail).toMatch(/ends early/);
    expect(broken.state).toBe('failed');
    expect((await run({ provider: 'other-tee', model: 'm/x', quote_b64: 'AA' })).detail).toMatch(/another provider \(other-tee\)/);
    // chutes evidence is read now (see nearChutes tests); a broken quote fails
    const ch = await verifyNearReport({ model_attestations: [{ provider: 'chutes', model: 'm/x', quote_b64: 'AA==' }] }, { nonce: '00'.repeat(32), model: 'm/x', fetchCollateral: async () => { throw new Error('no collateral'); } });
    expect(ch.state).toBe('failed');
    const none = await run(undefined);
    expect(none.status).toBe('fail');
    expect(none.detail).toMatch(/no model_attestations/);
  });
});

describe('AMD SEV-SNP models', () => {
  it('are verified but listed only when switched on (after a live encrypted round trip)', async () => {
    const { f } = provider(() => ['deepseek-ai/Amd', 'Qwen/Intel']);
    const v = async (_b: Uint8Array, nonce: string, model: string): Promise<VerificationResult> => ({ state: 'verified', provider: 'near-ai', model, nonce, verifiedAt: '', summary: '', checks: [],
      identity: { provider: 'near-ai', model, teeType: model.includes('Amd') ? 'AMD SEV-SNP + NVIDIA confidential GPU' : 'Intel TDX + NVIDIA confidential GPU', rtmr: [], measurement: 'x' } });
    const off = new NearUpstream('k', f, 'https://p.test', { verify: v });
    await off.refresh();
    expect(off.models().map((m) => m.id)).toEqual(['Qwen/Intel']);
    expect(off.lastCheck!.results.find((r) => r.id === 'deepseek-ai/Amd')!.why).toMatch(/AMD SEV-SNP; listed once/);
    const on = new NearUpstream('k', f, 'https://p.test', { verify: v, listAmd: true });
    await on.refresh();
    expect(on.models().map((m) => m.id)).toEqual(['deepseek-ai/Amd', 'Qwen/Intel']);
  });
});

describe('a check that cannot reach a service is not a verdict (P1d)', () => {
  it('keeps a listed model for two rounds, then drops it; a real failure drops it at once', async () => {
    const { f } = provider(() => ['a/Amd', 'b/Intel']);
    let mode: 'ok' | 'unreachable' | 'bad' = 'ok';
    const v = async (_b: Uint8Array, nonce: string, model: string): Promise<VerificationResult> => {
      const fail = model === 'a/Amd' && mode !== 'ok';
      return { state: fail ? 'failed' : 'verified', provider: 'near-ai', model, nonce, verifiedAt: '', summary: '',
        checks: fail ? [{ id: 'amd', label: 'Hardware report is signed by AMD', status: 'fail', detail: mode === 'bad' ? 'signature does not verify' : 'AMD key service unavailable (it returned 429)', by: 'r0' } as any] : [],
        identity: { provider: 'near-ai', model, teeType: 'Intel TDX', rtmr: [], measurement: 'x' } };
    };
    const up = new NearUpstream('k', f, 'https://p.test', { verify: v });
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['a/Amd', 'b/Intel']);
    mode = 'unreachable';
    await up.refresh(); await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['a/Amd', 'b/Intel']);
    expect(up.lastCheck!.results.find((r) => r.id === 'a/Amd')!.why).toMatch(/could not be checked this round .*still listed/);
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['b/Intel']);
    mode = 'ok'; await up.refresh();
    mode = 'bad'; await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['b/Intel']);
  });
  it('a model never listed is not listed because its check could not run', async () => {
    const { f } = provider(() => ['a/Amd']);
    const v = async (_b: Uint8Array, nonce: string, model: string): Promise<VerificationResult> => ({ state: 'failed', provider: 'near-ai', model, nonce, verifiedAt: '', summary: '',
      checks: [{ id: 'amd', label: 'x', status: 'fail', detail: 'AMD key service unavailable (not reachable)', by: 'r0' } as any] });
    const up = new NearUpstream('k', f, 'https://p.test', { verify: v });
    await up.refresh();
    expect(up.models()).toEqual([]);
  });
});

describe('U-picker: open weights id on NEAR models, family on Tinfoil models', () => {
  it('a NEAR model with an org/name id names its weights, so the app can show it once with other providers', async () => {
    const e = { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', name: 'DeepSeek', context: 1, maxOutput: 1, inputs: ['text'], outputs: ['text'], inPrice: 0, outPrice: 0, attestationSupported: true, providerType: 'x' };
    expect(toModelInfo(e, 'near-ai').weights).toBe('deepseek-ai/DeepSeek-V4.1-Flash-1214');
    expect(toModelInfo({ ...e, id: 'plain-name' }, 'near-ai').weights).toBeUndefined();
    const { TINFOIL_CANDIDATES } = await import('../src/upstream/tinfoil.ts');
    expect(TINFOIL_CANDIDATES.map((m) => m.family)).toEqual(['DeepSeek', 'gpt-oss', 'Gemma', 'DeepSeek', 'GLM', 'Kimi', 'Inkling', 'Llama']);
  });
});

describe('a list that cannot be refreshed does not stay for ever (self-audit 2026-12-22)', () => {
  it('every report unreachable: the models go after KEEP_UNCHECKED_ROUNDS rounds, not never', async () => {
    const { f } = provider(() => ['Qwen/A', 'kimi/B']);
    let down = false;
    const flaky = (async (u: string, i?: any) => (down && u.includes('/attestation/') ? new Response('{}', { status: 503 }) : f(u, i))) as unknown as typeof fetch;
    const up = new NearUpstream('k', flaky, 'https://p.test', { verify: verdict(() => true) });
    await up.refresh();
    down = true;
    await up.refresh(); await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['Qwen/A', 'kimi/B']);
    await up.refresh();
    expect(up.models()).toEqual([]);
  });

  it('the catalog now marks every model as not attested: all go at once', async () => {
    let attested = true;
    const { f } = provider(() => ['Qwen/A']);
    const g = (async (u: string, i?: any) => {
      const r = await f(u, i);
      if (!u.includes('/model/list') || attested) return r;
      const j: any = await r.json(); for (const m of j.models) m.metadata.attestationSupported = false;
      return new Response(JSON.stringify(j), { status: 200 });
    }) as unknown as typeof fetch;
    const up = new NearUpstream('k', g, 'https://p.test', { verify: verdict(() => true) });
    await up.refresh();
    attested = false;
    await up.refresh();
    expect(up.models()).toEqual([]);
  });

  it('a later page that ends before the total, or a page without models, is unreadable: nothing is delisted', async () => {
    const { f } = provider(() => ['a/1', 'a/2', 'a/3']);
    let mode: 'ok' | 'short' | 'nomodels' = 'ok';
    const g = (async (u: string, i?: any) => {
      const off = Number(new URL(u).searchParams.get('offset') ?? 0);
      if (u.includes('/model/list') && mode === 'short' && off > 0) return new Response(JSON.stringify({ models: [], total: 3 }), { status: 200 });
      if (u.includes('/model/list') && mode === 'nomodels') return new Response(JSON.stringify({ error: 'busy' }), { status: 200 });
      return f(u, i);
    }) as unknown as typeof fetch;
    await expect(fetchCatalog(g, 'https://p.test')).resolves.toHaveLength(3);
    const up = new NearUpstream('k', g, 'https://p.test', { verify: verdict(() => true) });
    await up.refresh();
    mode = 'short';
    await expect(fetchCatalog(g, 'https://p.test')).rejects.toThrow(/ended at 2 of 3/);
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['a/1', 'a/2', 'a/3']);
    mode = 'nomodels';
    await expect(fetchCatalog(g, 'https://p.test')).rejects.toThrow(/without models/);
    await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['a/1', 'a/2', 'a/3']);
  });

  it('a catalog down for hours: the last list stays three hours after its last passed check, then goes', async () => {
    const { f } = provider(() => ['Qwen/A']);
    let down = false, now = Date.parse('2026-12-22T00:00:00Z');
    const flaky = (async (u: string, i?: any) => { if (down) throw new Error('network'); return f(u, i); }) as unknown as typeof fetch;
    const up = new NearUpstream('k', flaky, 'https://p.test', { verify: verdict(() => true), now: () => now });
    await up.refresh();
    down = true;
    now += 2 * 3600_000; await up.refresh();
    expect(up.models().map((m) => m.id)).toEqual(['Qwen/A']);
    now += 2 * 3600_000; await up.refresh();
    expect(up.models()).toEqual([]);
  });
});

describe('U-effort3: Quick only on NEAR models that thought less at "low" in the live test', () => {
  it('marks Kimi K3.1 Pro, GLM 5.3 Flash and DeepSeek V4.1 Flash, not Qwen', () => {
    const e = (id: string) => ({ id, name: id, context: 1, maxOutput: 1, inputs: ['text'], outputs: ['text'], inPrice: 0, outPrice: 0, attestationSupported: true, providerType: 'x' });
    for (const id of ['moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash-1017']) expect(toModelInfo(e(id), 'near-ai').quick).toBe('low');
    for (const id of ['Qwen/Qwen3.8-27B', 'Qwen/Qwen3.6-35B-A3B-FP8']) expect(toModelInfo(e(id), 'near-ai').quick).toBeUndefined();
    // U-speed: automatic less thinking for short questions only where it measured faster
    for (const id of ['moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash']) expect(toModelInfo(e(id), 'near-ai').quickAuto).toBe(true);
    for (const id of ['deepseek-ai/DeepSeek-V4.1-Flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.6-35B-A3B-FP8']) expect(toModelInfo(e(id), 'near-ai').quickAuto).toBeUndefined();
  });
});
