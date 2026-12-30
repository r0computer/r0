import { describe, it, expect } from 'vitest';
import { notesOnly, resultWord } from '../src/oneWord.ts';
import { statusFeed } from '../../gateway/src/statusFeed.ts';
import { stateWord, overview, summary, buckets } from '../../app/src/lib/status.ts';
import { degradedLabel } from '../../app/src/lib/plainChecks.ts';
import { hwBadge } from '../../app/src/ui/ModelPicker.tsx';

// APP-rest point 5: one rule, one word, on the model list, the chat, the status page and the feed.
const pass = (id: string) => ({ id, status: 'pass' as const });
const core = [pass('quote'), pass('fresh'), pass('binding')];
const withNote = [...core, { id: 'compose', status: 'warn' as const }];
const withGap = [...core, { id: 'eventlog', status: 'warn' as const }];
const notCore = [pass('quote'), pass('fresh'), { id: 'binding', status: 'skip' as const }, { id: 'compose', status: 'warn' as const }];

describe('one rule for one word', () => {
  it('provider-side notes only: "Verified, with notes", green, the same on every view', () => {
    expect(notesOnly('degraded', withNote)).toBe(true);
    expect(resultWord('degraded', true)).toMatchObject({ word: 'Verified, with notes', cls: 'ok' });
    expect(degradedLabel({ state: 'degraded', checks: withNote })).toBe('Verified, with notes');
    expect(hwBadge({ state: 'degraded', checks: withNote } as any)).toMatchObject({ cls: 'ok', text: 'Verified, with notes' });
    expect(stateWord('degraded', true).word).toBe('Verified, with notes');
  });
  it('a real gap, or a core check skipped: "Partly verified" everywhere and never green', () => {
    for (const cs of [withGap, notCore]) {
      expect(notesOnly('degraded', cs)).toBe(false);
      expect(degradedLabel({ state: 'degraded', checks: cs })).toBe('Partly verified');
      expect(hwBadge({ state: 'degraded', checks: cs } as any)).toMatchObject({ cls: 'warn', text: 'Partly verified' });
      expect(stateWord('degraded', false)).toMatchObject({ word: 'Partly verified', cls: 'warn' });
    }
  });
  it('a status point from before the rule (no flag) gets the weaker word', () => {
    expect(stateWord('degraded')).toMatchObject({ word: 'Partly verified', cls: 'warn' });
    const now = Date.parse('2026-12-30T12:00:00Z');
    const t = (min: number) => new Date(now - min * 60_000).toISOString();
    const targets = [
      { id: 'a', name: 'A', provider: 'near', kind: 'model' as const, points: [{ t: t(5), state: 'degraded' as const, notes: true }] },
      { id: 'b', name: 'B', provider: 'near', kind: 'model' as const, points: [{ t: t(5), state: 'degraded' as const, notes: false }] },
      { id: 'c', name: 'C', provider: 'near', kind: 'model' as const, points: [{ t: t(5), state: 'degraded' as const }] },
    ];
    expect(overview(targets).map((g) => [g.word, g.cls, g.items.map((i) => i.id).join()])).toEqual([['Verified, with notes', 'ok', 'a'], ['Partly verified', 'warn', 'b,c']]);
    expect(summary(targets[0].points, now).text24).toBe('Verified in 1 of 1 check (1 with notes) in the last 24 hours');
    expect(buckets(targets[0].points, now).at(-1)!.cls).toBe('ok');
    expect(buckets(targets[1].points, now).at(-1)!.cls).toBe('warn');
  });
  it('the feed uses the same words and reports a change between them', () => {
    const x = { id: 'm', name: 'M', provider: 'near', kind: 'model' as const, points: [
      { t: '2026-12-30T10:00:00Z', state: 'degraded' as const },
      { t: '2026-12-30T10:30:00Z', state: 'degraded' as const, notes: true },
      { t: '2026-12-30T11:00:00Z', state: 'degraded' as const, notes: false },
    ] };
    const xml = statusFeed([x], { base: 'https://app.r0.computer' });
    expect(xml).toContain('M: partly verified (was verified, with notes)');
    expect(xml.match(/<entry>/g)?.length).toBe(1); // the old point without the flag next to the first flagged one is no change
  });
});
