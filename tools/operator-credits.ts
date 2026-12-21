// U-safari: operator credits for ONE live browser smoke (e.g. tests/browser/webkit.mjs against production), so a
// browser run never uses the public free tier. Runs on the server only; counts one request against the operator
// grant (OPERATOR_DAILY_LIMIT) and logs one line to ~/work/PROGRESS.md.
//   node scripts/bundle-node.mjs tools/operator-credits.ts dist/tools/operator-credits.mjs
//   node dist/tools/operator-credits.mjs [--credits N] [--api https://app.r0.computer/api] "why"
// Writes an encrypted r0 backup (credits only, no chats) to /tmp/r0-op/credits.r0backup.json and its random passphrase to
// /tmp/r0-op/pass (both 0600). The browser test restores it through Settings > Restore from a backup.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';
import { seal, generatePassphrase } from '../packages/app/src/lib/backup.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const n = Number(flag('credits') ?? 40);
const api = flag('api') ?? 'https://app.r0.computer/api';
const why = argv.join(' ').trim();
if (!why) { console.error('usage: operator-credits [--credits N] [--api URL] "why"'); process.exit(2); }

const cfg = await (await fetch(`${api}/config`, { signal: AbortSignal.timeout(20_000) })).json() as { issuerKey?: string };
if (typeof cfg.issuerKey !== 'string') throw new Error('no issuer key in the gateway config');
const g = takeRequest(path.join(DATA, 'operator-grant.json'));
const tokens = await mintTokens(path.join(SECRETS, 'issuer-key.json'), n);
const pass = generatePassphrase();
const file = await seal({ exportedAt: new Date().toISOString(), index: [], chats: [], folders: [], personas: [], credits: { issuerKey: cfg.issuerKey, tokens } }, pass);
const dir = '/tmp/r0-op';
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(dir, 'credits.r0backup.json'), JSON.stringify(file), { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'pass'), pass, { mode: 0o600 });
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live smoke (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today): ${n} operator credits in an encrypted backup for one browser smoke: ${why.slice(0, 120)}\n`);
console.log(`wrote ${dir}/credits.r0backup.json (${n} credits) and ${dir}/pass`);
