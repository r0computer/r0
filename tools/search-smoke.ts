// U-websearch live smoke (runs on the server only): one message with web search, exactly as the app sends it (key log
// and enclave checked by the SDK's own functions, body sealed to the attested key by sealedChat, through the relay),
// paid with operator credits (base + search part), never the public free tier. Production keeps search off until this
// passes, so it runs against a temporary local gateway with R0_WEB_SEARCH=1 and its own copy of the data folder.
//   node scripts/bundle-node.mjs tools/search-smoke.ts dist/tools/search-smoke.mjs
//   node dist/tools/search-smoke.mjs --api http://127.0.0.1:PORT/api --model ID --spent DATA/spent.txt --expect search|none "question"
// --spent: the temporary gateway's spent-token file; the net change must be the base credits, plus the search part
// only when a search ran (the gateway releases it when the provider's usage line counts 0 searches).
// Counts one live request against the operator grant (OPERATOR_DAILY_LIMIT requests and the USD stop per day); logs one line to ~/work/PROGRESS.md (no question or
// answer text, only the counts and the words that left the enclave for the search company).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { takeRequest, mintTokens, OPERATOR_MAX_TOKENS } from '../packages/gateway/src/operatorGrant.ts';
import { config, verifyEnclave, verifyKeyLog, relayOpts } from '../packages/cli/src/sdk.ts';
import { sealedChat } from '../packages/attest/src/sealedChat.ts';
import { creditsFor } from '../packages/attest/src/client.ts';
import { b64urlDecode } from '../packages/attest/src/bytes.ts';

const HOME = os.homedir(), env = process.env;
const SECRETS = env.R0_SECRETS ?? path.join(HOME, 'work/.secrets'), DATA = env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const api = flag('api'), model = flag('model'), spentFile = flag('spent'), expect = flag('expect');
const question = argv.join(' ').trim();
if (!api || !model || !spentFile || !question || (expect !== 'search' && expect !== 'none')) {
  console.error('usage: search-smoke --api URL --model ID --spent FILE --expect search|none "question"'); process.exit(2);
}
// net spent ids in the gateway's file (a line "-id" gives one back)
const spentIds = () => { const s = new Set<string>(); for (const l of (fs.existsSync(spentFile) ? fs.readFileSync(spentFile, 'utf8') : '').split('\n')) { if (l.startsWith('-')) s.delete(l.slice(1)); else if (l) s.add(l); } return s; };
// a token's id as the gateway computes it: sha256 of the nonce (bytes 2..34 of the serialized token)
const idOf = (t: string) => createHash('sha256').update(b64urlDecode(t).slice(2, 34)).digest('hex');

const o = { api };
const t0 = Date.now(); let line = '', code = 0, grant = 0;
try {
  const c = await config(o);
  const m = (c.models ?? []).find((x: any) => x.id === model);
  if (!m) throw new Error('model not offered by this gateway');
  if (!m.webSearch) throw new Error('this gateway offers no web search for the model (R0_WEB_SEARCH=1?)');
  const kl = await verifyKeyLog({ ...o, config: c });
  const v = await verifyEnclave({ ...o, model });
  // R0_SMOKE_DEMO=1: dry run against a demo stack, whose simulated enclave reports 'demo'
  // what the app sends without strict mode: verified, or degraded (a check only warned); a dry run also takes 'demo'
  if (!(v.state === 'verified' || v.state === 'degraded' || (env.R0_SMOKE_DEMO === '1' && v.state === 'demo')) || !kl.ok || !v.identity?.e2eeKey) throw new Error(`checks did not pass (${v.state}, key log ${kl.ok}); nothing was sent`);
  let base = 0, tokens: string[] = [];
  const credits = async (bytes: number) => {
    base = creditsFor(m.credits ?? 1, bytes, m.creditsPer64k);
    grant = takeRequest(path.join(DATA, 'operator-grant.json')).requests;
    return (tokens = await mintTokens(path.join(SECRETS, 'issuer-key.json'), base + m.webSearch, path.join(DATA, 'operator-grant.json')));
  };
  const before = spentIds();
  let text = '', reasoning = '', use: any, finish: any;
  for await (const ev of sealedChat(relayOpts(o, c), { model, providerModel: model.slice(model.indexOf('/') + 1), e2eeKey: v.identity.e2eeKey, kem: v.identity.e2eeKem ?? 'xwing',
    host: v.identity.host ?? '', messages: [{ role: 'user', content: question }], credits, maxTokens: OPERATOR_MAX_TOKENS, search: true })) {
    text += ev.delta ?? ''; reasoning += ev.reasoning ?? ''; if (ev.search) use = ev.search; if (ev.finish) finish = ev.finish;
  }
  await new Promise((r) => setTimeout(r, 2000)); // the gateway gives the search part back when the usage line has arrived
  const after = spentIds(), mine = tokens.map(idOf), net = mine.filter((id) => after.has(id) && !before.has(id)).length;
  const q = use?.queries ?? [], src = use?.sources ?? [], searched = q.length > 0 || (use?.more ?? 0) > 0;
  console.log(`answer (${text.length} chars, ${reasoning.length} of reasoning): ${text.trim().slice(0, 300)}`);
  console.log(`searches: ${q.length}${use?.more ? ` (+${use.more})` : ''}; words sent: ${q.map((x: any) => JSON.stringify(x.sent ?? x.asked)).join(', ') || '-'}`);
  for (const s of src.slice(0, 8)) console.log(`source: ${s.title} <${s.url}>`);
  console.log(`credits: base ${base} + search ${m.webSearch}; still spent after the answer: ${net}`);
  const problems = [
    !text.trim() && 'empty answer',
    expect === 'search' && !searched && 'no search although one was needed',
    expect === 'search' && searched && !src.length && 'searched, but no sources',
    expect === 'none' && searched && 'searched although none was needed',
    net !== base + (searched ? m.webSearch : 0) && `spent ${net}, expected ${base + (searched ? m.webSearch : 0)}`,
  ].filter(Boolean);
  if (problems.length) { code = 1; line = `FAILED: ${problems.join('; ')}`; } else line = 'ok';
  line += ` (${v.state}; expect ${expect}; ${q.length} search(es), ${src.length} source(s), words sent: ${q.map((x: any) => JSON.stringify(x.sent ?? x.asked)).join(', ').slice(0, 120) || '-'}; credits kept spent ${net} of ${base}+${m.webSearch}; finish ${finish ? 'yes' : 'no'})`;
} catch (e: any) { code = 1; line = `FAILED: ${String(e?.message ?? e).slice(0, 200)}`; }
console.log(line);
if (grant) fs.appendFileSync(PROGRESS, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: live request ${grant}/20 today, web search smoke (U-websearch, temporary local gateway with search on): ${model}, ${((Date.now() - t0) / 1000).toFixed(1)} s: ${line}\n`);
process.exit(code);
