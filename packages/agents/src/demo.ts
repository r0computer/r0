// X7: plain-word helpers for the "Watch an agent pay and think" panel. No DOM here, so it is unit-tested.
export type StepState = 'wait' | 'run' | 'ok' | 'fail';
export interface Step { id: 'wallet' | 'enclave' | 'pay' | 'ask' | 'answer'; state: StepState; text: string; links?: { text: string; href: string }[] }
export interface Run { id: number; startedAt: string; endedAt?: string; ok?: boolean; model: string; steps: Step[]; answer?: string; receiptHash?: string }
export interface DemoState { network: string; limit: number; used: number; left?: number; perVisitor?: number; canRun: boolean; why?: string; current?: Run; last?: Run; latest?: Run }

export const API = 'https://api.r0.computer/v1';
export const NAMES: Record<Step['id'], string> = { wallet: 'Wallet', enclave: 'Hardware check', pay: 'Payment', ask: 'Question', answer: 'Answer' };
const WAITING: Record<Step['id'], string> = {
  wallet: 'Reads its own test wallet.', enclave: "Checks the model's enclave before sending anything.", pay: 'Buys credits with x402.',
  ask: 'Encrypts one fixed question to the enclave.', answer: 'Gets the answer and a signed receipt.',
};
export const stepText = (s: Step) => s.text || WAITING[s.id];

/** Only links the agent is allowed to give: Basescan (testnet) and r0's receipt checker. */
export const safeLink = (href: unknown): href is string => typeof href === 'string' && /^https:\/\/(sepolia\.basescan\.org|proof\.r0\.computer)\/[\w\-./?=&#]*$/.test(href);

export function when(iso: string | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return 'an unknown time';
  const d = new Date(t), m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()} ${m} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

/** The line above the steps: which run is shown. */
export function showing(s: DemoState | undefined, mode: 'replay' | 'live' | 'latest' | 'none' | 'error'): string {
  if (mode === 'error' || !s) return 'The demo could not be loaded right now. Try again in a minute.';
  if (mode === 'live') return `Live run ${s.current?.id ?? ''}, happening now. Each step appears as the agent takes it.`.replace('  ', ' ');
  if (mode === 'replay' && s.last) return `Replay of the last real run, ${when(s.last.endedAt ?? s.last.startedAt)}.`;
  if (mode === 'latest' && s.latest) return `No complete run yet. This is the latest try, ${when(s.latest.endedAt ?? s.latest.startedAt)}.`;
  return 'The steps the example agent takes. A recorded run shows here soon.';
}

/** Next to the live button: how many runs are left, or why none can start. */
export function quota(s: DemoState | undefined): string {
  if (!s) return '';
  const left = Math.max(0, s.left ?? s.limit - s.used);
  if (s.why === 'not_set_up') return 'Live runs start once the example agent is set up.';
  if (s.why === 'running') return 'A live run is going on.';
  if (s.why === 'daily_limit' || !left) return `Today's ${s.limit} live runs are used up. New ones from 00:00 UTC.`;
  return `${left} of ${s.limit} live runs left today${s.perVisitor ? `, at most ${s.perVisitor} per visitor` : ''}. Each one pays 0.10 test USDC on Base Sepolia.`;
}

/** What to show first: a run going on, else the last complete run, else a neutral preview of the steps. A failed try
 *  is never what a visitor sees first (X7-polish). */
export function pick(s: DemoState): { run?: Run; mode: 'live' | 'replay' | 'none' } {
  if (s.current) return { run: s.current, mode: 'live' };
  if (s.last) return { run: s.last, mode: 'replay' };
  return { mode: 'none' };
}

/** "Run it live" shows only once a run has gone through (so the wallet is funded and the agent works), or while one
 *  is going on; before that the page shows the neutral preview without it. */
export const liveOffered = (s: DemoState | undefined) => !!s && !!(s.last || s.current) && s.why !== 'not_set_up';

/** agent.md for the screen: joins the hard line breaks inside paragraphs and list items so the text wraps at the
 *  window's width. Headings, list starts, blank lines and indented code (after a blank line) stay as they are. */
export function reflow(md: string): string {
  const out: string[] = [];
  let kind: 'blank' | 'code' | 'head' | 'text' = 'blank';
  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) { out.push(''); if (kind !== 'code') kind = 'blank'; continue; } // a blank inside code keeps it going
    const indent = /^ */.exec(line)![0].length;
    if (indent >= 4 && (kind === 'blank' || kind === 'code')) { out.push(line); kind = 'code'; continue; }
    if (/^#{1,6} /.test(line)) { out.push(line); kind = 'head'; continue; }
    if (/^(?:[-*] |\d+\. )/.test(line) || kind !== 'text') { out.push(line); kind = 'text'; continue; }
    out[out.length - 1] += ' ' + line.trim();
  }
  return out.join('\n');
}

/** A start that was refused, in plain words. */
export function refused(status: number, body: any): string {
  if (typeof body?.error === 'string' && body.error.length < 200) return body.error;
  return status === 429 ? 'No more live runs right now.' : 'The live run could not start.';
}
