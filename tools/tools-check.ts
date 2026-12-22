// OC1: which Verified models really call tools, as a coding agent needs. Per model, two live requests through r0 (the
// same path as `r0 serve`), paid with the operator grant: (1) a task that needs the read_file tool: the answer must be
// one call of read_file with JSON arguments naming the file; (2) the tool's result goes back: the answer must use it.
//   node scripts/bundle-node.mjs tools/tools-check.ts dist/tools/tools-check.mjs
//   node dist/tools/tools-check.mjs [MODEL ...]          (default: every listed model)
// Counts against OPERATOR_DAILY_LIMIT and the USD stop; stops early when they are reached. Writes a JSON summary to
// .data/tools-check.json and one line per run (no text) to ~/work/PROGRESS.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD } from '../packages/gateway/src/operatorGrant.ts';
import { chat, DEFAULT_API } from '../packages/cli/src/sdk.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const GRANT = path.join(DATA, 'operator-grant.json');

const TOOLS = [
  { type: 'function', function: { name: 'read_file', description: 'Read a text file of the project and return its content.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'path relative to the project root' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'list_files', description: 'List the files of a folder of the project.', parameters: { type: 'object', properties: { folder: { type: 'string' } }, required: ['folder'] } } },
];
const TASK = 'You are a coding agent. Use the tools. What does the first line of src/version.txt say? Read the file, then answer in one short sentence.';
const FILE = 'release 7.4.1-kestrel\n';

async function one(model: string) {
  const tokens = async (n: number) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT);
  const out: { model: string; call: boolean; args: boolean; used: boolean; detail: string; ms: number } = { model, call: false, args: false, used: false, detail: '', ms: 0 };
  const t0 = Date.now();
  takeRequest(GRANT);
  const a = await chat({ model, messages: [{ role: 'user', content: TASK }], sampling: { tools: TOOLS, tool_choice: 'auto' } as any, maxTokens: 1000, receipt: false, tokens });
  if (!a.sent) { out.detail = 'not sent: a check failed'; return out; }
  const c = a.toolCalls[0] as any;
  out.call = a.toolCalls.length >= 1 && c?.function?.name === 'read_file';
  let args: any; try { args = JSON.parse(c?.function?.arguments ?? ''); } catch { /* not JSON */ }
  out.args = out.call && typeof args?.path === 'string' && /version\.txt$/.test(args.path);
  if (!out.call) { out.detail = a.toolCalls.length ? `called ${c?.function?.name}` : `no tool call (${a.cut ? 'cut at the length limit' : 'answered in text'})`; out.ms = Date.now() - t0; return out; }
  if (!out.args) { out.detail = 'arguments were not JSON with the path'; out.ms = Date.now() - t0; return out; }
  takeRequest(GRANT);
  const b = await chat({ model, messages: [{ role: 'user', content: TASK }, { role: 'assistant', content: a.answer ?? '', tool_calls: a.toolCalls as any }, { role: 'tool', tool_call_id: c.id, content: FILE }] as any, sampling: { tools: TOOLS, tool_choice: 'auto' } as any, maxTokens: 1000, receipt: false, tokens });
  out.used = b.sent && /7\.4\.1|kestrel/i.test(b.answer);
  out.detail = out.used ? 'ok' : b.sent ? (b.toolCalls.length ? 'called a tool again instead of answering' : b.cut ? 'cut at the length limit' : 'answer did not use the result') : 'not sent: a check failed';
  out.ms = Date.now() - t0;
  return out;
}

let models = process.argv.slice(2);
if (!models.length) models = ((await (await fetch(`${DEFAULT_API}/config`)).json()) as any).models.map((m: any) => m.id);
const results: Awaited<ReturnType<typeof one>>[] = [];
for (const m of models) {
  const g = readGrant(GRANT);
  if (g.requests + 2 > OPERATOR_DAILY_LIMIT || g.usd >= OPERATOR_DAILY_USD) { console.log(`stopping: grant ${g.requests}/${OPERATOR_DAILY_LIMIT}, ${g.usd.toFixed(3)} USD`); break; }
  let r;
  try { r = await one(m); } catch (e: any) { r = { model: m, call: false, args: false, used: false, detail: `error: ${String(e?.message ?? e).slice(0, 120)}`, ms: 0 }; }
  results.push(r);
  console.log(`${r.used ? 'WORKS' : 'no   '} ${m}: ${r.detail} (${Math.round(r.ms / 100) / 10} s)`);
}
const prev = fs.existsSync(path.join(DATA, 'tools-check.json')) ? JSON.parse(fs.readFileSync(path.join(DATA, 'tools-check.json'), 'utf8')) : {};
for (const r of results) prev[r.model] = { ...r, at: new Date().toISOString() };
fs.writeFileSync(path.join(DATA, 'tools-check.json'), JSON.stringify(prev, null, 2));
const g = readGrant(GRANT);
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live tool-call check OC1 (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, about ${g.usd.toFixed(3)} of ${OPERATOR_DAILY_USD} USD): ${results.filter((r) => r.used).length} of ${results.length} models called read_file with JSON arguments and used the result: ${results.map((r) => `${r.model} ${r.used ? 'ok' : r.detail}`).join('; ')}\n`);
