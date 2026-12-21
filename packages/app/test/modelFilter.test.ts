import { describe, it, expect } from 'vitest';
import { narrow, postQuantum } from '../src/lib/modelFilter.ts';
import { hwBadge } from '../src/ui/ModelPicker.tsx';

const M = [
  { id: 'a', name: 'Qwen 3.6 27B', family: 'Qwen', weights: 'Qwen/Qwen3.6-27B', credits: 4, images: true },
  { id: 'b', name: 'Qwen 3.8 27B', family: 'Qwen', weights: 'Qwen/Qwen3.8-27B', credits: 2 },
  { id: 'c', name: 'Gemma 4 31B', family: 'Gemma', weights: 'google/gemma-4-31B-it', credits: 2, e2ee: 'ehbp' },
];
const c = (id: string, status: string) => ({ id, status, label: id, by: 'browser' });
const v = (state: string, checks: any[] = []) => ({ state, checks }) as any;
const ids = (x: { id: string }[]) => x.map((m) => m.id).join('');

describe('model list search and filters', () => {
  it('finds a model however its name is spaced; every word must match', () => {
    for (const q of ['qwen3.6', 'qwen 3.6', 'Qwen-3.6', '  3.6 ']) expect(ids(narrow(M, q, [], {})), q).toBe('a');
    expect(ids(narrow(M, '27b qwen', [], {}))).toBe('ab');
    expect(ids(narrow(M, 'google', [], {}))).toBe('c');
    expect(ids(narrow(M, 'claude', [], {}))).toBe('');
    expect(ids(narrow(M, ' - ', [], {}))).toBe('abc');
  });
  it('filters add up', () => {
    expect(ids(narrow(M, '', ['images'], {}))).toBe('a');
    expect(ids(narrow(M, '', ['cheap'], {}))).toBe('bc');
    expect(ids(narrow(M, '', ['cheap', 'pq'], {}))).toBe('c');
  });
  it('post-quantum covers both providers that use ML-KEM, not NEAR', () => {
    expect(['ehbp', 'chutes-v1', 'near-v4', undefined].map((e2ee) => postQuantum({ e2ee }))).toEqual([true, true, false, false]);
    expect(ids(narrow([...M, { id: 'd', name: 'Kimi K3', credits: 9, e2ee: 'chutes-v1' }], '', ['pq'], {}))).toBe('cd');
  });
  it('"Verified" is this browser\'s green result only: not unchecked, partly verified or failed models', () => {
    const core = [c('fresh', 'pass'), c('binding', 'pass')];
    const vm = { a: v('verified', core), b: v('degraded', [...core, c('gpu', 'warn')]) };
    expect(ids(narrow(M, '', ['verified'], vm))).toBe('a');
    expect(ids(narrow(M, '', ['verified'], { a: v('failed') }))).toBe('');
  });
  it('the row counts notes as the sheet does, also when the state is "verified"', () => {
    const core = [c('fresh', 'pass'), c('binding', 'pass')];
    expect(hwBadge(v('verified', core)).text).toBe('Verified');
    expect(hwBadge(v('verified', [...core, c('containers', 'skip')])).text).toBe('Verified · 1 note');
    expect(hwBadge(v('degraded', [...core, c('gpu', 'warn')])).text).toBe('Partly verified');
  });
});
