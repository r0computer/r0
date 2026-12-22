// U-toolslive: one JSON answer at each provider (NEAR, Tinfoil, Chutes) and one Stop at NEAR, live through r0 with the
// operator grant. Tool calls per model were checked by tools/tools-check.ts (OC1).
//   node scripts/bundle-node.mjs tools/toolslive.ts dist/tools/toolslive.mjs && node dist/tools/toolslive.mjs
// The Stop: a streamed answer is cancelled after its first text; the gateway's log must then show no chat_done for it
// (look in `pm2 logs r0-gateway` at the time printed).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD } from '../packages/gateway/src/operatorGrant.ts';
import { chat } from '../packages/cli/src/sdk.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const GRANT = path.join(DATA, 'operator-grant.json');
const tokens = async (n: number) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT);
const lines: string[] = [];

for (const model of ['Qwen/Qwen3.6-35B-A3B-FP8', 'tinfoil/gpt-oss-120b', 'chutes/Qwen/Qwen3.8-27B-TEE']) {
  takeRequest(GRANT);
  const t0 = Date.now();
  try {
    const r = await chat({ model, messages: [{ role: 'user', content: 'Give the three primary colours as JSON: {"colours": [..]}. Only the JSON.' }], sampling: { response_format: { type: 'json_object' } } as any, maxTokens: 1000, receipt: false, tokens });
    let ok = false; try { ok = Array.isArray(JSON.parse(r.answer).colours); } catch { /* not JSON */ }
    lines.push(`${model} JSON ${r.sent ? (ok ? 'valid' : 'NOT valid') : 'not sent'} (${Math.round((Date.now() - t0) / 100) / 10} s)`);
  } catch (e: any) { lines.push(`${model} JSON error: ${String(e?.message ?? e).slice(0, 100)}`); }
  console.log(lines.at(-1));
}

takeRequest(GRANT);
const ac = new AbortController();
const at = new Date().toISOString();
let got = '';
try {
  await chat({ model: 'Qwen/Qwen3.6-35B-A3B-FP8', question: 'Count slowly from 1 to 300, one number per line.', maxTokens: 1000, receipt: false, tokens, signal: ac.signal, onDelta: (t) => { got += t; if (got.length > 20) ac.abort(); } });
  lines.push('Stop at NEAR: the answer ended before the stop');
} catch (e: any) { lines.push(`Stop at NEAR at ${at}: cancelled after ${got.length} characters (${String(e?.name ?? e)})`); }
console.log(lines.at(-1));
const g = readGrant(GRANT);
fs.appendFileSync(PROGRESS, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: live U-toolslive (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, about ${g.usd.toFixed(3)} of ${OPERATOR_DAILY_USD} USD): ${lines.join('; ')}\n`);
