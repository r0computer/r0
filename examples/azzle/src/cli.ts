// r0-azzle: deliver a task with an enclave proof, or verify a delivery offline.
//   node dist/r0-azzle.mjs deliver --task-id v2:nano:12 --worker 0x... --task task.md --out delivery [--model ID] [--max-tokens N]
//   node dist/r0-azzle.mjs verify delivery --task task.md [--hash 0x...] [--require-measured-model] [--json]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { verifyDelivery } from './verify.ts';

const argv = process.argv.slice(2);
const cmd = argv.shift();
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const bool = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return false; argv.splice(i, 1); return true; };
const usage = () => { console.error('usage:\n  r0-azzle deliver --task-id ID --worker 0xADDR --task FILE --out DIR [--model ID] [--max-tokens N]\n  r0-azzle verify DIR --task FILE [--hash 0x...] [--require-measured-model] [--json]'); process.exit(2); };

if (cmd === 'verify') {
  const json = bool('json'), requireMeasuredModel = bool('require-measured-model');
  const taskFile = flag('task'), hash = flag('hash');
  const [dir] = argv;
  if (!dir || !taskFile) usage();
  const receipt = JSON.parse(readFileSync(path.join(dir, 'receipt.json'), 'utf8'));
  // Artifacts are read from the delivery folder by their file name only (never a path out of it).
  const file = (uri: string) => readFileSync(path.join(dir, path.basename(String(uri))));
  const named = (n: string) => receipt.artifacts?.find((a: any) => path.basename(String(a?.uri)) === n)?.uri ?? n;
  const res = await verifyDelivery({ receipt, work: new Uint8Array(file(named('work.md'))), proof: new Uint8Array(file(named('proof.json'))) }, { task: readFileSync(taskFile!, 'utf8'), hash, requireMeasuredModel });
  if (json) console.log(JSON.stringify(res, null, 2));
  else {
    for (const s of res.steps) console.log(`${s.info ? 'info' : s.ok ? 'pass' : 'FAIL'}  ${s.id}: ${s.detail}`);
    console.log(res.valid ? `\nVALID: the work is the unchanged reply of an attested enclave (${res.model}, ${res.modelMeasured ? 'model measured' : 'model named by the operator'}) to exactly this task. Quality is not assessed.\nreceiptHash ${res.receiptHash}` : '\nNOT VALID');
  }
  process.exit(res.valid ? 0 : 1);
} else if (cmd === 'deliver') {
  const { deliver, writeDelivery } = await import('./worker.ts');
  const taskId = flag('task-id'), worker = flag('worker'), taskFile = flag('task'), out = flag('out'), model = flag('model'), max = flag('max-tokens'), api = flag('api');
  if (!taskId || !worker || !taskFile || !out) usage();
  const d = await deliver({ taskId: taskId!, worker: worker!, task: readFileSync(taskFile!, 'utf8'), model, maxTokens: max ? Number(max) : undefined, effort: 'none', ...(api ? { api } : {}) });
  writeDelivery(out!, d);
  console.log(`delivered to ${out}\nreceiptHash ${d.receipt.receiptHash} (pass this as workHash)`);
} else usage();
