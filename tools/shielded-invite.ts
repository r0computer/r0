// S1d part 2: makes or revokes Shielded invite codes. Runs on the server only. A new code is printed ONCE; the gateway
// keeps only its SHA-256 (in .data/shielded-invites.json, re-read when the file changes, no restart needed).
//   node scripts/bundle-node.mjs tools/shielded-invite.ts dist/tools/shielded-invite.mjs
//   node dist/tools/shielded-invite.mjs new [--per-day 50]     prints the code once
//   node dist/tools/shielded-invite.mjs revoke <hash prefix>  (the hash is in the file; the code itself is not kept)
//   node dist/tools/shielded-invite.mjs count
import os from 'node:os';
import path from 'node:path';
import { InviteBook, DEFAULT_TICKETS_PER_DAY } from '../packages/gateway/src/shieldedTickets.ts';

const DATA = process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data');
const book = new InviteBook(path.join(DATA, 'shielded-invites.json'));
const [cmd, arg] = process.argv.slice(2);
const flag = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };

if (cmd === 'new') {
  const perDay = Number(flag('--per-day') ?? DEFAULT_TICKETS_PER_DAY);
  if (!Number.isSafeInteger(perDay) || perDay < 1 || perDay > 1000) { console.error('--per-day must be 1..1000'); process.exit(2); }
  console.log(book.add(perDay));
  console.error(`(shown once; ${perDay} tickets a day; ${book.size()} codes valid)`);
} else if (cmd === 'revoke' && arg && /^[0-9a-f]{6,64}$/.test(arg)) {
  console.log(`${book.revoke(arg)} code(s) revoked`);
} else if (cmd === 'count') {
  console.log(`${book.size()} valid code(s)`);
} else {
  console.error('usage: shielded-invite new [--per-day N] | revoke <hash prefix> | count'); process.exit(2);
}
