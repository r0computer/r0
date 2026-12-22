// U-imagelive: one message with two small pictures on each named model, live through r0 with the operator grant.
//   node scripts/bundle-node.mjs tools/imagelive.ts dist/tools/imagelive.mjs && node dist/tools/imagelive.mjs A.jpg B.jpg MODEL...
// The pictures say "BLUE 17" and "GREEN 42"; the answer must name both numbers. Logs one line (no text) to PROGRESS.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD } from '../packages/gateway/src/operatorGrant.ts';
import { chat } from '../packages/cli/src/sdk.ts';

const HOME = os.homedir(), SECRETS = path.join(HOME, 'work/.secrets'), DATA = path.join(HOME, 'work/chat/.data'), GRANT = path.join(DATA, 'operator-grant.json');
const [a, b, ...models] = process.argv.slice(2);
const url = (f: string) => `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}`;
const lines: string[] = [];
for (const model of models) {
  takeRequest(GRANT);
  const t0 = Date.now();
  try {
    const r = await chat({ model, receipt: false, maxTokens: 1000, tokens: async (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT),
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Two pictures. What number is written in each one? Answer like: first N, second M.' }, { type: 'image_url', image_url: { url: url(a) } }, { type: 'image_url', image_url: { url: url(b) } }] }] as any });
    const both = /17/.test(r.answer) && /42/.test(r.answer);
    lines.push(`${model}: ${r.sent ? (both ? 'read both pictures' : `did not read both (${r.answer.slice(0, 60).replace(/\s+/g, ' ')})`) : 'not sent'} (${Math.round((Date.now() - t0) / 100) / 10} s)`);
  } catch (e: any) { lines.push(`${model}: error ${String(e?.message ?? e).slice(0, 120)}`); }
  console.log(lines.at(-1));
}
const g = readGrant(GRANT);
fs.appendFileSync(path.join(HOME, 'work/PROGRESS.md'), `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: live U-imagelive, two pictures in one message (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, about ${g.usd.toFixed(3)} of ${OPERATOR_DAILY_USD} USD): ${lines.join('; ')}\n`);
