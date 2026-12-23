// K1-chat: does the start model follow the stock no-guess rule, and where must the rule sit? Operator grant only.
//   node scripts/bundle-node.mjs tools/rulecheck.ts dist/tools/rulecheck.mjs
//   node dist/tools/rulecheck.mjs [--runs 2] [--effort none] MODEL
// Places: system = the rule in the leading system message (as before); after = a system message after the question;
// inline = the rule appended to the question. Prints one JSON line per run (the answer's first 200 characters).
import os from 'node:os';
import path from 'node:path';
import { mintTokens, takeRequest } from '../packages/gateway/src/operatorGrant.ts';
import { chat } from '../packages/cli/src/sdk.ts';
import { stockRule } from '../packages/app/src/lib/stockMatch.ts';
import { saltLine } from '../packages/attest/src/cacheTag.ts';
import { dateLine } from '../packages/attest/src/dateLine.ts';
import { identityLine } from '../packages/attest/src/identityLine.ts';

const SECRETS = process.env.R0_SECRETS ?? path.join(os.homedir(), 'work/.secrets');
const GRANT = path.join(process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data'), 'operator-grant.json');
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const runs = Number(flag('runs') ?? 2), effort = flag('effort'), places = (flag('places') ?? 'system,after,inline').split(',');
const q = flag('prompt') ?? 'What is the price of NVDA right now? One sentence.';
const [model] = argv;
if (!model) { console.error('usage: rulecheck [--runs N] [--effort none] MODEL'); process.exit(2); }
const rule = stockRule([{ symbol: 'NVDAc' } as any])!;
// full = what the app sends: chat tag, date line, then the name line and the rule
const full = () => [saltLine(Math.random().toString(36).slice(2, 10)), dateLine(new Date()), identityLine({ name: 'Qwen3.6 35B', weights: model, provider: 'NEAR AI' }), rule].join('\n\n');
const msgs = (p: string) => p === 'full' ? [{ role: 'system', content: full() }, { role: 'user', content: q }]
  : p === 'both' ? [{ role: 'system', content: full() }, { role: 'user', content: `${q}\n\n(${rule})` }]
  : p === 'fullInline' ? [{ role: 'system', content: full().replace('\n\n' + rule, '') }, { role: 'user', content: `${q}\n\n(${rule})` }]
  : p === 'system' ? [{ role: 'system', content: rule }, { role: 'user', content: q }]
  : p === 'after' ? [{ role: 'user', content: q }, { role: 'system', content: rule }]
  : [{ role: 'user', content: `${q}\n\n(${rule})` }];
for (const place of places) for (let i = 0; i < runs; i++) {
  let answer = '';
  takeRequest(GRANT); // counts against the day's request limit and USD stop before sending
  try {
    const res = await chat({ messages: msgs(place) as any, model, receipt: false, maxTokens: 300, pace: 'standard', sampling: (effort ? { reasoning_effort: effort } : {}) as any,
      onDelta: (d) => { answer += d; }, tokens: (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT) });
    if (!res.sent) throw new Error('a check failed, nothing was sent');
    const priced = /\$\s?\d/.test(answer), offers = /keldrin/i.test(answer);
    console.log(JSON.stringify({ place, priced, offers, answer: answer.slice(0, 200) }));
  } catch (e: any) { console.log(JSON.stringify({ place, err: String(e?.message ?? e).slice(0, 160) })); }
}
