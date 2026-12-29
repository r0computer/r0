// r0 code: /proof, what the enclave check found and when (CODE-proof). Every request is checked again by the SDK before
// it is sent; the outcome of each single check is signed into that request's receipt (id and status only). The
// technical values come from r0 code's own full check (models.verify) of the same enclave, which also holds the raw
// evidence. A check that was skipped is never shown as passed.
import { visible } from './visible.ts';

export interface Check { id: string; label?: string; status: string; detail?: string; by?: string }
/** A full enclave check (models.verify): every check with its values, and the raw evidence. */
export interface FullCheck { state: string; provider: string; model: string; verifiedAt?: string; checks: Check[]; measurement?: string; teeType?: string; reason?: string; raw?: unknown }
/** The check the SDK ran for one request, as the reply reports it (its receipt carries each check's outcome). */
export interface RequestCheck { state: string; provider: string; measurement?: string; verifiedAt?: string; answeredAt?: string; quoteHash?: string; receiptHash?: string;
  checks?: { id: string; status: string }[]; keyLog?: { size: number; root: string }; engine?: string; receipt?: unknown;
  /** filled in by the agent: which request of this session, with which model */ n?: number; model?: string }

/** Text from r0 or the provider, made safe to print (as shown() in cli.ts): control characters and direction marks
 *  as visible codes. */
export const safe = (v: unknown) => visible(String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (ch) => { const n = ch.charCodeAt(0); return n < 0x100 ? `\\x${n.toString(16).padStart(2, '0')}` : `\\u${n.toString(16).padStart(4, '0')}`; }));

const STATUS: Record<string, string> = { pass: 'passed', warn: 'warning', skip: 'not checked', fail: 'failed' };
export const statusWord = (s: string) => (Object.hasOwn(STATUS, s) ? STATUS[s] : undefined) ?? `unknown (${safe(s).slice(0, 20)})`;

/** The receipt's "id:status,id:status" list. */
export function parseChecked(s: unknown): { id: string; status: string }[] | undefined {
  if (typeof s !== 'string' || !s) return undefined;
  const out = s.split(',').map((x) => { const i = x.lastIndexOf(':'); return { id: x.slice(0, i), status: x.slice(i + 1) }; }).filter((c) => c.id && c.status);
  return out.length ? out : undefined;
}
/** Receipt ids are lower case, other characters as '-', at most 20 long (attest/src/receipt.ts checkedFrom). */
const receiptId = (id: string) => id.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 20) || 'check';

