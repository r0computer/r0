// HANDOFF: two agents with different owners pass work to each other. The one that hands over packs the work files, the
// receipts of the calls that made them and handoff.json (a fingerprint of every file, the receipt hashes in order, from,
// to, time and the handoff it built on). The fingerprint of handoff.json goes to Base: through one last short call on
// r0 (its receipt covers the text that carries the fingerprint, and the receipt goes into r0's batch), or through a paid
// timestamp for work made on any other model (then there is no box, only the stamp). The one that receives opens the
// folder and checks all of it before building on it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Receipt } from '../../../packages/attest/src/receipt.ts';
import type { AnchorOutcome } from '../../../packages/attest/src/anchorCheck.ts';
import { readEntries, short, when, baseWords, txLink } from './box.ts';

export const KIND = 'r0-handoff';
export interface FileMark { path: string; sha256: string }
export interface Handoff { kind: typeof KIND; v: 1; from: string; to: string; at: string; files: FileMark[]; receipts: string[]; builtOn: string | null; text: 'work' | 'none'; seal: 'r0' | 'stamp' }

export const sha256 = (b: Buffer | string) => '0x' + crypto.createHash('sha256').update(b).digest('hex');
/** The fingerprint of a handoff: SHA-256 of handoff.json exactly as written. */
export const handoffHash = (dir: string) => sha256(fs.readFileSync(path.join(dir, 'handoff.json')));
/** The text of the last short call that carries the fingerprint; open looks for exactly this line in the seal receipt. */
export const sealLine = (hash: string) => `r0-handoff ${hash}`;
export const sealQuestion = (hash: string) => `Seal for a handoff of work between two agents: ${sealLine(hash)}. Reply with the one word: sealed.`;

// ---------- where a file came from ----------
type Msg = { role: string; content: string };
interface Call { name: string; args: string; parsed?: Record<string, unknown> }
/** The answer of one receipt: its text and the tool calls it made (toolCalls.ts writes them as "[tool calls] <json>"). */
export function answerParts(r: Receipt): { text: string; calls: Call[] } {
  const a = String(r.content?.answer ?? '');
  const m = /(?:^|\n)\[tool calls\] (\[.*\])\s*$/s.exec(a);
  if (!m) return { text: a, calls: [] };
  let calls: Call[] = [];
  try {
    calls = (JSON.parse(m[1]) as { function?: { name?: string; arguments?: string } }[]).map((c) => {
      const args = String(c.function?.arguments ?? '');
      let parsed: Record<string, unknown> | undefined;
      try { const j = JSON.parse(args); if (j && typeof j === 'object') parsed = j; } catch { /* the model's own text */ }
      return { name: String(c.function?.name ?? '?'), args, parsed };
    });
  } catch { /* not readable: no calls */ }
  return { text: a.slice(0, m.index), calls };
}
const PATH_KEYS = ['path', 'file', 'filename', 'file_path', 'filePath', 'name'], TEXT_KEYS = ['content', 'contents', 'text', 'code', 'body', 'data'];
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
const sameText = (a: string, b: string) => a.replace(/\r\n/g, '\n').replace(/\s+$/, '') === b.replace(/\r\n/g, '\n').replace(/\s+$/, '');
/** Did this call write exactly this file? The path ends the same way and the text is the same (line ends aside). */
export function wroteFile(c: Call, rel: string, text: string): boolean {
  if (!c.parsed) return false;
  const p = PATH_KEYS.map((k) => c.parsed![k]).find((v) => typeof v === 'string') as string | undefined;
  const t = TEXT_KEYS.map((k) => c.parsed![k]).find((v) => typeof v === 'string') as string | undefined;
  if (p === undefined || t === undefined) return false;
  const a = norm(p), b = norm(rel);
  return (a === b || b.endsWith('/' + a) || a.endsWith('/' + b)) && sameText(t, text);
}
export const callWords = (c: Call) => `${c.name}(${short(c.args, 90)})`;

export type Source = { how: 'tool'; receipt: number; call: Call } | { how: 'answer'; receipt: number } | { how: 'carried'; from: string } | { how: 'none' };
/** For one file: written by a tool call in an answer, word for word in an answer, unchanged from the handoff it built on,
 *  or not in the box. `receipts` in box order; the first answer that holds it wins. */
