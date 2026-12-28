import { beforeAll, describe, it, expect } from 'vitest';
import { findPersonal, shield, unshield, emptyMap } from '../src/lib/shield';
import { loadShieldWords } from '../src/lib/shield.ts';

// REVIEW-B: as in the app, the word lists are loaded before anything is checked
beforeAll(async () => { await loadShieldWords(); });

describe('shield: self-audit 2026-12-22', () => {
  it('never hands one placeholder to two values (a skipped number is not reused later)', () => {
    let m = emptyMap();
    const t1 = 'My note says [EMAIL_1]; write to ann@example.com';
    const r1 = shield(t1, findPersonal(t1, {}), m); m = r1.map;
    const t2 = 'and also to bob@example.org';
    const r2 = shield(t2, findPersonal(t2, { known: m.entries }), m); m = r2.map;
    const tokens = m.entries.map((e) => e.token);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(unshield(r2.text, m)).toBe(t2);
    expect(unshield(r1.text.replace('[EMAIL_1]; ', ''), m)).toContain('ann@example.com');
  });

  it('overlapping finds are merged, so no part of either is left in the clear', () => {
    const t = 'ask Ann Lee Park about it';
    const spans = findPersonal(t, { hide: ['Lee Park'], known: [{ kind: 'name', value: 'Ann Lee' }] });
    const out = shield(t, spans, emptyMap()).text;
    expect(out).not.toMatch(/Ann|Lee|Park/);
  });
});
