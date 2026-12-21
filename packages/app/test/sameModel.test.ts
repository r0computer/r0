import { describe, it, expect } from 'vitest';
import { sameModelKey, checkRank, bestOf, oneRowPerModel, betterSibling } from '../src/lib/sameModel.ts';
import { compareOptions } from '../src/lib/turns.ts';
import { failoverTarget } from '../src/lib/send.ts';
import type { Verified } from '../src/lib/verify.ts';

const v = (state: Verified['state'], checks: any[] = []): Verified => ({ state, provider: 'p', model: 'x', nonce: '00', verifiedAt: new Date().toISOString(), checks, summary: 's' });
const near = { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'near-ai', weights: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' };
const chutes = { id: 'chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', provider: 'chutes', weights: 'deepseek-ai/deepseek-v4.1-flash-1214' };
const qwen = { id: 'Qwen/Qwen3.8-27B', provider: 'near-ai', weights: 'Qwen/Qwen3.8-27B' };
const sp = (firstMs: number) => [{ at: '2026-12-21T00:00:00Z', firstMs }];

describe('U-picker: one row per model', () => {
  it('equal weights (any case) are the same model; no weights falls back to the id', () => {
    expect(sameModelKey(near)).toBe(sameModelKey(chutes));
    expect(sameModelKey({ id: 'a/b' })).toBe('a/b');
  });
  it('ranks check results: verified, notes or demo, checked before, partly, server only, unknown, failed', () => {
    expect(checkRank(v('verified'))).toBe(0);
    expect(checkRank(v('demo'))).toBe(1);
    expect(checkRank(undefined, { state: 'verified', at: '', summary: '', provider: '' } as any)).toBe(2);
    expect(checkRank(v('degraded', [{ id: 'fresh', status: 'skip' }]))).toBe(3);
    expect(checkRank(undefined, undefined, '2026-12-20')).toBe(4);
    expect(checkRank(undefined, undefined, '2026-12-20', true)).toBe(4.5);
    expect(checkRank(undefined)).toBe(5);
    expect(checkRank(v('failed'))).toBe(9);
  });
  it('picks the best check result first, then the faster measured provider', () => {
    expect(bestOf([near, chutes], { [near.id]: v('failed'), [chutes.id]: v('verified') }).id).toBe(chutes.id);
    expect(bestOf([near, chutes], { [near.id]: v('verified'), [chutes.id]: v('verified') }, {}, { [near.id]: sp(3000), [chutes.id]: sp(900) }).id).toBe(chutes.id);
    expect(bestOf([near, chutes], { [near.id]: v('verified'), [chutes.id]: v('verified') }, {}, { [near.id]: sp(900), [chutes.id]: sp(3000) }).id).toBe(near.id);
    // speed never beats a better check result
    expect(bestOf([near, chutes], { [near.id]: v('verified'), [chutes.id]: v('degraded', [{ id: 'fresh', status: 'skip' }]) }, {}, { [chutes.id]: sp(100) }).id).toBe(near.id);
    // a tie keeps the one in use
    expect(bestOf([near, chutes], {}, {}, {}, chutes.id).id).toBe(chutes.id);
    // a message with an image goes to a member that reads images
    expect(bestOf([near, { ...chutes, images: true }], { [near.id]: v('verified') }, {}, {}, undefined, true).id).toBe(chutes.id);
  });
  it('shows each model once, in first-seen order', () => {
    const rows = oneRowPerModel([near, qwen, chutes], { [chutes.id]: v('verified') });
    expect(rows.map((r) => r.row.id)).toEqual([chutes.id, qwen.id]);
    expect(rows[0].members).toHaveLength(2);
  });
  it('switches a chat to a sibling only when the current one is not verified and the sibling checked better', () => {
    expect(betterSibling([near, chutes], near.id, { [near.id]: v('failed'), [chutes.id]: v('verified') })?.id).toBe(chutes.id);
    expect(betterSibling([near, chutes], near.id, { [chutes.id]: v('verified') })?.id).toBe(chutes.id);
    expect(betterSibling([near, chutes], near.id, { [near.id]: v('verified', []), [chutes.id]: v('verified') })).toBeUndefined();
    expect(betterSibling([near, chutes], near.id, { [chutes.id]: v('verified') }, { [near.id]: { state: 'verified' } as any })).toBeUndefined();
    expect(betterSibling([near, qwen], near.id, { [qwen.id]: v('verified') })).toBeUndefined();
  });
  it('compare mode offers other models, each once, never the same model at another provider', () => {
    expect(compareOptions([near, chutes, qwen, { ...qwen, id: 'chutes/Qwen/Qwen3.8-27B-TEE', provider: 'chutes' }], () => true, near.id).map((m) => m.id)).toEqual([qwen.id]);
  });
  it('failover finds the same weights at another provider whatever the case', () => {
    expect(failoverTarget({ models: [near, chutes, qwen] } as any, near as any)?.id).toBe(chutes.id);
  });
});
