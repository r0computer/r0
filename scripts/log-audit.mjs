#!/usr/bin/env node
// Item 104: audits the gateway's live logs against r0's logging promise (packages/gateway/src/log.ts): every line is
// a content-free JSON record with allowed keys only, minute-precision time, short values, and nothing that looks like
// an IP address, an e-mail address, a long hex or base64 value (ids, keys, tokens), or a path with an id in it. The
// error log may only hold the gateway's own startup warnings. Run by scripts/deploy.sh; prints a summary.
// Usage: node scripts/log-audit.mjs [--from OUT_LINE,ERR_LINE] [out.log] [error.log]   (default: pm2's r0-gateway logs)
// --from audits only lines after those counts (deploy.sh passes the counts from when the deploy started), so a problem
// written before a fix does not mark every later deploy. A missing log file is a problem: nothing was audited.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { valueProblem, forms, hasIP, EMAIL, LONG_ID } from '../packages/gateway/src/logRules.ts';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export function allowedKeys(src = fs.readFileSync(path.join(HERE, '../packages/gateway/src/log.ts'), 'utf8')) {
  const m = src.match(/const ALLOWED = new Set\(\[([^\]]*)\]\)/);
  if (!m) throw new Error('ALLOWED not found in log.ts');
  return new Set([...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]));
}
// Review 106: the value rules live in packages/gateway/src/logRules.ts, shared with the logger.
const ROUTE = /^(GET|POST|PUT|DELETE|OPTIONS|HEAD) \/[a-z0-9/._-]{0,60}$/;

/** Problems in one out-log line, or [] when it keeps the promise. */
export function auditLine(line, allowed) {
  let j;
  try { j = JSON.parse(line); } catch { return ['not a JSON record']; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['not a JSON object'];
  const p = [];
  if (typeof j.t !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(j.t)) p.push('time is not minute precision');
  for (const [k, v] of Object.entries(j)) {
    if (k === 't') continue;
    if (!allowed.has(k)) p.push(`key "${k}" is not allowed`);
    if (typeof v === 'string') {
      if (v.length > 80) p.push(`"${k}" longer than 80 characters`);
      const why = valueProblem(k, v);
      if (why === 'ip') p.push(`"${k}" looks like an IP address`);
      if (why === 'email') p.push(`"${k}" looks like an e-mail address`);
      if (why === 'id') p.push(`"${k}" holds a long id, key or token`);
      if (k === 'route' && !ROUTE.test(v)) p.push('route is not a bare method and path');
    } else if (typeof v !== 'number' && typeof v !== 'boolean') p.push(`"${k}" is not a scalar`);
  }
  return p;
}
/** The error log may hold only the gateway's own content-free warnings ("r0 gateway: ..."). */
export function auditErrorLine(line) {
  if (!line.trim()) return [];
  if (!line.startsWith('r0 gateway: ')) return ['unexpected error output'];
  return forms(line).some((x) => hasIP(x) || EMAIL.test(x) || LONG_ID.test(x)) ? ['warning holds an address or id'] : [];
}

/** `from`: [out, error] line counts to skip (lines already there when the deploy started). A file that shrank (rotated)
 *  is audited whole. A missing file (undefined text) is a problem. */
export function audit(outText, errText, allowed = allowedKeys(), from = [0, 0]) {
  const issues = [];
  if (outText === undefined) issues.push('out log: missing, nothing audited');
  if (errText === undefined) issues.push('error log: missing, nothing audited');
  const after = (text, n) => { const all = (text ?? '').split('\n'); if (all.at(-1) === '') all.pop(); const k = n <= all.length ? n : 0; return all.slice(k).map((l, i) => [l, k + i + 1]); };
  const lines = after(outText, from[0]).filter(([l]) => l.trim());
  for (const [l, n] of lines) for (const p of auditLine(l, allowed)) issues.push(`out line ${n}: ${p}`);
  for (const [l, n] of after(errText, from[1])) for (const p of auditErrorLine(l)) issues.push(`error line ${n}: ${p}`);
  return { lines: lines.length, issues };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const dir = path.join(os.homedir(), '.pm2/logs');
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return undefined; } };
  const args = process.argv.slice(2);
  let from = [0, 0];
  if (args[0] === '--from') { from = String(args[1] ?? '').split(',').map((x) => Math.max(0, parseInt(x, 10) || 0)); args.splice(0, 2); }
  const r = audit(read(args[0] ?? path.join(dir, 'r0-gateway-out.log')), read(args[1] ?? path.join(dir, 'r0-gateway-error.log')), allowedKeys(), [from[0] ?? 0, from[1] ?? 0]);
  // Only counts and the kind of problem are printed, never the offending text itself.
  const kinds = [...new Set(r.issues.map((x) => x.replace(/^(out|error) line \d+: /, '')))];
  console.log(`log audit: ${r.lines} lines, ${r.issues.length} problems${kinds.length ? ': ' + kinds.slice(0, 10).join('; ') : ''}`);
  process.exit(r.issues.length ? 1 : 0);
}
