// U-speed: where the time of one short message goes. Operator grant only (never the public free tier).
//   node scripts/bundle-node.mjs tools/speed.ts dist/tools/speed.mjs
//   node dist/tools/speed.mjs [--runs 5] [--modes r0,r0-nopace,direct] [--effort low] [--prompt hi] MODEL...
// Modes: r0-std = the app's default since U-speed2 (Standard pace); r0 = Strict pace; before U-speed2: r0 = what a device does (key log, enclave check, sealed request through the relay to app.r0.computer, pace
// on as in the app); r0-nopace = the same without the steady pace; direct = the enclave report is checked, then the
// sealed request goes straight to NEAR with r0's provider key (no relay, no gateway): the provider's own time.
// Prints a JSON line per run and a table; appends one line per model (counts and medians, no text) to PROGRESS.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, chargeCredits, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD } from '../packages/gateway/src/operatorGrant.ts';
import { chat, DEFAULT_API } from '../packages/cli/src/sdk.ts';
import { fullCheck } from '../packages/gateway/src/fullCheck.ts';
import { NEAR_BASE } from '../packages/gateway/src/upstream/near.ts';
import { newNonce } from '../packages/attest/src/near.ts';
import { encryptRequest, E2eeSseDecoder } from '../packages/attest/src/e2ee.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');
const GRANT = path.join(DATA, 'operator-grant.json');

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const runs = Number(flag('runs') ?? 5), modes = (flag('modes') ?? 'r0,r0-nopace,direct').split(','), effort = flag('effort');
const extra: Record<string, unknown> = JSON.parse(flag('sampling') ?? '{}'); // U-speed2: e.g. {"chat_template_kwargs":{"enable_thinking":false}}
const prompt = flag('prompt') ?? 'hi', maxTokens = Number(flag('max-tokens') ?? 1000), out = flag('out');
const models = argv;
if (!models.length) { console.error('usage: speed [--runs N] [--modes r0,r0-nopace,direct] [--effort low] MODEL...'); process.exit(2); }

type Run = { model: string; mode: string; ok: boolean; err?: string; before?: number; check?: number; send?: number; headers?: number; firstReasoning?: number; firstAnswer?: number; end?: number; reasoningWords?: number; answerWords?: number; fetches?: number; gapP95?: number; gapMax?: number; pieces?: number; firstByte?: number; kbBefore?: number; kbIn?: number; lastAnswer?: number };
// U-speed2: gaps between answer pieces as they arrive (the smoothness the device can show at best)
const gapStats = (ts: number[]) => { const g = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b); return { pieces: ts.length, gapP95: g.length ? Math.round(g[Math.floor(0.95 * (g.length - 1))]) : undefined, gapMax: g.length ? Math.round(g[g.length - 1]) : undefined }; };
const now = () => performance.now();
const ms = (t?: number, t0 = 0) => (t === undefined ? undefined : Math.round(t - t0));

