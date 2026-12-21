// Picker rule: list only models whose attestation verified in the browser (plus the labelled demo model); never closed ones.
import { describe, it, expect } from 'vitest';
import { pickerModels, pickable, type Verified } from '../src/lib/verify.ts';
import { openModelsOnly } from '../../attest/src/modelPolicy.ts';

const v = (state: Verified['state']): Verified => ({ state, provider: 'near-ai', model: 'x', nonce: '00', verifiedAt: new Date().toISOString(), checks: [], summary: '' });
const M = ['a/open-1', 'b/open-2', 'c/open-3', 'd/open-4'].map((id) => ({ id }));

describe('model picker list', () => {
  it('shows verified, degraded and still-checking models; hides failed ones and counts them', () => {
    const { shown, hidden } = pickerModels(M, { 'a/open-1': v('verified'), 'b/open-2': v('failed'), 'c/open-3': v('degraded') }, 'a/open-1');
    expect(shown.map((m) => m.id)).toEqual(['a/open-1', 'c/open-3', 'd/open-4']);
    expect(hidden).toBe(1);
  });
  it('keeps the current model visible even if it failed (the badge then blocks sending)', () => {
    const { shown } = pickerModels(M, { 'b/open-2': v('failed') }, 'b/open-2');
    expect(shown.map((m) => m.id)).toContain('b/open-2');
  });
  it('only verified, degraded or demo results are selectable', () => {
    expect(pickable(v('verified'))).toBe(true);
    expect(pickable(v('degraded'))).toBe(true);
    expect(pickable(v('demo'))).toBe(true);
    expect(pickable(v('failed'))).toBe(false);
    expect(pickable(undefined)).toBe(false);
  });
  it('closed models from a compromised /config never reach the picker', () => {
    const cfgModels = [{ id: 'anthropic/claude-sonnet-5' }, { id: 'openai/gpt-6' }, { id: 'Qwen/Qwen3.8-27B' }];
    const fakeVerified = { 'anthropic/claude-sonnet-5': v('verified'), 'openai/gpt-6': v('verified'), 'Qwen/Qwen3.8-27B': v('verified') };
    const { shown } = pickerModels(openModelsOnly(cfgModels), fakeVerified, 'Qwen/Qwen3.8-27B');
    expect(shown.map((m) => m.id)).toEqual(['Qwen/Qwen3.8-27B']);
  });
});
