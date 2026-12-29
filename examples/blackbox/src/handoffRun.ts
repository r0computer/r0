// HANDOFF: the parts that talk to r0 and to Base: the seal (one last short call), the stamp (paid timestamp), the real
// checks for `open`, and `handoff-demo`, which plays both agents on the public free credits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Receipt } from '../../../packages/attest/src/receipt.ts';
import { DEFAULT_API } from './box.ts';
import { sealQuestion, planPack, writePack, openHandoff, type VerifyDeps } from './handoff.ts';

export const MODEL = 'Qwen/Qwen3.6-35B-A3B-FP8';

/** How the calls are paid: R0_CODE (a credit code), R0_CREDITS_FILE (credits, one per line), R0_PRIVATE_KEY_FILE (a
 *  wallet), or else the public free tier. */
const clients = new Map<string, Promise<any>>();
export function client(api = DEFAULT_API) {
  // one client per run: a second one would hold the same credits list and send credits already spent
  if (!clients.has(api)) clients.set(api, makeClient(api));
  return clients.get(api)!;
}
async function makeClient(api: string) {
  const { R0 } = await import('../../../packages/cli/src/client.ts');
  const e = process.env;
  if (e.R0_CODE) return new R0({ api, code: e.R0_CODE });
  if (e.R0_CREDITS_FILE) return new R0({ api, credits: fs.readFileSync(e.R0_CREDITS_FILE, 'utf8').split(/\s+/).filter(Boolean), creditsFile: false });
  if (e.R0_PRIVATE_KEY_FILE) return new R0({ api, privateKey: fs.readFileSync(e.R0_PRIVATE_KEY_FILE, 'utf8').trim() });
  return new R0({ api, free: true });
}

/** The seal: one short call whose question carries the fingerprint; its receipt (kept in seal.json) covers that text,
 *  and r0 puts the receipt into its next batch on Base. */
export async function sealWithR0(dir: string, hash: string, api = DEFAULT_API): Promise<Receipt> {
  const r0 = await client(api);
  const res: any = await r0.chat.completions.create({ model: MODEL, max_tokens: 200, reasoning_effort: 'none', temperature: 0, messages: [{ role: 'user', content: sealQuestion(hash) }] } as any);
  const rc = res.r0?.receipt as Receipt | undefined;
  if (!rc?.content || !rc.salt) throw new Error('the seal call came back without a full receipt; nothing is sealed');
  fs.writeFileSync(path.join(dir, 'seal.json'), JSON.stringify(rc, null, 2) + '\n');
  return rc;
}

/** The stamp, for work made on any other model: r0's paid timestamp (x402) of the fingerprint alone. */
export async function stampWithNotary(dir: string, hash: string, o: { keyFile: string; network?: 'base' | 'base-sepolia'; api?: string }) {
  const { paidNotary } = await import('../../../packages/cli/src/paidJobs.ts');
  const k = fs.readFileSync(o.keyFile, 'utf8').trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(k)) throw new Error('the key file must hold a wallet key: 64 hex characters');
  const r = await paidNotary({ api: o.api ?? DEFAULT_API, privateKey: (k.startsWith('0x') ? k : '0x' + k) as `0x${string}`, hash, network: o.network });
  fs.writeFileSync(path.join(dir, 'stamp.json'), JSON.stringify(r.result, null, 2) + '\n');
  return r;
}

/** The real checks: the SDK's receipt check and notary check, each read fresh (a batch can land while we wait). */
export async function realDeps(o: { api?: string; waitMs?: number; log?: (l: string) => void } = {}): Promise<VerifyDeps> {
  const { verifyReceiptFile, verifyNotary } = await import('../../../packages/cli/src/sdk.ts');
  const api = o.api ?? DEFAULT_API;
  return {
    receipt: (r) => verifyReceiptFile(r, { api }) as any,
    stamp: (note) => verifyNotary(note as any, { api }) as any,
    waitMs: o.waitMs, log: o.log,
  };
}