function providerKey(): string {
  const m = /^NEAR_API_KEY=(.+)$/m.exec(fs.readFileSync(path.join(SECRETS, 'provider.env'), 'utf8'));
  if (!m) throw new Error('no provider key on this machine');
  return m[1].trim().replace(/^["']|["']$/g, '');
}
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

async function viaR0(model: string, pace: boolean | 'standard'): Promise<Run> {
  const r: Run = { model, mode: pace === 'standard' ? 'r0-std' : pace ? 'r0' : 'r0-nopace', ok: false };
  const t0 = now();
  const log: { start: number; headers?: number; url: string }[] = [];
  let tSend = 0;
  // Every request of the run, timed: the chat request is the first one started after the tokens were handed over.
  const fetchImpl: typeof fetch = async (u: any, init?: any) => {
    const e = { start: now(), url: String(u?.url ?? u) }; log.push(e);
    const res = await fetch(u, init); (e as any).headers = now();
    if (!res.body || (e as any).start < tSend) return res;
    // U-speed2: when the answer's bytes arrive (first byte, bytes before the first answer word)
    const tr = new TransformStream<Uint8Array, Uint8Array>({ transform(c, ctl) { firstByte ??= now(); bytesIn += c.length; if (fa === undefined) bytesBefore = bytesIn; ctl.enqueue(c); } });
    return new Response(res.body.pipeThrough(tr), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  let firstByte: number | undefined, bytesIn = 0, bytesBefore = 0;
  let fr: number | undefined, fa: number | undefined, reasoning = '', answer = '';
  const at: number[] = [];
  try {
    const res = await chat({ question: prompt, model, receipt: false, maxTokens, pace, fetchImpl,
      sampling: { ...extra, ...(effort ? { reasoning_effort: effort } : {}) } as any,
      onReasoning: (d) => { fr ??= now(); reasoning += d; }, onDelta: (d) => { fa ??= now(); answer += d; at.push(now()); },
      tokens: async (n) => { const t = await mintTokens(path.join(SECRETS, "issuer-key.json"), n, GRANT); tSend = now(); return t; } });
    if (!res.sent) throw new Error('a check failed, nothing was sent');
    const end = now();
    const chatReq = log.find((e) => e.start >= tSend);
    // the enclave check: from the key log's end to the last request before sending (report, collateral, GPU, AMD)
    Object.assign(r, { ok: true, before: ms(tSend, t0), send: ms(chatReq?.start, t0), headers: ms(chatReq?.headers, t0), firstReasoning: ms(fr, t0), firstAnswer: ms(fa, t0), end: ms(end, t0), reasoningWords: words(reasoning), answerWords: words(answer), fetches: log.length, ...gapStats(at), firstByte: ms(firstByte, t0), kbBefore: Math.round(bytesBefore / 1024), kbIn: Math.round(bytesIn / 1024), lastAnswer: ms(at.at(-1), t0) });
  } catch (e: any) { r.err = String(e?.message ?? e).slice(0, 160); }
  return r;
}

async function direct(model: string): Promise<Run> {
  const r: Run = { model, mode: 'direct', ok: false };
  const t0 = now();
  try {
    const nonce = newNonce();
    const rep = await fetch(`${NEAR_BASE}/v1/attestation/report?model=${encodeURIComponent(model)}&signing_algo=ed25519&nonce=${nonce}`, { signal: AbortSignal.timeout(30_000) });
    if (!rep.ok) throw new Error(`no attestation report (${rep.status})`);
    const v = await fullCheck({ fetchImpl: fetch })(new Uint8Array(await rep.arrayBuffer()), nonce, model);
    if (v.state === 'failed' || !v.identity?.e2eeKey) throw new Error(`attestation did not pass (${v.state}); nothing was sent`);
    r.check = ms(now(), t0);
    chargeCredits(GRANT, 10); // paid with the provider key: a fixed estimate against the day's USD stop (as smoke.ts)
    const s = encryptRequest(v.identity.e2eeKey, '/v1/chat/completions', { model, messages: [{ role: 'user', content: prompt }], stream: true, max_tokens: maxTokens, ...extra, ...(effort ? { reasoning_effort: effort } : {}) });
    const tSend = now();
    const res = await fetch(`${NEAR_BASE}/v1/chat/completions`, { method: 'POST', headers: { ...s.headers, authorization: `Bearer ${providerKey()}` }, body: JSON.stringify(s.body), signal: AbortSignal.timeout(180_000) });
    const tH = now();
    if (!res.ok || !res.body) throw new Error(`provider returned ${res.status}`);
    const d = new E2eeSseDecoder(s), td = new TextDecoder();
    let fr: number | undefined, fa: number | undefined, reasoning = '', answer = '';
    const at: number[] = [];
    for await (const c of res.body as any) for (const o of d.push(td.decode(c, { stream: true }))) {
      const a = o.choices?.[0]?.delta?.content ?? '', rr = o.choices?.[0]?.delta?.reasoning_content ?? o.choices?.[0]?.delta?.reasoning ?? '';
      if (a) { fa ??= now(); answer += a; at.push(now()); }
      if (rr) { fr ??= now(); reasoning += rr; }
    }
    if (!d.done) throw new Error('stream ended before the encrypted end marker');
    // Times relative to the send, shifted by the check, so the columns line up with the r0 modes.
    Object.assign(r, { ok: true, before: ms(tSend, t0), send: ms(tSend, t0), headers: ms(tH, t0), firstReasoning: ms(fr, t0), firstAnswer: ms(fa, t0), end: ms(now(), t0), reasoningWords: words(reasoning), answerWords: words(answer), fetches: 2, ...gapStats(at) });
  } catch (e: any) { r.err = String(e?.message ?? e).replace(/Bearer\s+\S+/g, 'Bearer <key>').slice(0, 160); }
  return r;
}

const med = (xs: (number | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === 'number').sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : undefined; };
const all: Run[] = [];
for (const model of models) {
  const mine: Run[] = [];
  for (let i = 0; i < runs; i++) {
    for (const mode of modes) {
      if (mode === 'direct' && model.includes('/') && /^(tinfoil|chutes)\//.test(model)) continue; // NEAR only
      takeRequest(GRANT); // counts against OPERATOR_DAILY_LIMIT and the USD stop before sending
      const r = mode === 'direct' ? await direct(model) : await viaR0(model, mode === 'r0-std' ? 'standard' : mode === 'r0');
      console.log(JSON.stringify(r)); mine.push(r); all.push(r);
    }
  }
  const byMode = modes.map((m) => {
    const rs = mine.filter((r) => r.mode === m && r.ok);
    const first = (r: Run) => Math.min(r.firstReasoning ?? Infinity, r.firstAnswer ?? Infinity);
    return rs.length ? `${m} ${rs.length}/${mine.filter((r) => r.mode === m).length} ok: before send ${med(rs.map((r) => r.before))} ms, first word ${med(rs.map((r) => first(r) - r.send!))} ms after send, first answer word ${med(rs.map((r) => r.firstAnswer))} ms, end ${med(rs.map((r) => r.end))} ms` : `${m} 0 ok`;
  });
  const g = readGrant(GRANT);
  fs.appendFileSync(PROGRESS, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: U-speed measurement (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, about ${g.usd.toFixed(3)} of ${OPERATOR_DAILY_USD} USD): ${model}, prompt of ${words(prompt)} word(s)${effort ? `, effort ${effort}` : ''}${Object.keys(extra).length ? `, ${JSON.stringify(extra)}` : ''}, medians: ${byMode.join('; ')}\n`);
}
if (out) fs.writeFileSync(out, JSON.stringify(all, null, 1));
console.log(`(${DEFAULT_API})`);
