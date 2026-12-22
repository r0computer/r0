// X3d: one live answer through the PUBLISHED developer client (downloads/r0.mjs), paid with an operator credit, never
// the public free tier.
//   node scripts/bundle-node.mjs tools/live-client.ts dist/tools/live-client.mjs
//   node dist/tools/live-client.mjs --model ID          one live request; checks and saves the receipt
//   node dist/tools/live-client.mjs --model ID --plain  the same without streaming, as in the docs quick start (R0_CLIENT
//                                                       may point at the npm package: node_modules/@r0computer/sdk/<main>)
//   node dist/tools/live-client.mjs --check FILE        checks a saved receipt again, chain included (no live request)
// Refuses beyond OPERATOR_DAILY_LIMIT requests or the day's USD stop (owner decision l). The receipt (it holds this test's text) goes to .data/live-receipts/, mode
// 600, and can be opened at proof.r0.computer/check. Logs one line per request to ~/work/PROGRESS.md, without text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';

const LIMIT = OPERATOR_DAILY_LIMIT, HOME = os.homedir(), env = process.env;
const SECRETS = env.R0_SECRETS ?? path.join(HOME, 'work/.secrets'), DATA = env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md'), CLIENT = env.R0_CLIENT ?? '/var/www/r0-docs/downloads/r0.mjs';
const arg = (k: string) => { const i = process.argv.indexOf('--' + k); return i < 0 ? undefined : process.argv[i + 1]; };
const model = arg('model'), file = arg('check');
if (!model === !file) { console.error('usage: live-client --model ID | --check FILE'); process.exit(2); }

const { R0 } = await import(pathToFileURL(CLIENT).href);
let grant = 0, spent = 0;
const r0 = new R0({ api: env.R0_API, tokens: { left: () => 0, take: async (n: number) => { grant = takeRequest(path.join(DATA, 'operator-grant.json'), Date.now(), LIMIT).requests; spent = n; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')); } } });
const show = (v: any) => { for (const c of v.checks) console.log(`${c.status.padEnd(4)} ${c.label}${c.detail ? `: ${String(c.detail).slice(0, 120)}` : ''}`); return v.checks.filter((c: any) => c.status === 'fail').length; };
if (file) process.exit(show(await r0.receipts.verify(JSON.parse(fs.readFileSync(file, 'utf8')))) ? 1 : 0);

const t0 = Date.now(); let line = '', code = 0;
try {
  // No max_tokens, as in the docs quick start: a thinking model can spend a small limit on reasoning alone (2026-12-22).
  let text = '', thought = 0, first = 0, last: any, fin = '';
  const ask = { model, messages: [{ role: 'user', content: 'Reply with one short sentence: what is a receipt?' }] };
  if (process.argv.includes('--plain')) {
    const res = await r0.chat.completions.create(ask); const m = res.choices[0];
    first = Date.now(); text = m.message.content ?? ''; thought = m.message.reasoning_content?.length ?? 0; fin = m.finish_reason; last = res;
  } else for await (const c of await r0.chat.completions.create({ ...ask, stream: true })) { const d = c.choices[0]?.delta ?? {}; if (d.content) { first ||= Date.now(); text += d.content; } thought += d.reasoning_content?.length ?? 0; fin = c.choices[0]?.finish_reason ?? fin; last = c; }
  const rc = last.r0?.receipt;
  if (!text.trim() || !rc) throw new Error(`${text.trim() ? 'no receipt' : 'empty answer'} (finish ${fin || 'none'}, ${thought} characters of reasoning)`);
  const dir = path.join(DATA, 'live-receipts'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `${rc.receiptHash.slice(2, 14)}.json`); fs.writeFileSync(f, JSON.stringify(rc), { mode: 0o600 });
  const bad = show(await r0.receipts.verify(rc)); if (bad) code = 1;
  console.log(text.trim() + '\n' + f);
  line = `${bad ? `answered, but ${bad} receipt check(s) failed` : 'ok, answer and receipt check out'} (${last.r0.verification.provider}, ${last.r0.verification.state}, ${spent} credit(s), first words after ${((first - t0) / 1000).toFixed(1)} s)`;
} catch (e: any) { code = 1; line = `FAILED: ${String(e?.message ?? e).slice(0, 200)}`; console.error(line); }
if (grant) fs.appendFileSync(PROGRESS, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: live request ${grant}/${LIMIT} today, ${process.argv.includes('--plain') ? 'quick start, no streaming' : 'published client'} (X3d, ${path.basename(path.dirname(CLIENT)) === 'downloads' ? 'downloads/r0.mjs' : CLIENT.replace(/^.*node_modules\//, 'npm ')}): ${model}, ${((Date.now() - t0) / 1000).toFixed(1)} s: ${line}\n`);
process.exit(code);
