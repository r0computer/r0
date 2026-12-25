// U-safari: operator credits for ONE live browser smoke (e.g. tests/browser/webkit.mjs against production), so a
// browser run never uses the public free tier. Runs on the server only; counts one request against the operator
// grant (OPERATOR_DAILY_LIMIT) and logs one line to ~/work/PROGRESS.md.
//   node scripts/bundle-node.mjs tools/operator-credits.ts dist/tools/operator-credits.mjs
//   node dist/tools/operator-credits.mjs [--credits N] [--api https://app.r0.computer/api] "why"
//   node dist/tools/operator-credits.mjs --raw --requests N --credits M "why"   M plain tokens in /tmp/r0-op/tokens (0600)
//     for a package test (R0_CREDITS); counts N live requests against the grant. Delete the file afterwards.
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
const raw = argv.includes('--raw'); if (raw) argv.splice(argv.indexOf('--raw'), 1);
const reqs = Number(flag('requests') ?? 1);
if (!Number.isInteger(reqs) || reqs < 1 || reqs > 10) { console.error('--requests: 1 to 10'); process.exit(2); }
if (!Number.isInteger(n) || n < 1 || n > 64) { console.error('--credits: 1 to 64 (checked before anything is counted against the grant)'); process.exit(2); }
const api = flag('api') ?? 'https://app.r0.computer/api';
const why = argv.join(' ').trim();
if (!why) { console.error('usage: operator-credits [--credits N] [--api URL] "why"'); process.exit(2); }

const cfg = await (await fetch(`${api}/config`, { signal: AbortSignal.timeout(20_000) })).json() as { issuerKey?: string };
if (typeof cfg.issuerKey !== 'string') throw new Error('no issuer key in the gateway config');
let g = takeRequest(path.join(DATA, 'operator-grant.json'));
for (let i = 1; i < reqs; i++) g = takeRequest(path.join(DATA, 'operator-grant.json'));
const tokens = await mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json'));
const dir = '/tmp/r0-op';
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
if (raw) {
  fs.writeFileSync(path.join(dir, 'tokens'), tokens.join('\n'), { mode: 0o600 });
  fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live smoke (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, ${reqs} counted): ${n} operator credits as plain tokens for a package test: ${why.slice(0, 120)}\n`);
  console.log(`wrote ${dir}/tokens (${n} credits; ${reqs} request(s) counted, ${g.requests}/${OPERATOR_DAILY_LIMIT} today)`);
  process.exit(0);
}
const pass = generatePassphrase();
const file = await seal({ exportedAt: new Date().toISOString(), index: [], chats: [], folders: [], personas: [], credits: { issuerKey: cfg.issuerKey, tokens } }, pass);
fs.writeFileSync(path.join(dir, 'credits.r0backup.json'), JSON.stringify(file), { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'pass'), pass, { mode: 0o600 });
fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live smoke (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today): ${n} operator credits in an encrypted backup for one browser smoke: ${why.slice(0, 120)}\n`);
console.log(`wrote ${dir}/credits.r0backup.json (${n} credits) and ${dir}/pass`);
