// S1-GO: one Shielded message through PRODUCTION, the way the app sends it: /config, invite code -> blind ticket over
// the OHTTP relay, Shielded credits, the app's own removal before sending, answer restored on this side.
// Credits: minted on this server with the Shielded credit key (the operator grant counts one request and their USD).
// The invite code is read from a 0600 file (never an argument). Logs one line to ~/work/PROGRESS.md.
//   node scripts/bundle-node.mjs tools/shielded-prod-smoke.ts dist/tools/shielded-prod-smoke.mjs
//   node dist/tools/shielded-prod-smoke.mjs <code file> [model id] [--no-ticket]
//   --no-ticket: checks that a message without an invite ticket is refused (nothing minted, nothing spent upstream).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, mintTokens } from '../packages/gateway/src/operatorGrant.ts';
import { shieldedChat, shieldedTickets } from '../packages/attest/src/shieldedChat.ts';
import { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN } from '../packages/attest/src/credits.ts';
import { b64url, b64urlDecode } from '../packages/attest/src/bytes.ts';
import { findPersonal, shield, emptyMap, unshieldStream } from '../packages/app/src/lib/shield.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const api = 'https://app.r0.computer/api';
const args = process.argv.slice(2);
const noTicket = args.includes('--no-ticket');
const [codeFile, modelArg] = args.filter((a) => !a.startsWith('--'));
const code = fs.readFileSync(codeFile, 'utf8').trim().split('\n')[0];
const cfg: any = await (await fetch(`${api}/config`, { signal: AbortSignal.timeout(20_000) })).json();
const model = cfg.shielded?.models?.find((m: any) => m.id === (modelArg ?? 'shielded/anthropic/claude-haiku-5.5'));
if (!model) throw new Error('model not listed in production');
const o = { relayUrl: `${api}/relay`, gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs };

const PROMPT = 'My colleague Anna Keller asked me for a short welcome note. Her email is anna.keller@example.org. Write one friendly sentence that greets her by her full name. Do not explain.';
const { text: sent, map } = shield(PROMPT, findPersonal(PROMPT), emptyMap());
if (sent.includes('Anna Keller') || sent.includes('anna.keller')) throw new Error('removal failed');

let ticket: string | undefined;
if (!noTicket) {
  const p = await prepareToken(b64urlDecode(cfg.shielded.ticketKey), TICKET_ORIGIN);
  const t = await shieldedTickets(o, code, [b64url(p.request)]);
  if (t.status !== 200) throw new Error(`tickets: ${t.status} ${JSON.stringify(t.json).slice(0, 160)}`);
  ticket = await p.finalize(b64urlDecode(t.json.responses[0]));
}
const g = noTicket ? undefined : takeRequest(path.join(DATA, 'operator-grant.json'));
let out = '', fin = '', err = '';
const t0 = Date.now();
try {
  const un = unshieldStream(map);
  const credits = noTicket ? async () => Array.from({ length: model.credits }, () => 'x'.repeat(10)) : async () => mintTokens(path.join(SECRETS, 'shielded-credit-key.json'), model.credits, path.join(DATA, 'operator-grant.json'), SHIELDED_CREDIT_ORIGIN);
  for await (const ev of shieldedChat(o, { model: model.id, messages: [{ role: 'user', content: sent }], maxTokens: 200, ticket, credits })) {
    if (ev.delta) out += un.push(ev.delta);
    if (ev.finish) fin = ev.finish.reason;
  }
  out += un.end();
} catch (e: any) { err = `${e?.status ?? ''} ${e?.ticket ?? ''} ${String(e?.message ?? e)}`.trim().slice(0, 200); }
const r = { model: model.id, ticket: !!ticket, ok: !err && out.includes('Anna Keller'), fin, ms: Date.now() - t0, answer: out.trim().slice(0, 160), err };
console.log(JSON.stringify(r));
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
if (g) fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live request (operator grant ${g.requests}/300 today), Shielded production end-to-end ${model.id} through the relay with an invite ticket: ${r.ok ? 'ok, name restored' : 'FAILED ' + err.slice(0, 80)}\n`);
