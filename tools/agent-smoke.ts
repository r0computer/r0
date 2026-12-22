// W6 operator live smoke (runs on the server only): one call to the agent endpoint (`r0 serve` handler, in process),
// paid with tokens minted from the operator grant (P1e), never the public free tier. Checks the OpenAI-shaped answer
// and that its receipt verifies. Counts against OPERATOR_DAILY_LIMIT; appends one line (model, result; no question or
// answer text) to ~/work/PROGRESS.md.
//   node scripts/bundle-node.mjs tools/agent-smoke.ts dist/tools/agent-smoke.mjs && node dist/tools/agent-smoke.mjs [--model ID]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';
import { agentHandler } from '../packages/cli/src/agent.ts';
import { DEFAULT_API } from '../packages/cli/src/sdk.ts';
import { verifyReceipt } from '../packages/attest/src/receiptCheck.ts';
const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const i = process.argv.indexOf('--model');
const model = i > 0 ? process.argv[i + 1] : '';
const g = takeRequest(path.join(DATA, 'operator-grant.json'));
const t0 = Date.now();
let line: string, ok = false;
try {
  const h = agentHandler({ tokens: { left: () => 0, take: async (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')) } });
  const r = await h(new Request('http://127.0.0.1/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 60, messages: [{ role: 'system', content: 'Answer in one short sentence.' }, { role: 'user', content: 'What is 2 + 2?' }] }) }));
  const j: any = await r.json();
  if (r.status !== 200) throw new Error(`status ${r.status}: ${j.error?.message ?? ''}`.slice(0, 200));
  const rc = await verifyReceipt(j.r0.receipt, { api: DEFAULT_API });
  const bad = rc.checks.filter((c) => c.status === 'fail').map((c) => c.id);
  ok = !!j.choices?.[0]?.message?.content && bad.length === 0;
  line = `${j.model}: ${ok ? 'answer decrypted, OpenAI shape ok, receipt verifies' : `problem: ${bad.join(',') || 'empty answer'}`} (state ${j.r0.verification.state})`;
} catch (e: any) { line = `${model || 'default model'}: failed: ${e.message}`; }
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live smoke (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today): W6 agent endpoint (r0 serve handler) through r0 (${DEFAULT_API}), ${Math.round((Date.now() - t0) / 100) / 10} s: ${line}\n`);
console.log(line);
process.exit(ok ? 0 : 1);