/** Local date and time with the offset, the same on every system: 2026-12-25 14:02:11 (UTC+3). */
export function localTime(iso: string | undefined, short = false): string {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return 'unknown time';
  const p = (n: number) => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  if (short) return t;
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${t} (UTC${off ? `${off > 0 ? '+' : '-'}${Math.floor(a / 60)}${a % 60 ? ':' + p(a % 60) : ''}` : ''})`;
}

/** Wraps to `width` columns; the first line starts after `first`, the others after `indent` spaces. Long words
 *  (hashes) are cut. */
export function wrap(text: string, width: number, indent = 0, first = ''): string[] {
  text = safe(text);
  const w = Math.max(20, width), room = (l: string[]) => w - (l.length ? indent : first.length);
  const lines: string[] = []; let cur = '';
  const push = () => { lines.push(cur); cur = ''; };
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    while (word.length > room(lines)) { if (cur) push(); const r = room(lines); lines.push(word.slice(0, r)); word = word.slice(r); }
    if (!cur) cur = word; else if (cur.length + 1 + word.length <= room(lines)) cur += ' ' + word; else { push(); cur = word; }
  }
  if (cur || !lines.length) push();
  return lines.map((l, i) => (i === 0 ? first : ' '.repeat(indent)) + l);
}

type Paint = { green: (s: string) => string; yellow: (s: string) => string; red: (s: string) => string; dim: (s: string) => string };
const plain: Paint = { green: (s) => s, yellow: (s) => s, red: (s) => s, dim: (s) => s };

export interface ProofInput { model: string; shielded?: boolean; full?: FullCheck; req?: RequestCheck; width: number; paint?: Paint;
  /** the whole technical value of every check (for /proof save); in the terminal they are cut at 3 lines */ fullValues?: boolean }

/** The /proof report, one string per line. */
export function proofLines(p: ProofInput): string[] {
  const c = p.paint ?? plain, W = Math.max(20, p.width), out: string[] = [];
  const say = (s: string, indent = 0, first = '', paint = (x: string) => x) => out.push(...wrap(s, W, indent, first).map(paint));
  const note = (s: string) => say(s, 0, '', c.dim);
  if (p.shielded) {
    say(`Shielded mode: there is no enclave check. The provider of ${p.model} reads what r0 code sends; nothing about it is checked in hardware.`);
    say('/model picks a Verified model: those are checked before every request, and /proof then shows each check.');
    return out;
  }
  const { full, req } = p;
  const result = (s: string) => (s === 'verified' ? 'verified' : s === 'degraded' ? 'partly verified (passed with a warning)' : s === 'demo' ? 'demo (not real hardware)' : `did not pass (${safe(s).slice(0, 40)})`);
  if (!full && !req) {
    say('No enclave check yet. r0 code checks the enclave before the first request is sent; ask something, then type /proof again.');
    return out;
  }
  // The values under each line are shown only when the full check saw the same enclave as the request.
  const sameEnclave = !!full && (!req || (full.model === (req.model ?? full.model) && (!req.measurement || !full.measurement || req.measurement === full.measurement)));
  let lines: Check[];
  if (req) {
    say('What was checked for the latest request');
    say(req.verifiedAt ? `Request ${req.n ?? '?'}, checked at ${localTime(req.verifiedAt)}, just before it was sent.` : `Request ${req.n ?? '?'}, answered at ${localTime(req.answeredAt)} (the time of its check did not come back with it).`);
    say('r0 code checks the enclave again before every request; this is the newest check, not only the one at the start.');
  } else {
    say('What was checked at the start (no request sent yet)');
    say(`Checked at ${localTime(full!.verifiedAt)}. Every request is checked again before it is sent; after the first one, /proof shows the newest check.`);
  }
  out.push('');
  const kv = (k: string, v: string | undefined) => { if (v) say(v, 10, k.padEnd(10)); };
  kv('Model', req?.model ?? full?.model ?? p.model);
  kv('Provider', req?.provider || full?.provider);
  { const st = req?.state ?? full!.state, paint = st === 'verified' ? c.green : st === 'degraded' || st === 'demo' ? c.yellow : c.red;
    say(result(st), 10, 'Result'.padEnd(10), (l) => l.slice(0, 10) + paint(l.slice(10))); }
  kv('TEE', full && sameEnclave ? full.teeType : undefined);
  kv('Enclave', req?.measurement ?? full?.measurement);
  kv('Quote', req?.quoteHash);
  kv('Receipt', req?.receiptHash);
  out.push('');
  if (req?.checks) {
    const byId = new Map((full?.checks ?? []).map((x) => [receiptId(x.id), x]));
    lines = req.checks.map((x) => { const f = byId.get(x.id); return { id: x.id, status: x.status, label: f?.label, ...(sameEnclave && f ? { detail: f.detail, by: f.by } : {}) }; });
    say('Checks of this request (their outcome is signed into its receipt):');
    if (sameEnclave && full) note(`The values under each line are from r0 code's full check of the same enclave at ${localTime(full.verifiedAt, true)}; /proof save has them in full with the raw evidence.`);
    else if (full) note(`No values under the lines: r0 code's last full check (${localTime(full.verifiedAt, true)}) saw a different enclave or model.`);
  } else if (req && full) {
    lines = full.checks;
    say(`This request's single checks did not come back with it (no receipt); its result was ${req.state}. The lines below are from r0 code's full check at ${localTime(full.verifiedAt, true)}${sameEnclave ? ' of the same enclave' : ', which saw a different enclave'}:`);
  } else if (req) {
    lines = [];
    say(`This request's single checks did not come back with it (no receipt); its result was ${req.state}.`);
  } else lines = full!.checks;
  // In the file (/proof save) each value stays whole on one line.
  const COL = 13, IND = W < 60 ? 2 : COL; // narrow terminals: continuation lines start near the left edge
  const paintWord = (s: string) => { const w = statusWord(s).padEnd(COL - 1); return s === 'pass' ? c.green(w) : s === 'warn' ? c.yellow(w) : s === 'fail' ? c.red(w) : c.dim(w); };
  const n = { pass: 0, warn: 0, skip: 0, fail: 0, other: 0 };
  for (const x of lines) {
    n[(Object.hasOwn(STATUS, x.status) ? x.status : 'other') as keyof typeof n]++;
    const label = x.label ?? x.id.replace(/-/g, ' ');
    const first = wrap(label, W, IND, ' '.repeat(COL));
    out.push(paintWord(x.status) + ' ' + first[0].slice(COL), ...first.slice(1));
    const tech = [x.detail, x.by && x.by !== 'your device' ? `by ${x.by}` : ''].filter(Boolean).join('; ');
    if (tech) { const TI = W < 60 ? 4 : COL; let t = p.fullValues ? [' '.repeat(TI) + safe(tech)] : wrap(tech, W, TI, ' '.repeat(TI)); if (!p.fullValues && t.length > 3) { t = t.slice(0, 3); t[2] = t[2].slice(0, Math.max(TI, W - 1)) + '…'; } out.push(...t.map(c.dim)); }
  }
  if (lines.length) {
    out.push('');
    say(`${n.pass} passed, ${n.warn} warning${n.warn === 1 ? '' : 's'}, ${n.skip} not checked, ${n.fail} failed${n.other ? `, ${n.other} unknown` : ''}.`);
    if (n.skip) note('Not checked: r0 could not check it, so it is not counted as passed.');
  }
  if (!p.fullValues) note('/proof save writes this report with the raw evidence to a file (asks first).');
  return out;
}

/** What /proof save writes: the report with every value, then the raw evidence as JSON. A name ending in .json gets
 *  one JSON object. The receipt is kept without the conversation (content and salt are dropped). */
export function proofFile(p: Omit<ProofInput, 'width' | 'paint' | 'fullValues'>, name: string): string {
  const lines = proofLines({ ...p, width: 100, fullValues: true });
  const evidence = { model: p.model, latestRequest: p.req ?? null, fullCheck: p.full?.raw ?? p.full ?? null };
  if (/\.json$/i.test(name)) return JSON.stringify({ kind: 'r0-code-proof', v: 1, report: lines, ...evidence }, null, 2) + '\n';
  return lines.join('\n') + '\n\nRaw evidence (JSON): the latest request as it came back (its receipt without the conversation) and r0 code\'s full check with the enclave report it checked.\n' + JSON.stringify(evidence, null, 2) + '\n';
}

/** A receipt to keep in a file: without the conversation and its salt. */
export function receiptWithoutText(r: any): unknown {
  if (!r || typeof r !== 'object') return undefined;
  const { content: _c, salt: _s, ...rest } = r;
  return rest;
}
