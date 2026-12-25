import { describe, it, expect } from 'vitest';
import { imageTarget } from '../src/lib/sameModel.ts';
const m = (id: string, weights: string, credits: number, images = false) => ({ id, weights, credits, images });
const ok = { state: 'verified' } as any, bad = { state: 'failed' } as any;
describe('NIGHT-1e: where a picture goes when the current model cannot read images', () => {
  const models = [m('near/q', 'q', 1), m('t/q', 'Q', 2, true), m('c/vl', 'vl', 1, true), m('n/vl2', 'vl2', 3, true), m('near/o', 'o', 1)];
  it('the same weights first', () => expect(imageTarget(models, 'near/q')?.id).toBe('t/q'));
  it('else the cheapest among equal check results', () => expect(imageTarget(models, 'near/o')?.id).toBe('c/vl'));
  it('a verified model comes before a cheaper one that failed or is unknown', () => {
    expect(imageTarget(models, 'near/o', { 'n/vl2': ok, 'c/vl': bad })?.id).toBe('n/vl2');
  });
  it('nothing when no model reads images', () => expect(imageTarget(models.filter((x) => !x.images), 'near/o')).toBeUndefined());
});
