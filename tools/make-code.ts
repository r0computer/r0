// U-codes (owner decision j): makes, lists and revokes credit codes. Runs on the server only. A new code is printed
// ONCE; the gateway keeps only its SHA-256 (.data/credit-codes.json, re-read when it changes, no restart needed).
// Use tools/make-code.sh, which bundles this file first.
import os from 'node:os';
import path from 'node:path';
import { CodeBook, OPEN_LIMIT, MAX_PER_USE, DEFAULT_DAYS } from '../packages/gateway/src/creditCodes.ts';

const DATA = process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data');
const book = new CodeBook(path.join(DATA, 'credit-codes.json'));
const a = process.argv.slice(2);
const flag = (n: string) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
const usage = () => { console.error(`usage: make-code.sh <credits 1-${MAX_PER_USE}> [--uses N] [--days D (default ${DEFAULT_DAYS})] [--note text] [--force]\n       make-code.sh --list\n       make-code.sh --revoke <id>`); process.exit(2); };

if (a[0] === '--list') {
  const rows = book.list();
  if (!rows.length) console.log('no codes');
  for (const c of rows) console.log(`${c.id}  ${String(c.credits).padStart(4)} credits  ${c.uses - c.used}/${c.uses} uses left  until ${c.expires.slice(0, 10)}${c.revoked ? '  REVOKED' : ''}${c.note ? '  ' + c.note : ''}`);
  console.log(`open credits over all codes: ${book.openCredits()} (limit ${OPEN_LIMIT})`);
} else if (a[0] === '--revoke') {
  if (!a[1]) usage();
  const n = book.revoke(a[1]);
  console.log(n ? `revoked ${n} code(s)` : 'no open code with that id');
  process.exit(n ? 0 : 1);
} else {
  const credits = Number(a[0]);
  if (!a[0] || a[0].startsWith('--')) usage();
  try {
    const code = book.add({ credits, uses: flag('--uses') ? Number(flag('--uses')) : undefined, days: flag('--days') ? Number(flag('--days')) : undefined, note: flag('--note'), force: a.includes('--force') });
    console.log(code);
    console.error(`(shown once; ${credits} credits per use; open credits over all codes now ${book.openCredits()})`);
  } catch (e: any) { console.error(String(e.message)); process.exit(2); }
}
