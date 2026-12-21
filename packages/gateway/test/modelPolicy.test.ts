// Closed or proxied models are never listed, even if the provider returns an attestation-shaped report for them.
import { describe, it, expect } from 'vitest';
import { NearUpstream } from '../src/upstream/near.ts';
import { SwitchingUpstream } from '../src/upstream/switching.ts';
import type { ModelInfo, Upstream } from '../src/upstream/types.ts';

const m = (id: string): ModelInfo => ({ id, name: id, provider: 'near-ai', credits: 1, context: 1, maxOutput: 1 });
const CANDIDATES = ['Qwen/Qwen3.6-35B-A3B-FP8', 'anthropic/claude-sonnet-5', 'openai/gpt-6', 'z-ai/glm-5.3-flash'].map(m);

// Fake provider: a catalog that lists closed models as if they were attested, and a report for EVERY model.
const seen: string[] = [];
const entry = (id: string) => ({ modelId: id, inputCostPerToken: { amount: 100, scale: 9 }, outputCostPerToken: { amount: 100, scale: 9 },
  metadata: { attestationSupported: true, providerType: 'vllm', contextLength: 1000, architecture: { inputModalities: ['text'], outputModalities: ['text'] } } });
const fakeFetch = (async (url: string) => {
  const u = new URL(url);
  if (u.pathname === '/v1/model/list') return new Response(JSON.stringify({ models: CANDIDATES.map((c) => entry(c.id)), total: CANDIDATES.length }), { status: 200 });
  const model = u.searchParams.get('model')!;
  seen.push(model);
  return new Response(JSON.stringify({ model_attestations: [{ model_name: model, intel_quote: 'aa', signing_algo: 'ed25519' }] }), { status: 200 });
}) as unknown as typeof fetch;
const passAll = async (_b: Uint8Array, nonce: string, model: string) => ({ state: 'verified' as const, provider: 'near-ai', model, nonce, verifiedAt: '', checks: [], summary: '' });

describe('closed-model policy in the gateway', () => {
  it('NearUpstream lists only open models and never even asks for a closed model report', async () => {
    const up = new NearUpstream('k', fakeFetch, 'https://provider.test', { verify: passAll });
    await up.refresh();
    expect(up.models().map((x) => x.id)).toEqual(['Qwen/Qwen3.6-35B-A3B-FP8', 'z-ai/glm-5.3-flash']);
    expect(seen.some((s) => s.startsWith('anthropic/') || s.startsWith('openai/'))).toBe(false);
  });

  it('SwitchingUpstream filters any upstream, so routes (which check models()) refuse closed ids', async () => {
    const leaky = { name: 'x', mode: 'live', models: () => CANDIDATES, refresh: async () => {}, report: async () => ({ status: 200, body: new Uint8Array(), contentType: 'x' }), chat: async () => ({ status: 200, contentType: 'x', stream: (async function* () {})() }) } as unknown as Upstream & { refresh(): Promise<void> };
    const s = new SwitchingUpstream(leaky, () => 'key', () => leaky);
    await s.tick();
    const ids = s.models().map((x) => x.id);
    expect(ids).not.toContain('anthropic/claude-sonnet-5');
    expect(ids).not.toContain('openai/gpt-6');
    expect(ids).toEqual(['Qwen/Qwen3.6-35B-A3B-FP8', 'z-ai/glm-5.3-flash']);
  });
});
