import { describe, it, expect } from 'vitest';
import { webTarget } from '../src/lib/sameModel.ts';
const m = (id: string, weights: string, credits: number, webSearch?: number) => ({ id, weights, credits, ...(webSearch ? { webSearch } : {}) });
describe('U-websearch: where to search when the current model cannot', () => {
  const models = [m('near/ds', 'DS', 3), m('t/ds', 'ds', 3, 50), m('t/oss', 'oss', 1, 50), m('near/q', 'q', 1)];
  it('the same weights first, then the cheapest, else nothing', () => {
    expect(webTarget(models, 'near/ds')?.id).toBe('t/ds');
    expect(webTarget(models, 'near/q')?.id).toBe('t/oss');
    expect(webTarget(models, 'gone')?.id).toBe('t/oss');
    expect(webTarget(models.filter((x) => !('webSearch' in x)), 'near/ds')).toBeUndefined();
  });
});
