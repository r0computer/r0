// P3: the picker shows what is already known while this browser checks; nothing remembered is used to send.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { lastChecks, rememberCheck, LAST_CHECK_MAX_AGE_MS } from '../src/lib/lastChecks.ts';
import { hwBadge, canPick, badgeSpoken } from '../src/ui/ModelPicker.tsx';
import { sheetTitle } from '../src/ui/Badge.tsx';
import { verifyAll, checkRows, VERIFY_CONCURRENCY, SLOW_CONCURRENCY, type Verified } from '../src/lib/verify.ts';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

const v = (state: Verified['state'], at = new Date().toISOString()): Verified => ({ state, provider: 'near-ai', model: 'x', nonce: '00', verifiedAt: at, checks: [], summary: 'ok' });

describe('remembered checks', () => {
  beforeEach(() => store.clear());
  it('remembers passes, forgets a model on a failed check, never remembers demo', () => {
    rememberCheck('a', v('verified'));
    rememberCheck('b', v('degraded'));
    expect(Object.keys(lastChecks())).toEqual(['a', 'b']);
    rememberCheck('a', v('failed'));
    expect(Object.keys(lastChecks())).toEqual(['b']);
    rememberCheck('d', v('demo'));
    expect(lastChecks().d).toBeUndefined();
  });
  it('drops old, future-dated, forged and unlisted entries, and keeps storage tidy', () => {
    const now = Date.now();
    rememberCheck('old', v('verified', new Date(now - LAST_CHECK_MAX_AGE_MS - 1).toISOString()));
    rememberCheck('future', v('verified', new Date(now + 3600_000).toISOString()));
    rememberCheck('ok', v('verified'));
    rememberCheck('gone', v('verified'));
    const raw = JSON.parse(store.get('r0-last-checks')!);
    raw.forged = { state: 'verified', at: new Date().toISOString(), summary: 1, provider: 'p' };
    raw.bad = { state: 'failed', at: new Date().toISOString(), summary: '', provider: 'p' };
    store.set('r0-last-checks', JSON.stringify(raw));
    expect(Object.keys(lastChecks(['old', 'future', 'ok', 'forged', 'bad']))).toEqual(['ok']);
    expect(Object.keys(JSON.parse(store.get('r0-last-checks')!))).toEqual(['ok']);
  });
  it('survives unreadable storage', () => {
    store.set('r0-last-checks', '{not json');
    expect(lastChecks()).toEqual({});
    store.set('r0-last-checks', '[1,2]');
    expect(lastChecks()).toEqual({});
  });
});

describe('picker while checking', () => {
  const last = { state: 'verified' as const, at: new Date(Date.now() - 5 * 60_000).toISOString(), summary: 's', provider: 'p' };
  it('labels a model by what is known: this device before, r0 server, or nothing yet', () => {
    // U-picker: the chip is always the short "Checking…"; what is known goes in the tooltip and the spoken label.
    expect(hwBadge(undefined, last)).toEqual({ cls: 'prev', text: 'Checking…', why: 'Verified on this device 5 min ago, checking again' });
    expect(hwBadge(undefined, { ...last, state: 'degraded' }).why).toMatch(/^Partly verified/);
    expect(hwBadge(undefined, undefined, '2026-12-20T00:00:00Z')).toEqual({ cls: 'idle', text: 'Checking…', why: "Passed r0's server check, now checking on your device" });
    expect(hwBadge(undefined, undefined, '2026-12-20T00:00:00Z', true).why).toBe("Partly passed r0's server check, now checking on your device");
    expect(hwBadge(undefined).text).toBe('Checking…');
    expect(badgeSpoken(hwBadge(undefined, last))).toBe('Checking: Verified on this device 5 min ago, checking again');
    expect(hwBadge(v('verified')).text).toBe('Verified');
  });
  it("this browser's own result always wins over what was remembered", () => {
    expect(hwBadge(v('failed'), last).cls).toBe('bad');
    expect(hwBadge(v('verified'), last).cls).toBe('ok');
  });
  it('a model being checked can be picked only if it passed before here or on the server; a failed one never', () => {
    expect(canPick(undefined, last)).toBe(true);
    expect(canPick(undefined, undefined, '2026-12-20T00:00:00Z')).toBe(true);
    expect(canPick(undefined)).toBe(false);
    expect(canPick(v('failed'), last, '2026-12-20T00:00:00Z')).toBe(false);
    expect(canPick(v('verified'))).toBe(true);
  });
});

