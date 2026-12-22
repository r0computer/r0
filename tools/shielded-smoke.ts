// S1-GO: one live Shielded request per listed model, through the gateway's real Shielded code (relay, invite ticket,
// bought-credit issuer, spend cap, strict-ZDR pinning) to the real aggregator. Personal data is removed with the app's
// own on-device library first; the tool records the exact body that left for the provider and checks that none of the
// removed values is in it, and that the answer comes back with the values restored.
//
// Runs on the server only. Ticket and credit issuers are throwaway keys in memory (production keys are not touched).
// Test spend is booked in its own cap file (.data/shielded-test/, at most --cap USD a day, default 1), never in the
// visitors' 5 USD day (owner decision l2). Each request counts against the operator grant (OPERATOR_DAILY_LIMIT per UTC
// day, 5 USD) and logs one line to ~/work/PROGRESS.md.
//   node scripts/bundle-node.mjs tools/shielded-smoke.ts dist/tools/shielded-smoke.mjs
//   node dist/tools/shielded-smoke.mjs [--only id,id] [--start file.json] [--max-tokens 300] [--cap 1] [--dry]
//   --dry: list and removal check, nothing sent. --start: candidates [[id, name, family], ...] instead of the listed models (S1-all).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../packages/gateway/src/app.ts';
import { MockUpstream } from '../packages/gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../packages/gateway/src/credits.ts';
import { loadOrCreateGatewayKey, bodyBytes } from '../packages/gateway/src/ohttpLayer.ts';
import { setLogSink } from '../packages/gateway/src/log.ts';
import { ShieldedService, CHAT_URL } from '../packages/gateway/src/shielded.ts';
import { InviteBook } from '../packages/gateway/src/shieldedTickets.ts';
import { takeRequest, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';
import { shieldedChat } from '../packages/attest/src/shieldedChat.ts';
import { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN } from '../packages/attest/src/credits.ts';
import { findPersonal, shield, emptyMap, unshieldStream } from '../packages/app/src/lib/shield.ts';
import type { Req, Res } from '../packages/gateway/src/types.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); return i < 0 ? undefined : argv[i + 1]; };
const dry = argv.includes('--dry');
const only = flag('only')?.split(',').filter(Boolean);
const maxTokens = Number(flag('max-tokens') ?? 300);
const start = flag('start') ? (JSON.parse(fs.readFileSync(flag('start')!, 'utf8')) as string[][]).map(([id, name, family]) => ({ id, name, family })) : undefined;
const capUsd = Math.min(5, Number(flag('cap') ?? 1));

const env = Object.fromEntries(fs.readFileSync(path.join(SECRETS, 'shielded.env'), 'utf8').split('\n').map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m![1], m![2].trim()]));
if (!env.OPENROUTER_API_KEY) throw new Error('no OPENROUTER_API_KEY in shielded.env');
setLogSink(() => {});

const PROMPT = 'My colleague Anna Keller asked me for a short welcome note. Her email is anna.keller@example.org and her phone is +44 20 7946 0958. Write one friendly sentence that greets her by her full name. Do not explain.';
const VALUES = ['Anna Keller', 'anna.keller@example.org', '7946 0958', 'Keller'];

const outgoing: { model: string; body: string }[] = [];
const realFetch = globalThis.fetch;
const watched = (async (url: any, init?: any) => {
  if (String(url) === CHAT_URL) outgoing.push({ model: JSON.parse(init.body).model, body: String(init.body) });
  return realFetch(url, init);
}) as typeof fetch;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-shsmoke-'));
const tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN });
const sIssuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
const svc = new ShieldedService({ key: () => env.OPENROUTER_API_KEY, creditUsd: 0.001, capUsd, dataDir: path.join(DATA, 'shielded-test'), ...(start ? { start } : {}), fetchImpl: watched, credits: sIssuer, tickets: { issuer: tIssuer, invites: new InviteBook(path.join(dir, 'inv.json')) } });
await svc.refresh();
const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 0, relayLimitPerMin: 1000, maxBody: 1_500_000, shielded: svc } as any);
const handle = app.handle as (r: Req) => Promise<Res>;
const f = (async (input: any, init: any = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, 'http://gw');
  const body = init.body ? new Uint8Array(init.body instanceof Uint8Array ? init.body : new TextEncoder().encode(String(init.body))) : new Uint8Array();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v);
  const res = await handle({ method: init.method ?? 'GET', path: url.pathname.replace(/^\/api/, ''), query: url.searchParams, headers, body, ip: '203.0.113.7', via: 'direct' });
  const stream = res.stream ? new ReadableStream({ async start(c) { for await (const x of res.stream!) c.enqueue(x); c.close(); } }) : bodyBytes(res);
  return new Response(stream as any, { status: res.status, headers: res.headers });
}) as typeof fetch;
const cfg: any = await (await f('/api/config')).json();
const o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
const mint = async (issuer: CreditIssuer, origin: string[], n: number) => {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes, origin)));
  const s = await issuer.issue(pend.map((p) => p.request));
  return Promise.all(pend.map((p, i) => p.finalize(s[i])));
};

