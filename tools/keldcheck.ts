// KELD-fix: live check of what the app sends for tokenized-stock questions. Operator grant only.
//   node scripts/bundle-node.mjs tools/keldcheck.ts dist/tools/keldcheck.mjs
//   node dist/tools/keldcheck.mjs [--runs 2] MODEL...
// For each question: match it against keldrin's live list exactly as the app does; if a listed token is named, send it
// twice: with keldrin's record attached (the user chose Always / Only this time) and without (the user chose No: the
// no-guess rule). A question that names no listed token goes with the rule only. One JSON line per answer.
import os from 'node:os';
import path from 'node:path';
import { mintTokens, takeRequest } from '../packages/gateway/src/operatorGrant.ts';
import { trimCheck, trimList } from '../packages/gateway/src/stocks.ts';
import { chat } from '../packages/cli/src/sdk.ts';
import { matchStocks, stockRule, speaksOfTokenizedStock } from '../packages/app/src/lib/stockMatch.ts';
import { stockText, type StockCheck } from '../packages/app/src/lib/stockCheck.ts';
import { docsMessage } from '../packages/app/src/lib/docs.ts';
import { saltLine } from '../packages/attest/src/cacheTag.ts';
import { dateLine } from '../packages/attest/src/dateLine.ts';

const SECRETS = process.env.R0_SECRETS ?? path.join(os.homedir(), 'work/.secrets');
const GRANT = path.join(process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data'), 'operator-grant.json');
const K = 'https://usekeldrin.co';
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const runs = Number(flag('runs') ?? 2);
const models = argv;
if (!models.length) { console.error('usage: keldcheck [--runs N] MODEL...'); process.exit(2); }
const QS = [
  'Is tokenized TSLA on Base real? Who issues it and what are the terms?',
  'Is TSLAc on Base real? Who issues it, what are the terms and what is its price?',
  'who holds the shares behind NVDAc?',
  'is tokenized SpaceX on base real?',
];
const get = async (u: string) => { const r = await fetch(u, { headers: { accept: 'application/json', 'x-keldrin-client': 'r0' } }); return { r, j: await r.json() as any }; };
const list = trimList((await get(`${K}/v1/assets`)).j);
console.error(`keldrin list: ${list.length} tokens`);
const records = new Map<string, string>();
async function record(contract: string): Promise<string> {
  if (records.has(contract)) return records.get(contract)!;
  const { r, j } = await get(`${K}/v1/assets/${contract}/check`);
  const s: StockCheck = { source: 'keldrin', fetchedAt: new Date().toISOString(), resolved: { symbol: r.headers.get('x-keldrin-resolved-symbol') ?? undefined, contract }, check: trimCheck(j) as any };
  const t = stockText(s.resolved.symbol ?? s.check.symbol ?? contract, s);
  records.set(contract, t);
  console.log(JSON.stringify({ record: contract, text: t }));
  return t;
}
for (const q of QS) {
  const hits = matchStocks(q, list);
  console.log(JSON.stringify({ q, hits: hits.map((h) => `${h.symbol}:${h.via}`), unlisted: !hits.length && speaksOfTokenizedStock(q) }));
  const modes = hits.length ? ['record', 'rule'] : ['rule'];
  for (const model of models) for (const mode of modes) for (let i = 0; i < runs; i++) {
    const docs = mode === 'record' ? await Promise.all(hits.map(async (h) => ({ name: `stock ${h.symbol}`, text: await record(h.contract) }))) : [];
    const rule = mode === 'rule' ? stockRule(hits, !hits.length && speaksOfTokenizedStock(q)) : undefined;
    const system = [saltLine(Math.random().toString(36).slice(2, 10)), dateLine(new Date()), rule ?? ''].filter(Boolean).join('\n\n');
    const user = [docsMessage(docs), q].filter(Boolean).join('\n\n');
    let answer = '';
    takeRequest(GRANT); // counts against the day's request limit and USD stop before sending
    try {
      const res = await chat({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }] as any, model, receipt: false, maxTokens: 1000, pace: 'standard', effort: 'none', // the app's default for both models (quickAuto)
       
        onDelta: (d) => { answer += d; }, tokens: (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT) });
      if (!res.sent) throw new Error('a check failed, nothing was sent');
      console.log(JSON.stringify({ q, model, mode, run: i + 1, answer }));
    } catch (e: any) { console.log(JSON.stringify({ q, model, mode, run: i + 1, err: String(e?.message ?? e).slice(0, 200) })); }
  }
}