describe('background checks', () => {
  it('current model first and alone (U5), then at most two at a time, every model once', async () => {
    let running = 0, peak = 0;
    const started: string[] = [], done: string[] = [];
    let runningWithC = 0;
    const run = async (_c: any, id: string) => {
      started.push(id); running++; peak = Math.max(peak, running);
      if (started.includes('c') && !done.includes('c')) runningWithC = Math.max(runningWithC, running);
      await new Promise((r) => setTimeout(r, id === 'a' ? 30 : 5));
      running--; return v('verified');
    };
    await verifyAll({} as any, ['a', 'b', 'c', 'd', 'e'], (id) => done.push(id), 'c', run);
    expect(started[0]).toBe('c');
    expect(done[0]).toBe('c');
    expect(runningWithC).toBe(1); // nothing else shares the link while the current model is checked
    expect(peak).toBe(VERIFY_CONCURRENCY);
    expect([...done].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(done[done.length - 1]).toBe('a'); // a slow background check did not hold the others back
  });
  it('without a current model, two at a time from the start', async () => {
    let running = 0, peak = 0;
    await verifyAll({} as any, ['a', 'b', 'c'], () => {}, undefined, async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; return v('verified'); });
    expect(peak).toBe(2);
  });
  it('U-lane: rows with slow reports (Chutes) run beside the others in a lane of their own, after the current model', async () => {
    const now = { slow: 0, fast: 0 }, peak = { slow: 0, fast: 0 }, done: string[] = [];
    let first = true;
    const run = async (_c: any, id: string) => {
      if (first) { first = false; expect(id).toBe('c'); await new Promise((r) => setTimeout(r, 5)); expect(now).toEqual({ slow: 0, fast: 0 }); return v('verified'); }
      const k = id.startsWith('chutes/') ? 'slow' : 'fast';
      now[k]++; peak[k] = Math.max(peak[k], now[k]);
      await new Promise((r) => setTimeout(r, k === 'slow' ? 60 : 3));
      now[k]--; return v('verified');
    };
    const slow = Array.from({ length: 7 }, (_, i) => `chutes/${i}`), fast = ['a', 'b', 'c', 'd', 'e'];
    await verifyAll({} as any, [...slow, ...fast], (id) => done.push(id), 'c', run);
    expect(peak).toEqual({ slow: SLOW_CONCURRENCY, fast: VERIFY_CONCURRENCY });
    expect([...done].sort()).toEqual([...slow, ...fast].sort());
    expect(done.slice(0, 5).sort()).toEqual(fast); // the slow ones hold up nobody
  });
  it('a check that throws does not stop the rest', async () => {
    const done: string[] = [];
    await verifyAll({} as any, ['a', 'b', 'c'], (id) => done.push(id), undefined, async (_c, id) => { if (id === 'a') throw new Error('x'); return v('verified'); });
    expect(done.sort()).toEqual(['b', 'c']);
  });
  it('P3e: one route per picker row; the next route only when the first does not pass', async () => {
    const started: string[] = [];
    const run = async (_c: any, id: string) => { started.push(id); return v(id === 'near-x' ? 'failed' : 'verified'); };
    await verifyAll({} as any, [['near-x', 'chutes-x', 'tinfoil-x'], ['near-y', 'tinfoil-y'], ['z']], () => {}, undefined, run);
    expect(started.sort()).toEqual(['chutes-x', 'near-x', 'near-y', 'z']);
    // the current chat's route is checked first even when it is not first in its row
    const s2: string[] = [];
    await verifyAll({} as any, [['near-y', 'tinfoil-y'], ['z']], () => {}, 'tinfoil-y', async (_c: any, id: string) => { s2.push(id); return v('verified'); });
    expect(s2[0]).toBe('tinfoil-y');
    expect(s2).not.toContain('near-y');
  });
  it('P3e: checkRows groups routes by weights: full server check, then partly, then none; cheaper first', () => {
    const rows = checkRows([
      { id: 'tinfoil/k', weights: 'moonshotai/Kimi-K3.1-Pro', checkedAt: 't', checkedPartly: true, credits: 38 },
      { id: 'moonshotai/kimi-k3.1-pro', weights: 'moonshotai/kimi-k3.1-pro', checkedAt: 't', credits: 19 },
      { id: 'chutes/k', weights: 'moonshotai/kimi-k3.1-pro', credits: 5 },
      { id: 'solo' },
      { id: 'a', weights: 'w', checkedAt: 't', credits: 3 },
      { id: 'b', weights: 'w', checkedAt: 't', credits: 2 },
    ]);
    expect(rows).toEqual([['moonshotai/kimi-k3.1-pro', 'tinfoil/k', 'chutes/k'], ['solo'], ['b', 'a']]);
  });
});

describe('U-badge: the chip and the sheet it opens say the same', () => {
  const c = (id: string, status: string) => ({ id, label: id, status, by: 'x' });
  const v = (state: string, checks: any[]) => ({ state, checks, provider: 'p', model: 'm', nonce: '', verifiedAt: '', summary: '' }) as any;
  const core = [c('fresh', 'pass'), c('binding', 'pass')];
  it('for a full pass, one with notes, a partial pass and a failure', () => {
    for (const x of [v('verified', core), v('verified', [...core, c('some-note', 'skip')]), v('verified', [...core, c('a', 'skip'), c('b', 'skip')]), v('degraded', [...core, c('gap', 'warn')])]) {
      const chip = hwBadge(x).text, head = sheetTitle(x);
      expect(head.split(':')[0]).toBe(chip);
    }
    // REVIEW-B: both numbers, the rows not done included
    expect(sheetTitle(v('verified', [...core, c('some-note', 'skip')]))).toBe('Verified: 2 checks passed, 1 not done');
    expect(sheetTitle(v('degraded', [...core, c('gap', 'warn')]))).toBe('Partly verified: 2 checks passed, 1 with a note');
    expect(sheetTitle(v('failed', []))).toMatch(/^Not verified/);
  });
});