export function sourceOf(rel: string, text: string, receipts: Receipt[], before?: { handoff: Handoff; sha: string }): Source {
  for (let i = 0; i < receipts.length; i++) {
    const { calls } = answerParts(receipts[i]);
    const c = calls.find((x) => wroteFile(x, rel, text));
    if (c) return { how: 'tool', receipt: i, call: c };
  }
  const body = text.replace(/\r\n/g, '\n').trim();
  if (body.length >= 1) for (let i = 0; i < receipts.length; i++) if (answerParts(receipts[i]).text.replace(/\r\n/g, '\n').includes(body)) return { how: 'answer', receipt: i };
  if (before && before.handoff.files.some((f) => norm(f.path) === norm(rel) && f.sha256 === before.sha)) return { how: 'carried', from: before.handoff.from };
  return { how: 'none' };
}

// ---------- pack ----------
/** Things that look like a key or a token. A pack can carry the conversation, so it stops when one is in the text. */
const SECRET: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key block'],
  [/\b(sk|rk|pk)-[A-Za-z0-9_-]{16,}/, 'an API key (sk-...)'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\br0c-[A-Za-z0-9-]{8,}/, 'an r0 credit code'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}/, 'a bearer token'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a signed token (JWT)'],
  [/(?<![0-9a-fA-Fx])(0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/, 'a 64-hex value (a private key looks like this)'],
  [/\b(seed|mnemonic|recovery)\s*(phrase|words)?\s*[:=]\s*(?:[a-z]{3,8}\s+){11,}/i, 'a recovery phrase'],
];
export function findSecret(text: string): string | undefined { for (const [re, what] of SECRET) if (re.test(text)) return what; return undefined; }

/** The work files: each argument is a file or a folder (taken whole, hidden files and node_modules left out). */
export function listWork(args: string[], cwd = process.cwd()): { abs: string; rel: string }[] {
  const out: { abs: string; rel: string }[] = [];
  const walk = (abs: string, rel: string) => {
    const st = fs.statSync(abs);
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) if (!n.startsWith('.') && n !== 'node_modules') walk(path.join(abs, n), rel ? `${rel}/${n}` : n); }
    else if (st.isFile()) out.push({ abs, rel });
  };
  for (const a of args) {
    const abs = path.resolve(cwd, a);
    if (!fs.existsSync(abs)) throw new Error(`${a}: no such file or folder`);
    const st = fs.statSync(abs);
    walk(abs, st.isDirectory() ? '' : path.basename(abs));
  }
  const seen = new Set<string>();
  for (const f of out) { if (seen.has(f.rel)) throw new Error(`two work files would both be called ${f.rel}`); seen.add(f.rel); }
  if (!out.length) throw new Error('no work files given');
  return out;
}

export interface PackPlan { files: { abs: string; rel: string; sha256: string; text: string }[]; receipts: Receipt[]; calls: number; secret?: { what: string; receipt: number } }
/** What a pack would hold: the files, and the receipts of the calls they came from (in box order). */
export function planPack(work: string[], boxFile: string | undefined, before?: string, cwd = process.cwd()): PackPlan {
  const files = listWork(work, cwd).map((f) => { const b = fs.readFileSync(f.abs); return { ...f, sha256: sha256(b), text: b.toString('utf8') }; });
  const all = boxFile ? readEntries(boxFile).filter((e) => e.receipt).map((e) => e.receipt!) : [];
  const prev = before ? readHandoff(before) : undefined;
  const used = new Set<number>();
  for (const f of files) { const s = sourceOf(f.rel, f.text, all, prev ? { handoff: prev, sha: f.sha256 } : undefined); if (s.how === 'tool' || s.how === 'answer') used.add(s.receipt); }
  const receipts = all.filter((_, i) => used.has(i));
  let secret: PackPlan['secret'];
  receipts.forEach((r, i) => {
    if (secret) return;
    const text = [...((r.content?.messages ?? []) as Msg[]).map((m) => m.content), r.content?.answer ?? '', r.content?.reasoning ?? ''].join('\n');
    const what = findSecret(text);
    if (what) secret = { what, receipt: i + 1 };
  });
  return { files, receipts, calls: receipts.length, secret };
}

/** Receipts with the text taken out: hashes and signatures only (`--text none`). */
export const hashesOnly = (r: Receipt): Receipt => { const { content, salt, ...rest } = r as any; return rest; };