// ---------- handoff-demo ----------
const WRITE_TOOL = [{ type: 'function', function: { name: 'write_file', description: 'Write one text file into the work folder.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'file name, such as leap.mjs' }, content: { type: 'string', description: 'the whole text of the file' } }, required: ['path', 'content'] } } }];
const ASK_A = 'Write two small files with the write_file tool, one call per file. leap.mjs: an ES module that exports isLeapYear(year), true for leap years in the Gregorian calendar. leap.test.mjs: imports isLeapYear from ./leap.mjs, checks 2000, 1900, 2024 and 2023 with node:assert/strict, and prints "ok" when all pass. Plain JavaScript, no other packages.';
const askB = (leap: string) => `Another agent handed over this file, leap.mjs:\n\n${leap}\n\nBuild on it. Write two files with the write_file tool, one call per file. days.mjs: an ES module that imports isLeapYear from ./leap.mjs and exports daysInYear(year), 366 or 365. days.test.mjs: imports daysInYear from ./days.mjs, checks 2000, 1900 and 2024 with node:assert/strict, and prints "ok" when all pass. Do not change leap.mjs.`;

/** One agent's turn: ask, carry out its write_file calls in its own folder, keep the receipt in its box. */
async function agentTurn(r0: any, who: string, ask: string, work: string, box: string, log: (s: string) => void): Promise<string[]> {
  const res: any = await r0.chat.completions.create({ model: MODEL, max_tokens: 1200, reasoning_effort: 'none', temperature: 0, tools: WRITE_TOOL, tool_choice: 'required', messages: [{ role: 'user', content: ask }] });
  const rc = res.r0?.receipt as Receipt | undefined;
  if (rc) fs.appendFileSync(box, JSON.stringify({ at: rc.core.answeredAt, model: rc.core.model, receipt: rc }) + '\n');
  const wrote: string[] = [];
  for (const c of res.choices?.[0]?.message?.tool_calls ?? []) {
    let a: any; try { a = JSON.parse(c.function?.arguments ?? ''); } catch { continue; }
    const name = path.basename(String(a?.path ?? ''));
    if (c.function?.name !== 'write_file' || !/^[\w.-]+$/.test(name) || typeof a.content !== 'string') continue;
    fs.writeFileSync(path.join(work, name), a.content); wrote.push(name);
  }
  log(`${who}: asked ${MODEL} on r0 (the enclave was checked first); it wrote ${wrote.join(' and ') || 'nothing'}${rc ? ', receipt kept in its box' : ' (no receipt)'}.`);
  return wrote;
}
function runTest(work: string, file: string, who: string, log: (s: string) => void): boolean {
  try { const out = execFileSync(process.execPath, [file], { cwd: work, timeout: 20_000, encoding: 'utf8' }).trim(); log(`${who}: node ${file} -> ${out.split('\n').pop() || '(no output)'}`); return true; }
  catch (e: any) { log(`${who}: node ${file} failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`); return false; }
}

export async function demo(o: { api?: string; dir?: string; log?: (s: string) => void } = {}): Promise<number> {
  const log = o.log ?? console.log, api = o.api ?? DEFAULT_API, t0 = Date.now();
  const secs = () => `${Math.round((Date.now() - t0) / 1000)} s`;
  const root = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-demo-'));
  const A = path.join(root, 'agent-a'), B = path.join(root, 'agent-b');
  for (const d of [A, B]) fs.mkdirSync(path.join(d, 'work'), { recursive: true });
  log('Two agents with different owners hand work to each other. The one that receives checks the record of how it was');
  log('made (its "black box") before it builds on it. Every model call goes to an open model in a hardware enclave through');
  log(`r0 and comes back with a signed receipt. Folder: ${root}\n`);
  const r0 = await client(api);

  log('1. Agent A writes a small piece of code with a test.');
  const wa = await agentTurn(r0, 'Agent A', ASK_A, path.join(A, 'work'), path.join(A, 'box.jsonl'), log);
  if (!wa.includes('leap.mjs') || !wa.includes('leap.test.mjs')) { log('Agent A did not write both files; the demo stops here.'); return 3; }
  runTest(path.join(A, 'work'), 'leap.test.mjs', 'Agent A', log);

  log('\n2. Agent A packs the work for agent B and seals it on Base.');
  const packA = path.join(root, 'handoff-1');
  const planA = planPack([path.join(A, 'work')], path.join(A, 'box.jsonl'));
  log(`Agent A: the pack holds the text of ${planA.calls} call${planA.calls === 1 ? '' : 's'} (what was asked and answered), so agent B can read it.`);
  const { hash: hA } = writePack({ plan: planA, out: packA, from: 'agent-a', to: 'agent-b', text: 'work', seal: 'r0' });
  await sealWithR0(packA, hA, api);
  log(`Agent A: handoff fingerprint ${hA}, sent in one last short call; its receipt goes into r0's next batch on Base.`);

  log('\n3. Agent B opens the handoff and checks it before building on it (it waits for the batch, usually about a minute).');
  const deps = await realDeps({ api, waitMs: 150_000, log });
  const openA = await openHandoff(packA, deps);
  for (const l of openA.lines) log('   ' + l);
  if (openA.code !== 0) { log(`\nAgent B does not build on it (exit ${openA.code}). ${secs()}`); return openA.code; }

  log('\n4. Agent B builds on it, with its own box.');
  fs.cpSync(path.join(packA, 'work'), path.join(B, 'work'), { recursive: true });
  const wb = await agentTurn(r0, 'Agent B', askB(fs.readFileSync(path.join(B, 'work', 'leap.mjs'), 'utf8')), path.join(B, 'work'), path.join(B, 'box.jsonl'), log);
  if (wb.includes('days.test.mjs')) runTest(path.join(B, 'work'), 'days.test.mjs', 'Agent B', log);
  const packB = path.join(root, 'handoff-2');
  const planB = planPack([path.join(B, 'work')], path.join(B, 'box.jsonl'), packA);
  const { hash: hB } = writePack({ plan: planB, out: packB, from: 'agent-b', to: 'agent-c', text: 'work', seal: 'r0', before: packA });
  await sealWithR0(packB, hB, api);
  log(`Agent B: packed its work on top of A's handoff (a chain of two), fingerprint ${hB}, sealed.`);

  log('\n5. Someone changes one character of the work agent A handed over, and opens it again.');
  const f = path.join(packA, 'work', 'leap.mjs'), text = fs.readFileSync(f, 'utf8');
  const at = text.search(/\d/) >= 0 ? text.search(/\d/) : 0;
  fs.writeFileSync(f, text.slice(0, at) + (text[at] === '4' ? '5' : '4') + text.slice(at + 1));
  const bad = await openHandoff(packA, { ...deps, waitMs: 0 });
  for (const l of bad.lines.filter((l) => /FAIL|Result/.test(l))) log('   ' + l);
  log(`   (open exits with ${bad.code})`);

  log(`\nDone in ${secs()}. Four calls on r0 (A's code, A's seal, B's code, B's seal). Open the second handoff yourself:`);
  log(`   node blackbox.mjs open ${packB}`);
  return bad.code === 1 ? 0 : 1;
}

