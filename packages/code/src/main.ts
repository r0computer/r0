// r0 code entry: npx @r0computer/code [folder] [--model ID] [--credits-file FILE] [--plan] (R0_CODE=r0c-... for a credit code)
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { R0 } from '@r0computer/sdk';
import { runCli, VERSION } from './cli.ts';
import { r0Client, CODING_MODELS, DEFAULT_MODEL, isShielded, savedCount } from './r0client.ts';

const USAGE = `r0 code ${VERSION} (early): a coding assistant in your terminal on r0's Verified models.
Usage: npx @r0computer/code [folder] [options]
  folder               the project it may read and change (default: this folder)
  --model ID           one of the Verified models that passed a live tool test (default ${DEFAULT_MODEL})
  --credits-file FILE  where your credits are (default ~/.r0/sdk-credits.json, shared with the r0 SDK)
  --plan               start in plan mode (read only)
  --strict             also refuse when an enclave check only warns
  --api URL            another r0 gateway (default https://app.r0.computer/api); the same checks run
Credits: free to start: without a code or saved credits, r0 code uses the same free credits as the app (20 a day
per address, Verified models only; they come back at 00:00 UTC). R0_CODE=r0c-... claims a credit code from r0 into
your credits file at the first request (an environment variable, so it stays out of the process list). Credits
already in the credits file (r0 SDK) are spent first.
Shielded models (the model's provider reads what is sent): R0_SHIELDED_INVITE=r0i-... and --model shielded/...;
you are asked once before the first request. Verified stays the default.`;

function args(argv: string[]) {
  const o: { root?: string; model?: string; api?: string; creditsFile?: string; plan?: boolean; strict?: boolean; help?: boolean; version?: boolean } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (!x) throw new Error(`${a} needs a value`); return x; };
    if (a === '--model') o.model = v(); else if (a === '--api') o.api = v(); else if (a === '--credits-file') o.creditsFile = v();
    else if (a === '--plan') o.plan = true; else if (a === '--strict') o.strict = true;
    else if (a === '-h' || a === '--help') o.help = true; else if (a === '-v' || a === '--version') o.version = true;
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`); else if (!o.root) o.root = a; else throw new Error('only one folder');
  }
  return o;
}

try {
  const a = args(process.argv.slice(2));
  if (a.help) { console.log(USAGE); process.exit(0); }
  if (a.version) { console.log(VERSION); process.exit(0); }
  const root = a.root ?? process.cwd();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  const model = a.model ?? DEFAULT_MODEL;
  const invite = process.env.R0_SHIELDED_INVITE?.trim();
  if (isShielded(model) && !invite) throw new Error(`${model} is a Shielded model: it needs an invite code in R0_SHIELDED_INVITE`);
  if (!isShielded(model) && !CODING_MODELS.includes(model)) throw new Error(`${model} is not offered. r0 code offers only Verified models that passed a live tool test:\n  ${CODING_MODELS.join('\n  ')}`);
  const code = process.env.R0_CODE?.trim();
  const creditsFile = a.creditsFile ?? path.join(os.homedir(), '.r0', 'sdk-credits.json');
  const saved = savedCount(creditsFile);
  let freeLeft: number | undefined;
  const kind = code ? 'code' as const : saved > 0 ? 'saved' as const : 'free' as const;
  const source = kind === 'code' ? { code } : kind === 'saved' ? { credits: true } : { free: true, onFreeLeft: (n: number) => { freeLeft = n; } };
  const api = a.api ?? 'https://app.r0.computer/api';
  const r0 = new R0({ ...source, ...(a.api ? { api } : {}), ...(a.creditsFile && kind !== 'free' ? { creditsFile: a.creditsFile } : {}), ...(a.strict ? { strict: true } : {}), ...(invite ? { shieldedInvite: invite } : {}) } as any);
  const client = r0Client(r0 as any);
  const shielded = invite ? await client.shielded() : [];
  if (isShielded(model) && !shielded.includes(model)) throw new Error(`${model} is not offered to r0 code. Shielded models that take tools:\n  ${shielded.join('\n  ') || '(none right now)'}`);
  let perDay = 20;
  try { const c: any = await (await fetch(`${api}/config`, { signal: AbortSignal.timeout(3000) })).json(); if (Number.isInteger(c?.freeCreditsPerDay)) perDay = c.freeCreditsPerDay; } catch { /* the banner says 20 */ }
  await runCli({ root, client, model, plan: a.plan, shielded, credits: { kind, perDay, left: () => freeLeft }, verify: client.verify, listed: client.listed });
  process.exit(0);
} catch (e) {
  console.error(`r0 code: ${(e as Error).message}\n\n${USAGE}`);
  process.exit(1);
}
