// U-panel: plain words on the verification sheet; never hides a failure, "Verified, N notes" only for provider notes.
import { describe, it, expect } from 'vitest';
import { plainSummary, degradedLabel, onlyNotes, notes, plainTitle, plainNote } from '../src/lib/plainChecks.ts';

const c = (id: string, status: string, detail?: string, label = id) => ({ id, label, status: status as any, detail, by: 'your device' });
// Shape of the live check list on 2026-12-20 (DeepSeek-V4.1-Flash on NEAR AI).
const live = [c('report', 'pass'), c('intel', 'pass', 'TCB status UpToDate'), c('debug', 'pass'), c('fresh', 'pass'), c('binding', 'pass'),
  c('ohttp-key', 'pass'), c('eventlog', 'pass'), c('compose', 'pass'), c('code', 'pass'), c('engine', 'skip'), c('engine-advisory', 'skip'),
  c('containers', 'skip', 'not verifiable after boot: ...'), c('operator', 'skip'), c('gpu-nonce', 'pass'), c('gpu', 'pass'), c('keylog', 'pass')];

describe('plain verification sheet (U-panel)', () => {
  it('live shape: one plain sentence with the provider notes, deduplicated', () => {
    const s = plainSummary({ state: 'verified', checks: live });
    expect(s).toBe('Hardware verified. 2 notes: the inference software does not name its version, so it cannot be checked against known flaws; the provider can update helper software after boot.');
  });
  it('one helper-software note reads like the owner example', () => {
    const v = { state: 'verified', checks: [c('intel', 'pass'), c('containers', 'skip')] };
    expect(plainSummary(v)).toBe('Hardware verified. 1 note: the provider can update helper software after boot.');
  });
  it('a provider-side warning gives "Verified, with notes" instead of "Partly verified"', () => {
    const v = { state: 'degraded', checks: [c('intel', 'warn', 'TCB status OutOfDate; advisories INTEL-SA-01234'), c('fresh', 'pass'), c('binding', 'pass'), c('gpu', 'pass')] };
    expect(onlyNotes(v)).toBe(true);
    expect(degradedLabel(v)).toBe('Verified, with notes'); // APP-rest point 5: the status page's words
    expect(plainSummary(v)).toBe("Hardware verified. 1 note: the provider's Intel platform is missing security updates.");
  });
  it('a check r0 could not complete keeps "Partly verified" and says what is missing', () => {
    const v = { state: 'degraded', checks: [c('intel', 'pass'), c('gpu', 'warn', 'GPUs could not be checked: down'), c('containers', 'skip')] };
    expect(onlyNotes(v)).toBe(false);
    expect(degradedLabel(v)).toBe('Partly verified');
    expect(plainSummary(v)).toBe('Hardware verified, but not everything could be checked: the GPUs could not be checked. 1 note: the provider can update helper software after boot.');
  });
  it('never hides a failure, even next to notes', () => {
    const v = { state: 'failed', checks: [c('intel', 'fail', 'bad signature'), c('debug', 'fail'), c('containers', 'skip')] };
    expect(plainSummary(v)).toBe('Not verified: signed by the Intel chip failed (and 1 more). Nothing was sent.');
    expect(onlyNotes({ ...v, state: 'degraded' })).toBe(false);
    expect(plainNote(v.checks[0])).toMatch(/failed$/);
  });
  it('demo is always called not private', () => {
    expect(plainSummary({ state: 'demo', checks: [c('demo', 'warn')] })).toMatch(/not private/);
    expect(plainTitle(c('intel', 'pass', undefined, 'Simulated quote signature (demo key, not Intel)'))).toMatch(/Simulated/);
  });
  it('unknown checks keep their own label', () => {
    expect(plainTitle(c('new-thing', 'pass', undefined, 'Some new check'))).toBe('Some new check');
    expect(notes({ state: 'verified', checks: [c('new-thing', 'skip', undefined, 'Some new check')] })).toEqual(['some new check: not checked']);
  });
});

describe('plain verification sheet: standing notes and wording', () => {
  it('witness, other devices and operator notes stay on their rows, not in the count', () => {
    const v = { state: 'verified', checks: [c('intel', 'pass'), c('witness', 'skip'), c('devices', 'skip'), c('operator', 'skip'), c('registry', 'skip')] };
    expect(plainSummary(v)).toBe('Hardware verified.');
    expect(plainNote(c('witness', 'skip'))).toMatch(/no independent witness/);
  });
  it('never capitalises r0', async () => {
    const { cap } = await import('../src/lib/plainChecks.ts');
    expect(cap("r0's key log could not be fully compared")).toBe("r0's key log could not be fully compared");
    expect(cap('the GPUs')).toBe('The GPUs');
  });
});

describe('plain verification sheet: the core must pass', () => {
  it('a skipped key binding (provider r0 cannot send to yet) is never "Verified, N notes"', () => {
    const v = { state: 'degraded', checks: [c('intel', 'pass'), c('fresh', 'pass'), c('binding', 'skip'), c('workload', 'warn')] };
    expect(onlyNotes(v)).toBe(false);
    expect(degradedLabel(v)).toBe('Partly verified');
    expect(plainSummary(v)).toMatch(/the encryption key is checked once r0 can reach this provider/);
  });
});

describe('REVIEW-B: the heading counts every row', () => {
  it('passed, with a note, not done and failed, the standing rows included', async () => {
    const { countLine, tally } = await import('../src/lib/plainChecks.ts');
    const v = { state: 'verified', checks: [c('intel', 'pass'), c('fresh', 'pass'), c('binding', 'pass'), c('containers', 'warn'), c('witness', 'skip'), c('devices', 'skip'), c('operator', 'skip'), c('registry', 'skip')] };
    expect(tally(v)).toEqual({ passed: 3, noted: 1, notDone: 4, failed: 0 });
    expect(countLine(v)).toBe('3 checks passed, 1 with a note, 4 not done');
    expect(countLine({ state: 'verified', checks: [c('intel', 'pass')] })).toBe('1 check passed');
  });
  it('the bug sentence names no provider', async () => {
    const { BUG_LIMIT, BUG_LIMIT_DOC } = await import('../src/lib/plainChecks.ts');
    expect(BUG_LIMIT).toMatch(/^This checks the machine and the software it started\. It cannot see a bug in that software\. In November 2026/);
    expect(BUG_LIMIT).not.toMatch(/NEAR|Chutes|Tinfoil|Phala|SGLang/i);
    expect(BUG_LIMIT_DOC).toBe('https://docs.r0.computer/security.html#what-tees-do-not-guarantee');
  });
});
