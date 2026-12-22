// Operator live smoke test (P1e). Runs on the server only; uses the operator test grant, never the public free tier.
//   node scripts/bundle-node.mjs tools/smoke.ts dist/tools/smoke.mjs
//   node dist/tools/smoke.mjs --model ID [--image FILE.jpg] [--direct-near] [--api URL] "short question"
// Default path: exactly what a user's device does (r0 key log + enclave checked, question encrypted end to end to the
// enclave key, sent through the relay to app.r0.computer), paid with tokens minted here from the issuer key.
// --direct-near: for a model r0 does not list yet. The attestation is checked with r0's full check, the question is
// encrypted to the attested key and sent straight to the provider with r0's provider key; the answer must decrypt.
// Every run counts against OPERATOR_DAILY_LIMIT and appends one line (model, path, result; no question or answer
// text) to ~/work/PROGRESS.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, chargeCredits, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD, OPERATOR_MAX_TOKENS } from '../packages/gateway/src/operatorGrant.ts';
import { chat, DEFAULT_API } from '../packages/cli/src/sdk.ts';
import { fullCheck } from '../packages/gateway/src/fullCheck.ts';
import { NEAR_BASE } from '../packages/gateway/src/upstream/near.ts';
import { newNonce } from '../packages/attest/src/near.ts';
import { encryptRequest, E2eeSseDecoder } from '../packages/attest/src/e2ee.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = process.env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md');

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const direct = argv.includes('--direct-near'); if (direct) argv.splice(argv.indexOf('--direct-near'), 1);
const model = flag('model'), imageFile = flag('image'), maxTokens = Math.min(Number(flag('max-tokens')) || OPERATOR_MAX_TOKENS, OPERATOR_MAX_TOKENS);
// --api: a temporary local gateway with a model production does not list yet (U-inkling2); default app.r0.computer
const api = flag('api');
// --effort: the thinking level sent inside the sealed body (U-effort2); as the app's Quick setting does
const effort = flag('effort');
const question = argv.join(' ').trim();
if (!model || !question) { console.error('usage: smoke --model ID [--image FILE] [--direct-near] "question"'); process.exit(2); }

function imageUrl(file: string): string {
  const b = fs.readFileSync(file);
  const type = b[0] === 0xff && b[1] === 0xd8 ? 'jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'png' : '';
  if (!type || b.length > 400_000) throw new Error('image must be a JPEG or PNG under 400 KB');
  return `data:image/${type};base64,${b.toString('base64')}`;
}
function providerKey(): string {
  const t = fs.readFileSync(path.join(SECRETS, 'provider.env'), 'utf8');
  const m = /^NEAR_API_KEY=(.+)$/m.exec(t);
  if (!m) throw new Error('no provider key on this machine');
  return m[1].trim().replace(/^["']|["']$/g, '');
}

async function viaNear(img?: string): Promise<{ answer: string; detail: string }> {
  const nonce = newNonce();
  const rep = await fetch(`${NEAR_BASE}/v1/attestation/report?model=${encodeURIComponent(model!)}&signing_algo=ed25519&nonce=${nonce}`, { signal: AbortSignal.timeout(30_000) });
  if (!rep.ok) throw new Error(`no attestation report (${rep.status})`);
  const v = await fullCheck({ fetchImpl: fetch })(new Uint8Array(await rep.arrayBuffer()), nonce, model!);
  if (v.state === 'failed' || !v.identity?.e2eeKey) throw new Error(`attestation did not pass (${v.state}); nothing was sent`);
  // paid with the provider key, not with credits: count a fixed estimate (10 credits, about 0.01 USD, far above 200
  // answer tokens of any listed model) against the day's USD stop before sending
  chargeCredits(path.join(DATA, 'operator-grant.json'), 10);
  const content = img ? [{ type: 'text', text: question }, { type: 'image_url', image_url: { url: img } }] : question;
  const s = encryptRequest(v.identity.e2eeKey, '/v1/chat/completions', { model: model!, messages: [{ role: 'user', content }], stream: true, max_tokens: 200 });
  const r = await fetch(`${NEAR_BASE}/v1/chat/completions`, { method: 'POST', headers: { ...s.headers, authorization: `Bearer ${providerKey()}` }, body: JSON.stringify(s.body), signal: AbortSignal.timeout(180_000) });
  if (!r.ok || !r.body) throw new Error(`provider returned ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const d = new E2eeSseDecoder(s);
  const td = new TextDecoder();
  let answer = '', reasoning = '';
  for await (const c of r.body as any) for (const o of d.push(td.decode(c, { stream: true }))) {
    answer += o.choices?.[0]?.delta?.content ?? '';
    reasoning += o.choices?.[0]?.delta?.reasoning_content ?? o.choices?.[0]?.delta?.reasoning ?? '';
  }
  if (!d.done) throw new Error('stream ended before the encrypted end marker');
  return { answer: answer || (reasoning ? `(reasoning only) ${reasoning}` : ''), detail: `${v.identity.teeType ?? 'TEE'}, ${v.state}, ${d.usage?.completion_tokens ?? '?'} tokens out` };
}

async function viaR0(img?: string): Promise<{ answer: string; detail: string }> {
  let minted = 0;
  const res = await chat({ ...(api ? { api } : {}), question, model, receipt: false, image: img, maxTokens, ...(effort ? { sampling: { reasoning_effort: effort } as any } : {}), tokens: async (n) => { minted = n; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')); } });
  if (!res.sent) throw new Error(`a check failed, nothing was sent: ${res.checks.filter((c) => c.status === 'fail').map((c) => c.label).join('; ').slice(0, 200)}`);
  return { answer: res.answer || (res.reasoning ? `(reasoning only) ${res.reasoning}` : ''), detail: `${res.verification.provider}, ${res.verification.state}, ${minted} operator credit(s)${effort ? `, effort ${effort}` : ''}${res.reasoning ? `, ${res.reasoning.trim().split(/\s+/).length} reasoning words` : ''}${res.cut ? ', ended at the length limit' : ''}` };
}

const g = takeRequest(path.join(DATA, 'operator-grant.json')); // OPERATOR_DAILY_LIMIT and the USD stop (owner decision l)
const t0 = Date.now();
let line: string;
let code = 0;
try {
  const img = imageFile ? imageUrl(imageFile) : undefined;
  const r = await (direct ? viaNear(img) : viaR0(img));
  if (!r.answer.trim()) throw new Error('the answer decrypted but was empty');
  console.log(r.answer.trim());
  line = `ok, answer decrypted (${r.answer.trim().split(/\s+/).length} words; ${r.detail})`;
} catch (e: any) {
  code = 1;
  line = `FAILED: ${String(e?.message ?? e).replace(/Bearer\s+\S+/g, 'Bearer <key>').slice(0, 200)}`;
  console.error(line);
}
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
fs.appendFileSync(PROGRESS, `- ${stamp} UTC: live smoke (operator grant ${g.requests}/${OPERATOR_DAILY_LIMIT} today, about ${readGrant(path.join(DATA, 'operator-grant.json')).usd.toFixed(3)} of ${OPERATOR_DAILY_USD} USD): ${model}, ${direct ? 'device -> provider direct (not listed yet)' : `through r0 (${api ?? DEFAULT_API}${api ? ", temporary local gateway" : ""})`}${imageFile ? ', with a small image' : ''}, ${Math.round((Date.now() - t0) / 100) / 10} s: ${line}\n`);
process.exit(code);
