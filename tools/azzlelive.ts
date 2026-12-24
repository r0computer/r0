// AZZLE-ex: one live delivery on the operator grant (not the public free tier). Operator only.
//   node scripts/bundle-node.mjs tools/azzlelive.ts dist/tools/azzlelive.mjs
//   node dist/tools/azzlelive.mjs TASK_ID WORKER TASK_FILE OUT_DIR [MODEL]
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { mintTokens, takeRequest } from '../packages/gateway/src/operatorGrant.ts';
import { deliver, writeDelivery } from '../examples/azzle/src/worker.ts';

const SECRETS = process.env.R0_SECRETS ?? path.join(os.homedir(), 'work/.secrets');
const GRANT = path.join(process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data'), 'operator-grant.json');
const [taskId, worker, taskFile, out, model] = process.argv.slice(2);
if (!out) { console.error('usage: azzlelive TASK_ID WORKER TASK_FILE OUT_DIR [MODEL]'); process.exit(2); }
takeRequest(GRANT); // counts against the day's request limit and USD stop before sending
const d = await deliver({ taskId, worker, task: readFileSync(taskFile, 'utf8'), model, maxTokens: 1000, effort: 'none', tokens: (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT) });
writeDelivery(out, d);
console.log(JSON.stringify({ out, receiptHash: d.receipt.receiptHash, work: d.work.slice(0, 120), r0Receipt: !!d.proof.r0Receipt }));
