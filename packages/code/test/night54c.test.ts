// NIGHT-54c (2026-12-29): r0 code in a second place. The same R0_CODE in the shell of a second computer: the code was
// claimed on the first one, so the second got 'nothing is bought without a wallet' (r0 code has no wallet) and, from
// the second message on, not even why. Now a plain note: where the credits are, how to move them, how to go on free.
import { describe, it, expect } from 'vitest';
import { creditsNote, FREE_USED_UP } from '../src/cli.ts';
import { CODE_REFUSED } from '../../cli/src/agent.ts';

const lack = 'this needs 2 credits and 0 are left for this r0 server; nothing was sent and nothing is bought without a wallet';
describe('NIGHT-54c: credits on a second computer', () => {
  it('a code claimed elsewhere names the credits file to move, with the SDK on npm (0.3.49) and the next one', () => {
    for (const m of [`${lack}; the code gave no credits: This code was already used.`, `${lack}; the code gave no credits: ${CODE_REFUSED.used}`]) {
      const t = creditsNote(m, 'code')!;
      expect(t).toMatch(/^R0_CODE was already used, on this computer or another one\. Nothing was sent\.\n/);
      expect(t).toContain("its ~/.r0/sdk-credits.json: move that file to the same place\nhere (move, do not copy: each credit is spent only once)");
      expect(t).toContain('start r0 code again without R0_CODE');
      expect(t).not.toMatch(/wallet/);
    }
  });
  it('a later message with the old SDK (no reason given) still gets the note', () => {
    expect(creditsNote(lack, 'code')).toMatch(/^No credits are left from R0_CODE\. Nothing was sent\.\n.*move that file/s);
    expect(creditsNote('this needs 1 credit and 0 are left for this r0 server (3 more in the credits file belong to another r0 server and are kept for it); nothing was sent and nothing is bought without a wallet', 'saved'))
      .toMatch(/^The credits in your credits file are used up\. Nothing was sent\.\n[^]*with no credits left in the file it uses the free ones/);
  });
  it('an expired or unknown code does not send people to another computer', () => {
    expect(creditsNote(`${lack}; the code gave no credits: This code has expired.`, 'code')).toMatch(/^R0_CODE has expired\. Nothing was sent\.\nTo go on with today's free credits, start r0 code again without R0_CODE/);
    expect(creditsNote(`${lack}; the code gave no credits: ${CODE_REFUSED.unknown}`, 'code')).toMatch(/^R0_CODE is not known to r0 \(check it for a typo\)\./);
    expect(creditsNote(`${lack}; the code gave no credits: ${CODE_REFUSED.unknown}`, 'code')).not.toContain('move');
  });
  it('other errors and the free tier are left alone; the free note names the other computer', () => {
    expect(creditsNote('fetch failed', 'code')).toBeUndefined();
    expect(creditsNote(lack, 'free')).toBeUndefined();
    expect(FREE_USED_UP(new Date('2026-12-29T15:00:00Z'))).toContain("Credits you have on another computer are in its ~/.r0/sdk-credits.json: move that file here (same place).");
  });
});
