// LCARD-review: read the saved model answers again with the current rules (no new requests).
//   node scripts/bundle-node.mjs tools/lcardrescore.ts dist/tools/lcardrescore.mjs && node dist/tools/lcardrescore.mjs research/lcard/review-test.jsonl
import fs from 'node:fs';
import { parseCheck, badWords } from '../packages/attest/src/launchCard.ts';
for (const l of fs.readFileSync(process.argv[2], 'utf8').trim().split('\n')) {
  const j = JSON.parse(l);
  if (!j.answer || j.plan === 'suggest' || j.plan === 'lock') continue;
  const c = parseCheck(j.answer);
  console.log(`${j.model.slice(0, 22).padEnd(22)} ${j.plan.padEnd(13)} ${c ? `points ${c.points.length} dropped ${c.dropped}` : 'UNREADABLE'} ${badWords(j.answer, '', true) ?? ''}`);
}