export function readHandoff(dir: string): Handoff {
  let j: any;
  try { j = JSON.parse(fs.readFileSync(path.join(dir, 'handoff.json'), 'utf8')); } catch { throw new Error(`${dir} has no readable handoff.json`); }
  if (j?.kind !== KIND || j.v !== 1 || !Array.isArray(j.files) || !Array.isArray(j.receipts)) throw new Error(`${dir}/handoff.json is not an r0 handoff`);
  return j as Handoff;
}

/** Writes the folder: work/ (the files), box.jsonl (the receipts, unless the seal is a stamp), previous/ (the handoff it
 *  built on, whole, so a chain can be checked to its start) and handoff.json. Returns the fingerprint. */
export function writePack(o: { plan: PackPlan; out: string; from: string; to: string; text: 'work' | 'none'; seal: 'r0' | 'stamp'; before?: string; now?: Date }): { hash: string; handoff: Handoff } {
  if (fs.existsSync(o.out) && fs.readdirSync(o.out).length) throw new Error(`${o.out} is not empty; give a new folder`);
  fs.mkdirSync(path.join(o.out, 'work'), { recursive: true });
  for (const f of o.plan.files) { const dst = path.join(o.out, 'work', f.rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(f.abs, dst); }
  const receipts = o.seal === 'stamp' ? [] : o.plan.receipts.map((r) => (o.text === 'none' ? hashesOnly(r) : r));
  if (receipts.length) fs.writeFileSync(path.join(o.out, 'box.jsonl'), receipts.map((r) => JSON.stringify({ at: r.core.answeredAt, model: r.core.model, receipt: r })).join('\n') + '\n');
  let builtOn: string | null = null;
  if (o.before) { builtOn = handoffHash(o.before); fs.cpSync(o.before, path.join(o.out, 'previous'), { recursive: true }); }
  const handoff: Handoff = { kind: KIND, v: 1, from: o.from, to: o.to, at: (o.now ?? new Date()).toISOString(), files: o.plan.files.map((f) => ({ path: f.rel, sha256: f.sha256 })),
    receipts: receipts.map((r) => r.receiptHash), builtOn, text: o.text, seal: o.seal };
  fs.writeFileSync(path.join(o.out, 'handoff.json'), JSON.stringify(handoff, null, 2) + '\n');
  return { hash: handoffHash(o.out), handoff };
}

// ---------- open ----------
export interface VerifyDeps {
  /** r0's signatures, the text against its hash and the batch on Base (verifyReceiptFile in the SDK) */
  receipt: (r: Receipt) => Promise<{ ok: boolean; checks: { id: string; status: string; label: string; detail?: string }[]; anchor?: AnchorOutcome }>;
  /** a paid timestamp: is the hash in a batch on Base, and is the note r0's (verifyNotary in the SDK) */
  stamp: (note: unknown) => Promise<{ hash: string; outcome: AnchorOutcome; noteValid?: boolean }>;
  /** wait this long (ms) for a seal or stamp that is not on Base yet; checks again every `every` ms */
  waitMs?: number; every?: number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void;
}
export const LIMITS = [
  'It does not show that the work is right or safe: only where it came from and that it has not changed.',
  'It does not show that these were the only calls the other agent made, or what it was told outside them.',
  'It does not show what a tool did outside the model, unless its result came back into a later call in the box.',
];
const STAMP_SAYS = 'A stamp shows only that this exact work existed at that minute and has not changed since; it does not show how it was made.';

type Level = 0 | 1 | 3;
const worse = (a: Level, b: Level): Level => (a === 1 || b === 1 ? 1 : a === 3 || b === 3 ? 3 : 0);
const anchorLevel = (o?: AnchorOutcome): Level => (!o ? 3 : o.state === 'anchored' ? 0 : o.state === 'mismatch' ? 1 : 3);

/** Checks a handoff folder and says, for each file, where it came from. Exit code: 0 good, 1 changed or failed, 3 could
 *  not check (a batch not on Base yet, a node or r0 not reachable, the handoff it built on missing). */
export async function openHandoff(dir: string, d: VerifyDeps, depth = 0): Promise<{ code: Level; lines: string[]; hash?: string }> {
  if (depth > 0 || !d.waitMs) return openOnce(dir, d, depth);
  // A receipt or the seal can still be on its way to Base: check everything again until it is there or the time is up.
  const end = Date.now() + d.waitMs, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let res = await openOnce(dir, d, 0);
  while (res.code === 3 && Date.now() < end) { d.log?.('      waiting for the next batch on Base...'); await sleep(d.every ?? 10_000); res = await openOnce(dir, d, 0); }
  return res;
}

async function openOnce(dir: string, d: VerifyDeps, depth: number): Promise<{ code: Level; lines: string[]; hash?: string }> {
  const pad = '  '.repeat(depth), lines: string[] = [], say = (s = '') => lines.push(s ? pad + s : '');
  let h: Handoff;
  try { h = readHandoff(dir); } catch (e: any) { say(`FAIL  ${e.message}`); return { code: 1, lines }; }
  const hash = handoffHash(dir);
  let code: Level = 0;
  const mark = (l: Level) => (l === 0 ? 'ok   ' : l === 1 ? 'FAIL ' : '?    ');
  const row = (l: Level, s: string) => { code = worse(code, l); say(`${mark(l)} ${s}`); };
  say(`Handoff from ${h.from} to ${h.to}, made ${when(h.at)}`);
  say(`fingerprint ${hash}`);
  say();

  // 1) the files
  const texts = new Map<string, string>();
  const bad: string[] = [];
  for (const f of h.files) {
    const p = path.join(dir, 'work', f.path);
    if (!p.startsWith(path.join(dir, 'work') + path.sep)) { bad.push(`${f.path} (a path outside the work folder)`); continue; }
    let b: Buffer;
    try { b = fs.readFileSync(p); } catch { bad.push(`${f.path} is missing`); continue; }
    if (sha256(b) !== f.sha256) bad.push(`${f.path} has changed since the handoff`);
    else texts.set(f.path, b.toString('utf8'));
  }
  const listed = new Set(h.files.map((f) => norm(f.path)));
  const extra = fs.existsSync(path.join(dir, 'work')) ? (fs.readdirSync(path.join(dir, 'work'), { recursive: true }) as string[]).map((x) => norm(String(x))).filter((x) => fs.statSync(path.join(dir, 'work', x)).isFile() && !listed.has(x)) : [];
  for (const x of extra) bad.push(`${x} was added after the handoff`);
  if (bad.length) row(1, `the work does not match handoff.json: ${bad.join('; ')}`);
  else row(0, `${h.files.length} work file${h.files.length === 1 ? '' : 's'} match their fingerprints in handoff.json`);

  // 2) the receipts in the box
  const entries = readEntries(path.join(dir, 'box.jsonl'));
  const receipts = entries.filter((e) => e.receipt).map((e) => e.receipt!);
  const order = receipts.map((r) => r.receiptHash);
  if (entries.some((e) => !e.receipt)) row(1, `box.jsonl has a line that is not an r0 answer receipt (line ${entries.find((e) => !e.receipt)!.n})`);
  if (order.join() !== h.receipts.join()) {
    const foreign = order.filter((x) => !h.receipts.includes(x)), gone = h.receipts.filter((x) => !order.includes(x));
    row(1, `the receipts in box.jsonl are not the ones handoff.json lists${foreign.length ? `: ${foreign.length} receipt${foreign.length === 1 ? ' is' : 's are'} not from this handoff (${foreign.map((x) => x.slice(0, 10) + '…').join(', ')})` : ''}${gone.length ? `; ${gone.length} listed receipt${gone.length === 1 ? ' is' : 's are'} missing` : ''}${!foreign.length && !gone.length ? ': the order differs' : ''}`);
  }
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i], tag = `answer ${i + 1} (${r.core.model}, ${when(r.core.answeredAt)})`;
    let res;
    try { res = await d.receipt(r); } catch (e: any) { row(3, `${tag}: could not check: ${short(String(e?.message ?? e), 100)}`); continue; }
    const failed = res.checks.filter((c) => c.status === 'fail');
    if (failed.length) { row(1, `${tag}: ${failed.map((c) => `failed check: ${c.label}${c.detail ? ` (${short(c.detail, 100)})` : ''}`).join('; ')}`); continue; }
    const l = anchorLevel(res.anchor);
    row(l, `${tag}: signed by r0 and by the enclave, ${r.content ? 'text unchanged' : 'hashes only (no text in this pack)'}; on Base: ${res.anchor ? baseWords(res.anchor) : 'not checked'}`);
  }

  // 3) the seal: this handoff's fingerprint on Base
  const sealFile = path.join(dir, 'seal.json'), stampFile = path.join(dir, 'stamp.json');
  if (fs.existsSync(sealFile)) {
    let s: Receipt | undefined;
    try { s = JSON.parse(fs.readFileSync(sealFile, 'utf8')); } catch { /* below */ }
    const carries = !!s?.content && ((s.content.messages ?? []) as Msg[]).some((m) => m.role === 'user' && m.content.includes(sealLine(hash)));
    if (!s?.core) row(1, 'seal.json is not readable');
    else if (!carries) row(1, `the seal does not carry this handoff's fingerprint: handoff.json was changed after it was sealed, or the seal belongs to another handoff`);
    else {
      try {
        const res = await d.receipt(s);
        const failed = res.checks.filter((c) => c.status === 'fail');
        if (failed.length) row(1, `the seal's receipt fails: ${failed.map((c) => c.label).join('; ')}`);
        else { const tx = res.anchor ? txLink(res.anchor) : undefined; row(anchorLevel(res.anchor), `this handoff's fingerprint is on Base, carried by one last call on r0: ${res.anchor ? baseWords(res.anchor) : 'not checked'}${tx ? `\n${pad}      transaction ${tx}` : ''}`); }
      } catch (e: any) { row(3, `the seal could not be checked: ${short(String(e?.message ?? e), 100)}`); }
    }
  } else if (fs.existsSync(stampFile)) {
    try {
      const note = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
      if (String(note?.note?.hash ?? '').toLowerCase() !== hash) row(1, `the stamp is for another fingerprint: handoff.json was changed after it was stamped`);
      else {
        const st = await d.stamp(note);
        if (st.noteValid === false) row(1, 'the stamp note is not signed by r0');
        else row(anchorLevel(st.outcome), `this handoff's fingerprint is stamped on Base: ${baseWords(st.outcome)}`);
      }
    } catch (e: any) { row(3, `the stamp could not be checked: ${short(String(e?.message ?? e), 100)}`); }
  } else row(1, 'no seal and no stamp: nothing on Base shows that this handoff was not changed after it was made');

  // 4) the handoff it built on
  let before: Handoff | undefined;
  if (h.builtOn) {
    const prev = path.join(dir, 'previous');
    if (!fs.existsSync(path.join(prev, 'handoff.json'))) row(3, `built on handoff ${h.builtOn.slice(0, 18)}…, which is not in this folder (previous/), so the chain could not be checked`);
    else if (handoffHash(prev) !== h.builtOn) row(1, `built on handoff ${h.builtOn.slice(0, 18)}…, but previous/ holds another one`);
    else {
      before = readHandoff(prev);
      const sub = await openOnce(prev, d, depth + 1);
      row(sub.code, `built on handoff ${h.builtOn.slice(0, 18)}… from ${before.from} (checked below)`);
      say();
      lines.push(...sub.lines);
    }
  }

  // 5) where each file came from
  say();
  say('Where each file came from:');
  const width = Math.min(28, Math.max(...h.files.map((f) => f.path.length)));
  for (const f of h.files) {
    const t = texts.get(f.path);
    const name = f.path.padEnd(width);
    if (t === undefined) { say(`  ${name}  (changed or missing, see above)`); continue; }
    if (h.seal === 'stamp') { say(`  ${name}  not in a box: this handoff has a stamp only`); continue; }
    if (h.text === 'none') { say(`  ${name}  cannot be shown: this pack holds hashes only (--text none)`); continue; }
    const prevSha = before?.files.find((x) => norm(x.path) === norm(f.path))?.sha256;
    const s = sourceOf(f.path, t, receipts, before && prevSha === f.sha256 ? { handoff: before, sha: f.sha256 } : undefined);
    if (s.how === 'tool') say(`  ${name}  written by a tool call in answer ${s.receipt + 1}: ${callWords(s.call)}`);
    else if (s.how === 'answer') say(`  ${name}  word for word in answer ${s.receipt + 1}`);
    else if (s.how === 'carried') say(`  ${name}  unchanged from the handoff it built on (from ${s.from})`);
    else say(`  ${name}  not in the box`);
  }
  if (h.seal === 'stamp') { say(); say(STAMP_SAYS); }
  if (depth === 0) {
    say();
    say('What this does not show:');
    for (const l of LIMITS) say(`  ${l}`);
    say();
    say(code === 0 ? 'Result: good. The work is what was handed over, and every check passed.'
      : code === 1 ? 'Result: REFUSED. Something was changed or failed a check; do not build on this work.'
        : 'Result: not checked to the end (see the ? lines). Try again later, for example when the next batch is on Base.');
  }
  return { code, lines, hash };
}
