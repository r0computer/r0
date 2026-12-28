// X7: the example agent of agents.r0.computer ("Watch an agent pay and think"). It is an ordinary program using the SDK
// (the same client as @r0computer/sdk) with its own Base Sepolia test wallet: it reads its test USDC, checks the model's
// enclave, buys one credit pack with x402, asks ONE question from a fixed list and prints the answer with its receipt.
// No visitor text ever reaches it: the gateway starts it with a question number, nothing else.
// Output: one JSON object per line (a step as it starts or ends), read by the gateway (gateway/src/agentDemo.ts).
// The wallet key comes from the environment and is never printed; errors are reduced to plain sentences.
import type { R0 } from './client.ts';
import { plainNote } from '../../app/src/lib/plainChecks.ts';

export const DEMO_QUESTIONS = [
  'In two short sentences: what does a hardware enclave protect?',
  'In two short sentences: what is a Merkle tree used for?',
  'In two short sentences: why would an AI agent want a signed receipt for an answer?',
  'In two short sentences: what is the difference between encryption in transit and end-to-end encryption?',
  'In two short sentences: what does remote attestation prove?',
] as const;
export const DEMO_MODEL = 'Qwen/Qwen3.6-35B-A3B-FP8';
export const USDC_SEPOLIA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const PACK_UNITS = 100_000n; // p100: 0.10 test USDC for 100 credits
export const EXPLORER = 'https://sepolia.basescan.org';
const ANSWER_MAX = 1200;

export type StepId = 'wallet' | 'enclave' | 'pay' | 'ask' | 'answer';
export interface Link { text: string; href: string }
export interface StepEvent { step: StepId; state: 'run' | 'ok' | 'fail'; text: string; links?: Link[]; at: number; answer?: string; receiptHash?: string }

