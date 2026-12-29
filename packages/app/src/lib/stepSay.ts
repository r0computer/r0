/** NIGHT-49b: the swap card's steps change from "next" to "waiting for your wallet", "sent" and "confirmed" while the
 *  user is in the wallet app; a screen reader heard none of it (only a refusal, as an alert). This is the one line a
 *  status region reads out: the step that is in progress, or the last one that ended. */
export type SayStep = { what: string; state: 'wait' | 'sign' | 'mining' | 'done' | 'failed'; note?: string };
const WORD: Record<SayStep['state'], string> = { wait: 'next', sign: 'waiting for your wallet', mining: 'sent, waiting for the network', done: 'confirmed', failed: 'failed' };

export function stepSay(steps: readonly SayStep[] | undefined): string {
  if (!steps?.length) return '';
  let i = steps.findIndex((s) => s.state === 'sign' || s.state === 'mining');
  if (i < 0) i = steps.findIndex((s) => s.state === 'failed');
  if (i < 0) { i = steps.map((s) => s.state).lastIndexOf('done'); if (i < 0) return ''; }
  const s = steps[i];
  const head = steps.length > 1 ? `Step ${i + 1} of ${steps.length}, ` : '';
  // the "Step 1 of 2: confirm it in your wallet." note says what the head already says; "Waiting for the network." too
  const note = s.note && !/^Step \d+ of \d+:|^Confirm it in your wallet\.$|^Waiting for the network\.$|^Confirmed on the network\.$/.test(s.note) ? ` ${s.note}` : '';
  return `${head}${s.what}: ${WORD[s.state]}.${note}`;
}
