// BOX-page: the example trading agent behind agents.r0.computer/blackbox. An ordinary program using the SDK with the
// example agent's own Base Sepolia test wallet (the same wallet as demoAgent.ts): it gives ONE fixed market moment
// (boxMoments.ts, picked by number) to a Verified model and prints the answer with its full receipt.
// The SDK checks the enclave before anything is sent. No visitor text ever reaches it: the gateway starts it with a
// moment number, nothing else. Output: one JSON line, read by gateway/src/boxDemo.ts. The wallet key is never printed.
import type { R0 } from './client.ts';
import { BOX_MOMENTS, BOX_SYSTEM, boxQuestion } from './boxMoments.ts';
import { plain } from './demoAgent.ts';

export const BOX_MODEL = 'Qwen/Qwen3.6-35B-A3B-FP8';
export const BOX_MAX_TOKENS = 200;

export type BoxOut = { ok: true; receipt: unknown; ms: number } | { ok: false; why: string };

export interface BoxDeps { r0: Pick<R0, 'chat'>; moment: number; model?: string; takeLive: () => void; now?: () => number }

/** One decision; never throws. */
export async function runBoxAgent(d: BoxDeps): Promise<BoxOut> {
  const now = d.now ?? Date.now, m = BOX_MOMENTS[d.moment];
  if (!m) return { ok: false, why: 'There is no such moment.' };
  try { d.takeLive(); } catch { return { ok: false, why: "Today's live runs are used up." }; }
  const t0 = now();
  try {
    const res: any = await d.r0.chat.completions.create({
      model: d.model ?? BOX_MODEL, max_tokens: BOX_MAX_TOKENS, reasoning_effort: 'none', temperature: 0,
      messages: [{ role: 'system', content: BOX_SYSTEM }, { role: 'user', content: boxQuestion(m) }],
    } as any);
    const text = String(res.choices?.[0]?.message?.content ?? '').trim(), rc = res.r0?.receipt;
    if (!text) return { ok: false, why: 'The answer came back empty.' };
    if (!rc?.salt || !rc?.content) return { ok: false, why: 'The answer came back without a full receipt.' };
    return { ok: true, receipt: rc, ms: now() - t0 };
  } catch (e) { return { ok: false, why: `No answer: ${plain(e)}` }; }
}

/** The program the gateway starts. Environment: R0_DEMO_KEY (wallet, hex), R0_BOX_MOMENT (number), R0_LIVE_COUNTER
 *  (file of the day's live requests), R0_LIVE_LIMIT, optional R0_API, R0_RPC_BASE_SEPOLIA, R0_DEMO_MODEL. */
export async function main(env = process.env): Promise<number> {
  const out = (o: BoxOut) => process.stdout.write(JSON.stringify(o) + '\n');
  const key = env.R0_DEMO_KEY ?? '';
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key)) { out({ ok: false, why: 'The example agent has no wallet set up yet.' }); return 1; }
  const [{ R0 }, { takeRequest }] = await Promise.all([import('./client.ts'), import('../../gateway/src/operatorGrant.ts')]);
  const pk = (key.startsWith('0x') ? key : '0x' + key) as `0x${string}`;
  const r0 = new R0({ privateKey: pk, api: env.R0_API || undefined, creditsFile: false, rpc: env.R0_RPC_BASE_SEPOLIA ?? 'https://sepolia.base.org' });
  const counter = env.R0_LIVE_COUNTER, limit = Number(env.R0_LIVE_LIMIT) || 40;
  const res = await runBoxAgent({ r0, moment: Number(env.R0_BOX_MOMENT ?? -1), model: env.R0_DEMO_MODEL || undefined,
    takeLive: () => { if (counter) takeRequest(counter, Date.now(), limit); } });
  out(res);
  return res.ok ? 0 : 1;
}

if (process.argv[1]?.endsWith('r0-box-agent.mjs')) main().then((c) => process.exit(c), () => process.exit(1));
