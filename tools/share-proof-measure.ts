// U-share-proof research: for real NEAR answers, measure what a "proof that the enclave wrote it" would cost, and run
// the viewer's check end to end: the enclave signature covers sha256(answer stream as the enclave sent it); the answer
// key (attest/src/e2ee.ts answerKey) opens that stream without the question; the opened text must equal the answer.
//   node scripts/bundle-node.mjs tools/share-proof-measure.ts dist/tools/share-proof-measure.mjs
//   node dist/tools/share-proof-measure.mjs [model]        3 live requests (short, medium, long answer), operator grant
// Prints sizes only (no answer text, no key) and appends one line to PROGRESS.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { sha256 } from '@noble/hashes/sha2.js';
import { takeRequest, mintTokens, OPERATOR_DAILY_LIMIT } from '../packages/gateway/src/operatorGrant.ts';
import { chat } from '../packages/cli/src/sdk.ts';
import { E2eeSseDecoder, answerKeyOpener, type AnswerKey } from '../packages/attest/src/e2ee.ts';
import { verifyEnclaveSig } from '../packages/attest/src/receipt.ts';
import { bytesToHex, concat, dec } from '../packages/attest/src/bytes.ts';

const HOME = os.homedir(), env = process.env;
const SECRETS = env.R0_SECRETS ?? path.join(HOME, 'work/.secrets'), DATA = env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const PROGRESS = env.R0_PROGRESS ?? path.join(HOME, 'work/PROGRESS.md'), API = env.R0_API ?? 'https://app.r0.computer/api';
const model = process.argv[2] ?? 'Qwen/Qwen3.6-35B-A3B-FP8';
const ASK = [
  ['short', 'In one sentence: what is a hash function?', 60],
  ['medium', 'In about 120 words: how does a hardware enclave protect data in use?', 300],
  ['long', 'In about 400 words: explain public-key encryption to a new programmer, with one short example.', 900],
] as const;

let grant = 0;
const tokens = async (n: number) => { grant = takeRequest(path.join(DATA, 'operator-grant.json'), Date.now(), OPERATOR_DAILY_LIMIT).requests; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, path.join(DATA, 'operator-grant.json')); };
const b64len = (n: number) => Math.ceil(n / 3) * 4;
const rows: string[] = [];
let ok = 0;
for (const [name, question, maxTokens] of ASK) {
  const wire: Uint8Array[] = []; let key: AnswerKey | undefined;
  const r: any = await chat({ api: API, model, question, maxTokens, effort: 'none', tokens, tap: { wire: (c) => wire.push(c.slice()), key: (k) => { key = k; } } });
  if (!r.sent) { rows.push(`${name}: not sent`); continue; }
  const bytes = concat(...wire), text = dec.decode(bytes);
  const core = r.receipt?.core;
  // The viewer's check: signature -> hash of these bytes -> open with the key alone -> same answer.
  const sigOk = !!core?.enclaveSig && verifyEnclaveSig(core);
  const hashOk = core?.responseHash === bytesToHex(sha256(bytes));
  let opened = '';
  try { const d = new E2eeSseDecoder(answerKeyOpener(key!)); for (const j of d.push(text)) opened += j.choices?.[0]?.delta?.content ?? ''; if (!d.done) opened = '\u0000cut'; } catch (e: any) { opened = '\u0000' + e.message; }
  const textOk = opened === r.answer;
  // Sizes: as received, brotli of that, and the floor if the hex ciphertext were carried as bytes (exact bytes can be rebuilt).
  const hexChars = (text.match(/[0-9a-f]{80,}/g) ?? []).reduce((a, h) => a + h.length, 0);
  const br = zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  const events = (text.match(/\n\n/g) ?? []).length;
  const keyJson = JSON.stringify(key).length;
  const ct = r.usage?.completion_tokens ?? 0;
  const floor = Math.ceil(hexChars / 2) + (bytes.length - hexChars) / 8; // ciphertext as bytes + the rest compressed ~8x (rough)
  const sample = text.split('\n\n')[1]?.replace(/[0-9a-f]{40,}/g, (h) => `<${h.length} hex>`).slice(0, 200);
  if (sigOk && hashOk && textOk) ok++;
  rows.push(`${name}: ${ct} tokens, ${r.answer.length} chars, ${events} events, stream ${bytes.length} B (${hexChars} hex), brotli ${br} B -> base64url ${b64len(br)}, bytes floor ~${Math.round(floor)} B -> ${b64len(floor)}; per token ${(bytes.length / Math.max(1, ct)).toFixed(0)} B raw, ${(br / Math.max(1, ct)).toFixed(0)} B brotli; key ${keyJson} B; signature ${sigOk ? 'ok' : 'MISSING/BAD'}, hash ${hashOk ? 'ok' : 'BAD'}, opened ${textOk ? 'same text' : 'DIFFERENT: ' + opened.slice(0, 60)}`);
  if (name === 'short') rows.push(`  event shape: ${sample}`);
}
for (const l of rows) console.log(l);
const line = `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: live requests (U-share-proof), ${ASK.length} asked, operator grant ${grant}/${OPERATOR_DAILY_LIMIT} today: ${model}, size measurement; ${ok}/${ASK.length} opened with the answer key alone and matched the enclave-signed hash\n`;
if (grant) fs.appendFileSync(PROGRESS, line);
process.exit(ok === ASK.length ? 0 : 1);