const spans = findPersonal(PROMPT);
const { text: sent, map } = shield(PROMPT, spans, emptyMap());
const removedOk = VALUES.every((v) => !sent.includes(v));
console.log(`removal: ${spans.map((s) => s.kind).join(', ')} -> ${JSON.stringify(sent)} ${removedOk ? 'OK' : 'LEAK'}`);
if (!removedOk) process.exit(1);

const models: any[] = (cfg.shielded?.models ?? []).filter((m: any) => !only || only.includes(m.id) || only.includes(m.id.replace(/^shielded\//, '')));
console.log(`listed: ${(cfg.shielded?.models ?? []).length}; this run: ${models.map((m) => m.id).join(', ')}`);
if (dry) process.exit(0);

const results: any[] = [];
for (const m of models) {
  const g = takeRequest(path.join(DATA, 'operator-grant.json'));
  const before = svc.cap.state().spent, t0 = Date.now();
  const n0 = outgoing.length;
  let out = '', fin = '', err = '', thought = 0;
  try {
    const un = unshieldStream(map);
    const [ticket] = await mint(tIssuer, TICKET_ORIGIN, 1);
    for await (const ev of shieldedChat(o, { model: m.id, messages: [{ role: 'user', content: sent }], maxTokens, ticket, credits: (bytes) => mint(sIssuer, SHIELDED_CREDIT_ORIGIN, m.credits + Math.max(0, Math.ceil(bytes / 65536) - 1) * m.creditsPer64k) })) {
      if (ev.delta) out += un.push(ev.delta);
      if (ev.reasoning) thought += ev.reasoning.length;
      if (ev.finish) fin = ev.finish.reason;
    }
    out += un.end();
  } catch (e: any) { err = `${e?.status ?? ''} ${String(e?.message ?? e)}`.trim().slice(0, 160); }
  const body = outgoing.slice(n0).map((x) => x.body).join('\n');
  const leaked = VALUES.filter((v) => body.includes(v));
  const usd = svc.cap.state().spent - before;
  const r = { model: m.id, ok: !err && !!out.trim(), fin, ms: Date.now() - t0, usd: Math.round(usd * 1e6) / 1e6, sentPlaceholders: /\[PERSON_1\]/.test(body) && /\[EMAIL_1\]/.test(body), leaked, restored: out.includes('Anna Keller'), reasoningChars: thought, placeholderLeft: /\[[A-Z_]+_\d+\]/.test(out), answer: out.trim().slice(0, 160), err };
  results.push(r);
  console.log(JSON.stringify(r));
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live request (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today), Shielded ${start ? 'S1-all' : 'S1-GO'} smoke ${m.id}: ${r.ok ? 'ok' : 'FAILED ' + err.slice(0, 80)}, ${r.usd.toFixed(5)} USD, removed values sent: ${leaked.length ? 'YES ' + leaked.join('/') : 'none'}, name restored: ${r.restored ? 'yes' : 'no'}\n`);
}
fs.writeFileSync(path.join(HOME, start ? 'work/artifacts/s1all-smoke.json' : 'work/artifacts/s1go-smoke.json'), JSON.stringify({ at: new Date().toISOString(), prompt: PROMPT, sent, results }, null, 2));
console.log(`test spend today (own cap file, ${capUsd} USD): ${svc.cap.state().spent.toFixed(5)} USD`);
fs.rmSync(dir, { recursive: true, force: true });
