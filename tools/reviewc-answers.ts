// REVIEW-C (g): do answers get worse with placeholders? Asks each of the 60 questions in
// packages/app/test/fixtures/shieldReviewC.ts twice to one open Verified model, once as written and once as Shielded
// mode would send it (names swapped for placeholders, the values put back into the answer on this machine), and
// writes both answers to a JSON lines file for reading. Uses operator test credits: before each 10 requests it runs
// tools/operator-credits (--raw --requests 10), which counts them against the operator grant and logs a line in
// PROGRESS.md. The questions are made up and name no real customer.
//   node scripts/bundle-node.mjs tools/operator-credits.ts dist/tools/operator-credits.mjs
//   node scripts/bundle-node.mjs tools/reviewc-answers.ts dist/tools/reviewc-answers.mjs
//   node dist/tools/reviewc-answers.mjs <out.jsonl> [model] [from] [to]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { R0 } from '../packages/cli/src/client.ts';
import { findPersonal, shield, unshield, emptyMap, loadShieldWords } from '../packages/app/src/lib/shield.ts';
import { QUESTIONS } from '../packages/app/test/fixtures/shieldReviewC.ts';

const [out = '/tmp/rc/answers.jsonl', model = 'Qwen/Qwen3.6-35B-A3B-FP8', from = '0', to = String(QUESTIONS.length)] = process.argv.slice(2);
if (QUESTIONS.length !== 60) throw new Error(`expected 60 questions, have ${QUESTIONS.length}`);
await loadShieldWords();
const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).i) : []);
const creditsFile = '/tmp/r0-op/reviewc-credits.json';
let left = 0;
let fresh: string[] | undefined; // new tokens, given to the next request (the client takes them into creditsFile once)
async function refill() {
  execFileSync('node', ['dist/tools/operator-credits.mjs', '--raw', '--requests', '10', '--credits', '12', 'REVIEW-C (g): 60 questions with names, as written and with placeholders'], { stdio: 'inherit' });
  const tokens = fs.readFileSync('/tmp/r0-op/tokens', 'utf8').split('\n').filter(Boolean);
  fs.rmSync('/tmp/r0-op/tokens');
  fresh = tokens;
  left = 10;
}
async function ask(content: string, maxTokens = 1400): Promise<string> {
  if (left <= 0) await refill();
  left--;
  const client = new R0({ creditsFile, credits: fresh ?? true });
  const r = await client.chat.completions.create({ model, messages: [{ role: 'user', content }], max_tokens: maxTokens });
  fresh = undefined;
  return r.choices[0]?.message?.content ?? '';
}
// REDO=1: ask again only the answers that came back empty (the model's hidden reasoning used up max_tokens), with more room
if (process.env.REDO) {
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const r of rows) {
    if (!r.plain.trim()) r.plain = await ask(r.q, 4000);
    if (!r.shielded.trim()) { const sh = await ask(r.sent, 4000); r.raw = sh; r.shielded = unshield(sh, shield(r.q, findPersonal(r.q), emptyMap()).map); }
  }
  fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log('redone', out);
  process.exit(0);
}
for (let i = Number(from); i < Number(to); i++) {
  if (done.has(i)) continue;
  const q = QUESTIONS[i];
  const spans = findPersonal(q);
  const s = shield(q, spans, emptyMap());
  if (process.env.DRY) { console.log(`${i}: ${s.text}`); continue; }
  const plain = await ask(q);
  const sh = await ask(s.text);
  fs.appendFileSync(out, JSON.stringify({ i, q, sent: s.text, hidden: spans.map((x) => x.text), plain, shielded: unshield(sh, s.map), raw: sh }) + '\n');
  console.log(`${i}: ${s.text}`);
}
console.log('done', out);
