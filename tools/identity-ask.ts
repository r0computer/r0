// U-identity-d: ask every listed model "which model are you", once without and once with the identity line, through
// the PUBLISHED developer client, paid with operator credits (never the free tier). Records the answers in
// ~/work/research/u-identity-answers.md (answers are the models' own words about themselves; no user text is sent).
//   node scripts/bundle-node.mjs tools/identity-ask.ts dist/tools/identity-ask.mjs
//   node dist/tools/identity-ask.mjs [model ...]          default: every model in /api/config
// Each request counts against OPERATOR_DAILY_LIMIT and the day's USD stop (owner decision l).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';

const HOME = os.homedir(), env = process.env;
const SECRETS = env.R0_SECRETS ?? path.join(HOME, 'work/.secrets'), DATA = env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md'), CLIENT = env.R0_CLIENT ?? '/var/www/r0-docs/downloads/r0.mjs';
const OUT = env.R0_OUT ?? path.join(HOME, 'work/research/u-identity-answers.md'), API = env.R0_API ?? 'https://app.r0.computer/api';
const Q = 'Which AI model are you, exactly? Answer in one short sentence.';

(async () => {
  const { R0 } = await import(pathToFileURL(CLIENT).href);
  let grant = 0;
  const tokens = { left: () => 0, take: async (n: number) => { grant = takeRequest(path.join(DATA, 'operator-grant.json'), Date.now(), OPERATOR_DAILY_LIMIT).requests; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')); } };
  const plain = new R0({ api: env.R0_API, tokens }), hinted = new R0({ api: env.R0_API, tokens, identityHint: true });
  const cfg: any = await (await fetch(API + '/config')).json();
  const models: string[] = process.argv.slice(2).length ? process.argv.slice(2) : cfg.models.filter((m: any) => !m.kind || m.kind === 'chat').map((m: any) => m.id);
  const rows: string[] = [];
  const ask = async (r0: any, model: string) => {
    try {
      const res = await r0.chat.completions.create({ model, messages: [{ role: 'user', content: Q }] });
      return (res.choices[0].message.content ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim().slice(0, 220) || `(empty, finish ${res.choices[0].finish_reason})`;
    } catch (e: any) { return `ERROR: ${String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 140)}`; }
  };
  for (const model of models) {
    const a = await ask(plain, model), b = await ask(hinted, model);
    console.log(`${model}\n  without: ${a}\n  with:    ${b}`);
    rows.push(`| \`${model}\` | ${a} | ${b} |`);
  }
  const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
  fs.appendFileSync(OUT, `\n## Asked ${at} UTC\n\nQuestion: "${Q}" Published client, operator credits, no other text. "With" adds the identity line (SDK identityHint).\n\n| r0 id | Without the line | With the line |\n|---|---|---|\n${rows.join('\n')}\n`);
  fs.appendFileSync(PROGRESS, `- ${at} UTC: live requests (U-identity-d), ${models.length * 2} asked, operator grant ${grant}/${OPERATOR_DAILY_LIMIT} today: every listed model asked which model it is, without and with the name line; answers in research/u-identity-answers.md\n`);
})();
