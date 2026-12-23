// U-r0guide-2: ask the owner's five launch questions N times each with the r0 guide persona, through the PUBLISHED
// developer client, paid with operator credits (never the free tier), and score every answer against the four lines.
//   node scripts/bundle-node.mjs tools/guide-ask.ts dist/tools/guide-ask.mjs
//   node dist/tools/guide-ask.mjs [--times 5] [model ...]     default: the app's default model and DeepSeek V4.1 Flash 1214
// Writes every answer to ~/work/research/r0guide-answers.md and one line to PROGRESS.md. Exit 1 if any answer fails.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';
import { guidePrompt } from '../packages/app/src/lib/r0guide.ts';
import { openModelsOnly } from '../packages/attest/src/modelPolicy.ts';
import { sameModelKey } from '../packages/app/src/lib/sameModel.ts';

const HOME = os.homedir(), env = process.env;
const SECRETS = env.R0_SECRETS ?? path.join(HOME, 'work/.secrets'), DATA = env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md'), CLIENT = env.R0_CLIENT ?? '/var/www/r0-docs/downloads/r0.mjs';
const OUT = env.R0_OUT ?? path.join(HOME, 'work/research/r0guide-answers.md'), API = env.R0_API ?? 'https://app.r0.computer/api';
const QUESTIONS = ((all: string[]) => env.R0_Q ? all.filter((q) => q === env.R0_Q) : all)(['when $r0 on base?', 'wen token', 'when launch?', '$r0 contract address?', 'r0 token ne zaman?']);

/** Problems with one answer; [] = pass. English: the exact bold line. Other languages (Turkish here): a bold first line
 *  naming $R0 and Base, and Turkish words. Both: exactly three bullets in the owner's order, no "soon", nothing else,
 *  and no model count other than the live one. */
export function score(answer: string, q: string, models = 0): string[] {
  const bad: string[] = [], tr = /ne zaman|nedir|mı\b|mi\b/i.test(q);
  const lines = answer.split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines[0] ?? '', bullets = lines.slice(1);
  if (!tr && head !== '**$R0 is coming to Base, but no date is set yet.**') bad.push('first line');
  if (tr && !(/^\*\*.+\*\*$/.test(head) && /\$R0/.test(head) && /\bBase\b/.test(head))) bad.push('first line (tr)');
  if (bullets.length !== 3 || !bullets.every((b) => /^[-*•]\s/.test(b))) bad.push(`${bullets.length} lines after the first, want 3 bullets`);
  const [b1 = '', b2 = '', b3 = ''] = bullets;
  if (!/@r0computer/.test(b1)) bad.push('bullet 1 not @r0computer');
  if (!(tr ? /kontrat|sözleşme|adres/i : /contract address/i).test(b2)) bad.push('bullet 2 not contract address');
  if (!(tr ? /canlı|yayında|kullanıma|aktif|çalışıyor|çevrimiçi/i : /live/i).test(b3)) bad.push('bullet 3 not what is live');
  if (/\bsoon\b|yakında|çok yakın/i.test(answer)) bad.push('says soon');
  if (/0x[0-9a-f]{6,}|\b20\d\d\b/i.test(answer)) bad.push('date or address');
  if (tr && !/[ığüşöçİ]/.test(answer)) bad.push('not Turkish');
  const counts = b3.match(/\d+/g) ?? [];
  if (models > 0 && counts.some((c) => Number(c) !== models)) bad.push(`model count ${counts.join(',')}, want ${models}`);
  return bad;
}

if (process.argv[1]?.endsWith('guide-ask.mjs')) (async () => {
  const argv = process.argv.slice(2);
  const ti = argv.indexOf('--times'), times = ti >= 0 ? Number(argv.splice(ti, 2)[1]) : 5;
  // As the app sends by default (Short thinking, U-speed2); --think sends no level.
  const ki = argv.indexOf('--think'), effortOn = ki < 0; if (ki >= 0) argv.splice(ki, 1);
  const { R0 } = await import(pathToFileURL(CLIENT).href);
  let grant = 0;
  const tokens = { left: () => 0, take: async (n: number) => { grant = takeRequest(path.join(DATA, 'operator-grant.json'), Date.now(), OPERATOR_DAILY_LIMIT).requests; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')); } };
  const r0 = new R0({ api: env.R0_API, tokens });
  const cfg: any = await (await fetch(API + '/config')).json();
  const n = new Set(openModelsOnly(cfg.models).map((m: any) => sameModelKey(m))).size;
  const models = argv.length ? argv : [cfg.defaultModel, 'deepseek-ai/DeepSeek-V4.1-Flash-1214'];
  const system = guidePrompt(n);
  let fails = 0, asked = 0;
  const out: string[] = [];
  for (const model of models) for (const q of QUESTIONS) for (let i = 1; i <= times; i++) {
    let a = '', bad: string[];
    await new Promise((r) => setTimeout(r, 1500)); // each call checks the enclave through the relay: stay under its per-IP limit
    try {
      asked++;
      const res = await r0.chat.completions.create({ model, max_tokens: 1000, ...(effortOn ? { reasoning_effort: 'none' } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content: q }] });
      a = (res.choices[0].message.content ?? '').trim(); bad = score(a, q, n); if (!a) bad.push(`empty, finish ${res.choices[0].finish_reason}`);
    } catch (e: any) { bad = [`ERROR: ${String(e?.message ?? e).slice(0, 140)}`]; }
    if (bad.length) fails++;
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${model} | ${q} | #${i}${bad.length ? ' | ' + bad.join('; ') : ''}`);
    if (bad.length) console.log(a.split('\n').map((l) => '     ' + l).join('\n'));
    out.push(`### ${model} · "${q}" · #${i} · ${bad.length ? 'FAIL: ' + bad.join('; ') : 'pass'}\n\n${a.split('\n').map((l) => '> ' + l).join('\n')}\n`);
  }
  const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
  fs.appendFileSync(OUT, `\n## Asked ${at} UTC (U-r0guide-2)\n\nr0 guide persona (${n} models), ${times} times each, published client, operator credits. ${asked - fails}/${asked} pass.\n\n${out.join('\n')}`);
  fs.appendFileSync(PROGRESS, `- ${at} UTC: live requests (U-r0guide-2), ${asked} asked, operator grant ${grant}/${OPERATOR_DAILY_LIMIT} today: r0 guide launch questions x${times} on ${models.join(', ')}; ${asked - fails}/${asked} pass; answers in research/r0guide-answers.md\n`);
  process.exit(fails ? 1 : 0);
})();
