import { describe, it, expect } from 'vitest';
import { failoverTarget, providerModelId, failoverRefusal, failoverPricier } from '../src/lib/send.ts';
import { providerName, type Config, type Model } from '../src/lib/api.ts';

const m = (id: string, provider: string, weights?: string, extra: Partial<Model> = {}): Model => ({ id, name: id, provider, credits: 1, context: 1, maxOutput: 1, weights, ...extra });
const cfg = (models: Model[], providers?: Config['providers']) => ({ models, providers } as unknown as Config);

describe('failover between providers', () => {
  const near = m('deepseek-ai/DeepSeek-V4.1-Flash-1214', 'near-ai', 'deepseek-ai/DeepSeek-V4.1-Flash-1214');
  const tf = m('tinfoil/deepseek-v4-1-flash-1214', 'tinfoil', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', { e2ee: 'ehbp' });
  const other = m('tinfoil/gpt-oss-120b', 'tinfoil', 'openai/gpt-oss-120b', { e2ee: 'ehbp' });

  it('picks the same open weights at another provider, both ways', () => {
    const c = cfg([near, other, tf]);
    expect(failoverTarget(c, near)?.id).toBe(tf.id);
    expect(failoverTarget(c, tf)?.id).toBe(near.id);
  });
  it('U-identity-b: prefers the provider that proves its weights, price rules first', () => {
    const ch = m('chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', 'chutes', near.weights);
    expect(failoverTarget(cfg([ch, near, tf]), tf)?.id).toBe(near.id);
    expect(failoverTarget(cfg([near, ch, tf]), tf)?.id).toBe(near.id);
    expect(failoverTarget(cfg([{ ...near, credits: 5 }, ch, tf]), tf)?.id).toBe(ch.id); // NEAR costs more: the cheaper one is tried
  });
  it('never fails over to different weights, the same provider, or without weights', () => {
    expect(failoverTarget(cfg([near, other]), near)).toBeUndefined();
    expect(failoverTarget(cfg([near, m('x', 'near-ai', near.weights)]), near)).toBeUndefined();
    expect(failoverTarget(cfg([m('a', 'near-ai'), m('b', 'tinfoil')]), m('a', 'near-ai'))).toBeUndefined();
  });
  it('never fails over to a closed model', () => {
    expect(failoverTarget(cfg([near, m('gpt-5', 'tinfoil', near.weights)]), near)).toBeUndefined();
  });
  it('switches on its own only to a fully verified (or demo) enclave (review 92a)', () => {
    expect(failoverRefusal({ state: 'verified', checks: [{ id: 'quote', status: 'pass' }] })).toBeUndefined();
    expect(failoverRefusal({ state: 'demo', checks: [] })).toBeUndefined();
    expect(failoverRefusal({ state: 'degraded', checks: [{ id: 'amd', status: 'warn', label: 'AMD platform fixes for known SEV-SNP attacks' }] }))
      .toBe('The same model at the other provider is only partly verified, so r0 did not switch to it on its own. Pick that model yourself if you accept the warning (AMD platform fixes for known SEV-SNP attacks: warning).');
  });
  it('provider ids and names', () => {
    expect(providerModelId('tinfoil/gpt-oss-120b')).toBe('gpt-oss-120b');
    expect(providerModelId('demo-b/llama-sim')).toBe('llama-sim');
    expect(providerName(cfg([], [{ id: 'tinfoil', name: 'Tinfoil', status: 'live', models: 1 }]), 'tinfoil')).toBe('Tinfoil');
    expect(providerName(undefined, 'near-ai')).toBe('NEAR AI');
    expect(providerName(undefined, undefined)).toBe('');
  });
});

describe('prompt cache scope for sealed providers', async () => {
  const { cacheSecretFor } = await import('../src/lib/send.ts');
  const { newChat } = await import('../src/lib/chats.ts');
  it('each new chat has its own random secret; older chats get a stable derived one', () => {
    const a = newChat('m'), b = newChat('m');
    expect(a.cacheSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheSecretFor(a)).not.toBe(cacheSecretFor(b));
    const old = { ...a, cacheSecret: undefined };
    expect(cacheSecretFor(old)).toBe(cacheSecretFor(old));
    expect(cacheSecretFor(old)).not.toBe(cacheSecretFor({ ...old, id: 'other' }));
  });
});

describe('failover with the third provider (P6c)', () => {
  const near = m('deepseek-ai/DeepSeek-V4.1-Flash-1214', 'near-ai', 'deepseek-ai/DeepSeek-V4.1-Flash-1214');
  const chu = m('chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', 'chutes', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', { e2ee: 'chutes-v1' });
  it('the same open weights at the third provider can stand in, both ways', () => {
    expect(failoverTarget(cfg([near, chu]), near)?.id).toBe(chu.id);
    expect(failoverTarget(cfg([near, chu]), chu)?.id).toBe(near.id);
  });
  it('never switches on its own to an instance whose report does not name the model (older VM image)', () => {
    const r = failoverRefusal({ state: 'degraded', checks: [{ id: 'workload', status: 'warn', label: 'The report names the model that runs in this enclave' }] });
    expect(r).toMatch(/only partly verified/);
  });
});

describe('failover never costs more than the model picked (U-failprice)', () => {
  const w = 'moonshotai/kimi-k3.1-pro';
  const near = m('moonshotai/kimi-k3.1-pro', 'near-ai', w, { credits: 19, creditsPer64k: 33 });
  const tf = m('tinfoil/kimi-k3-1-pro', 'tinfoil', w, { credits: 38, creditsPer64k: 66, e2ee: 'ehbp' });
  it('refuses a switch that would cost more for this message, with both prices', () => {
    expect(failoverPricier(near, tf, 2000)).toBe('The same model at the other provider costs 38 credits for this message instead of 19, so r0 did not switch to it on its own and nothing was sent. Pick that model yourself if you accept the price.');
    expect(failoverPricier(tf, near, 2000)).toBeUndefined();
  });
  it('counts the size of the message (documents cost per 64 KiB)', () => {
    const a = m('a', 'near-ai', 'x/y', { credits: 3, creditsPer64k: 5 }), b = m('b', 'tinfoil', 'x/y', { credits: 3, creditsPer64k: 10 });
    expect(failoverPricier(a, b, 60_000)).toBeUndefined(); // short message: same price
    expect(failoverPricier(a, b, 200_000)).toContain('costs 33 credits for this message instead of 18');
  });
  it('tries a provider that costs no more first', () => {
    const w2 = 'deepseek-ai/DeepSeek-V4.1-Flash-1214';
    const n = m('deepseek-ai/DeepSeek-V4.1-Flash-1214', 'near-ai', w2, { credits: 3, creditsPer64k: 5 });
    const t = m('tinfoil/deepseek-v4-1-flash-1214', 'tinfoil', w2, { credits: 3, creditsPer64k: 10, e2ee: 'ehbp' });
    const ch = m('chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', 'chutes', w2, { credits: 3, e2ee: 'chutes-v1' });
    expect(failoverTarget(cfg([n, t, ch]), n)?.id).toBe(ch.id);
    expect(failoverTarget(cfg([n, t]), n)?.id).toBe(t.id); // only a pricier one: still the target, refused at send time if it costs more
  });
});