export interface DemoDeps {
  r0: Pick<R0, 'chat' | 'models'>;
  address: string;
  /** test USDC in units (6 decimals), or undefined when the chain could not be read */
  balance: () => Promise<bigint | undefined>;
  /** Counts the one live request against the day's cap before it is sent; throws when the cap is reached. */
  takeLive: () => void;
  emit: (e: StepEvent) => void;
  model?: string;
  question: number;
  now?: () => number;
  /** Set by the caller's onBuy hook (the SDK reports the purchase while the question is being sent). */
  bought?: { credits: number; tx?: string }[];
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const usdc = (u: bigint) => `${u / 1_000_000n}.${String(u % 1_000_000n).padStart(6, '0').slice(0, 2)}`;
/** A plain sentence for any failure, without key material or long dumps. */
export const plain = (e: unknown) => String((e as any)?.message ?? e).replace(/0x[0-9a-fA-F]{64,}/g, '0x…').replace(/\s+/g, ' ').slice(0, 200);
/** Plain words for "12 of 15 checks passed": that none failed, and what each other check is (a note or something no
 *  hardware report can prove), in the same words as the app's check panel. */
export function enclaveSentence(checks: { id: string; status: string; label?: string; detail?: string }[], summary: string): string {
  const pass = checks.filter((c) => c.status === 'pass').length, rest = checks.filter((c) => c.status !== 'pass' && c.status !== 'fail');
  const head = `${pass} of ${checks.length} checks passed on this computer and none failed: ${summary.replace(/\.$/, '')}.`;
  if (!rest.length) return head;
  const what = [...new Set(rest.map((c) => plainNote(c as any) ?? c.id))].slice(0, 4).join('; ');
  return `${head} The other ${rest.length === 1 ? 'one is a note' : `${rest.length} are notes`}, not ${rest.length === 1 ? 'a failure' : 'failures'}: ${what}.`;
}
const isTx = (t?: string) => !!t && /^0x[0-9a-fA-F]{64}$/.test(t);

/** Runs the five steps; resolves true when an answer with a receipt came back. Never throws. */
export async function runDemoAgent(d: DemoDeps): Promise<boolean> {
  const now = d.now ?? Date.now, model = d.model ?? DEMO_MODEL;
  const q = DEMO_QUESTIONS[((d.question % DEMO_QUESTIONS.length) + DEMO_QUESTIONS.length) % DEMO_QUESTIONS.length];
  const say = (step: StepId, state: StepEvent['state'], text: string, extra: Partial<StepEvent> = {}) => d.emit({ step, state, text, at: now(), ...extra });
  const wallet: Link = { text: 'Wallet on Basescan (testnet)', href: `${EXPLORER}/address/${d.address}` };

  say('wallet', 'run', 'Reading its own test wallet on Base Sepolia');
  const bal = await d.balance().catch(() => undefined);
  if (bal === undefined) { say('wallet', 'fail', 'Could not read the wallet from Base Sepolia, so it stopped before paying.', { links: [wallet] }); return false; }
  if (bal < PACK_UNITS) { say('wallet', 'fail', `Its wallet ${short(d.address)} holds ${usdc(bal)} test USDC, less than one credit pack (0.10), so it stopped. Test USDC comes from a public faucet; the wallet waits for a refill.`, { links: [wallet] }); return false; }
  say('wallet', 'ok', `Its own wallet ${short(d.address)} holds ${usdc(bal)} test USDC on Base Sepolia, a test network: this money has no value.`, { links: [wallet] });

  say('enclave', 'run', `Checking the hardware of ${model} before sending anything`);
  try {
    const v = await d.r0.models.verify(model);
    const pass = v.checks.filter((c) => c.status === 'pass').length, fails = v.checks.filter((c) => c.status === 'fail');
    if (v.state === 'failed' || fails.length) { say('enclave', 'fail', `The enclave check failed (${fails[0]?.label ?? v.summary}), so nothing was sent or paid.`); return false; }
    say('enclave', 'ok', enclaveSentence(v.checks, v.summary));
  } catch (e) { say('enclave', 'fail', `The enclave could not be checked (${plain(e)}), so nothing was sent or paid.`); return false; }

  try { d.takeLive(); } catch { say('pay', 'fail', "Today's live runs are used up, so it stopped before paying. The last run is shown instead."); return false; }
  say('pay', 'run', 'Buying 100 credits for 0.10 test USDC with x402');
  say('ask', 'run', `Encrypting one fixed question to that enclave: "${q}"`);
  const t0 = now();
  let res: Awaited<ReturnType<R0['chat']['completions']['create']>> & { choices: any[] };
  try {
    res = await d.r0.chat.completions.create({ model, messages: [{ role: 'user', content: q }] }) as any;
  } catch (e) {
    const paid = d.bought?.[0];
    if (paid) say('pay', 'ok', `Paid 0.10 test USDC for ${paid.credits} credits with x402.`, isTx(paid.tx) ? { links: [{ text: 'Payment on Basescan (testnet)', href: `${EXPLORER}/tx/${paid.tx}` }] } : {});
    else say('pay', 'fail', `The payment did not go through (${plain(e)}).`);
    say('ask', 'fail', `No answer: ${plain(e)}`); return false;
  }
  const paid = d.bought?.[0];
  if (paid) say('pay', 'ok', `Paid 0.10 test USDC for ${paid.credits} credits with x402.`, isTx(paid.tx) ? { links: [{ text: 'Payment on Basescan (testnet)', href: `${EXPLORER}/tx/${paid.tx}` }] } : {});
  else say('pay', 'ok', 'Used credits it had already bought; no new payment was needed.');
  say('ask', 'ok', `Sent, encrypted on this computer to the checked enclave: "${q}"`);

  const text = String(res.choices[0]?.message?.content ?? '').trim(), rc = res.r0?.receipt;
  if (!text || !rc) { say('answer', 'fail', text ? 'The answer came back without a receipt.' : 'The answer came back empty.'); return false; }
  const answer = text.length > ANSWER_MAX ? text.slice(0, ANSWER_MAX) + '…' : text;
  say('answer', 'ok', `Answered in ${((now() - t0) / 1000).toFixed(1)} s. The enclave signed a receipt (${short(rc.receiptHash)}); r0 records it on Base, usually within a minute.`,
    { answer, receiptHash: rc.receiptHash, links: [{ text: 'How to check a receipt', href: 'https://proof.r0.computer/check' }] });
  return true;
}

/** The program the gateway starts. Environment: R0_DEMO_KEY (wallet, hex), R0_DEMO_QUESTION (number), R0_LIVE_COUNTER
 *  (file of the day's live requests), optional R0_API, R0_RPC_BASE_SEPOLIA, R0_DEMO_MODEL. */
export async function main(env = process.env): Promise<number> {
  const out = (e: StepEvent) => process.stdout.write(JSON.stringify(e) + '\n');
  const key = env.R0_DEMO_KEY ?? '';
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key)) { out({ step: 'wallet', state: 'fail', text: 'The example agent has no wallet set up yet.', at: Date.now() }); return 1; }
  const [{ R0 }, { privateKeyToAccount }, { takeRequest }] = await Promise.all([import('./client.ts'), import('viem/accounts'), import('../../gateway/src/operatorGrant.ts')]);
  const pk = (key.startsWith('0x') ? key : '0x' + key) as `0x${string}`, address = privateKeyToAccount(pk).address;
  const rpc = env.R0_RPC_BASE_SEPOLIA ?? 'https://sepolia.base.org', bought: { credits: number; tx?: string }[] = [];
  const r0 = new R0({ privateKey: pk, api: env.R0_API || undefined, creditsFile: false, rpc, onBuy: (credits, tx) => bought.push({ credits, tx }) });
  const balance = async () => {
    const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: USDC_SEPOLIA, data: '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0') }, 'latest'] }) });
    const j: any = await r.json();
    return typeof j?.result === 'string' && /^0x[0-9a-f]*$/i.test(j.result) ? BigInt(j.result === '0x' ? 0 : j.result) : undefined;
  };
  const counter = env.R0_LIVE_COUNTER, limit = Number(env.R0_LIVE_LIMIT ?? 20);
  const ok = await runDemoAgent({ r0, address, balance, bought, emit: out, model: env.R0_DEMO_MODEL || undefined, question: Number(env.R0_DEMO_QUESTION ?? 0) || 0,
    takeLive: () => { if (counter) takeRequest(counter, Date.now(), limit); } });
  return ok ? 0 : 1;
}

if (process.argv[1]?.endsWith('r0-demo-agent.mjs')) main().then((c) => process.exit(c), () => process.exit(1));
