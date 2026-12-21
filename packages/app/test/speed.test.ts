// U1: model speed measured on this device.
import { describe, it, expect } from 'vitest';
import { sampleOf, addSample, summary, speedLabel, SAMPLES_PER_MODEL } from '../src/lib/speed.ts';

const words = (n: number) => Array.from({ length: n }, (_, i) => 'w' + i).join(' ');

describe('speed samples', () => {
  it('time to first words and words per second while streaming', () => {
    expect(sampleOf(1000, 2500, 4500, words(80), 'T')).toEqual({ at: 'T', firstMs: 1500, wps: 40 });
  });
  it('short or instant answers give only the time to first words', () => {
    expect(sampleOf(0, 800, 900, words(80), 'T')).toEqual({ at: 'T', firstMs: 800 });
    expect(sampleOf(0, 800, 5000, words(5), 'T')).toEqual({ at: 'T', firstMs: 800 });
  });
  it('no text, or clocks out of order: no sample', () => {
    expect(sampleOf(0, undefined, 100, '')).toBeUndefined();
    expect(sampleOf(100, 50, 200, 'x')).toBeUndefined();
    expect(sampleOf(0, 300, 200, 'x')).toBeUndefined();
  });
  it('keeps the newest samples per model', () => {
    let log = {};
    for (let i = 0; i < SAMPLES_PER_MODEL + 5; i++) log = addSample(log, 'm', { at: String(i), firstMs: i });
    log = addSample(log, 'other', { at: 'x', firstMs: 1 });
    expect((log as any).m.length).toBe(SAMPLES_PER_MODEL);
    expect((log as any).m[0].at).toBe('5');
    expect((log as any).other.length).toBe(1);
  });
  it('medians, so one slow answer does not set the label', () => {
    const s = summary([{ at: '', firstMs: 900, wps: 40 }, { at: '', firstMs: 1100, wps: 42 }, { at: '', firstMs: 30000, wps: 2 }]);
    expect(s).toEqual({ firstS: 1.1, wps: 40, n: 3 });
    expect(speedLabel(s!)).toBe('First words in 1.1 s · 40 words a second');
    expect(speedLabel({ firstS: 12.4, n: 1 })).toBe('First words in 12 s');
    expect(summary([])).toBeUndefined();
    expect(summary(undefined)).toBeUndefined();
    expect(summary([{ at: '', firstMs: 1000 }, { at: '', firstMs: 2000 }])).toEqual({ firstS: 1.5, n: 2 });
  });
});
