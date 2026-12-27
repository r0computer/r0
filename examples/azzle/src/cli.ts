#!/usr/bin/env node
// r0-azzle: deliver a task with an enclave proof, or verify a delivery offline.
//   node dist/r0-azzle.mjs deliver --task-id v2:nano:12 --worker 0x... --task task.md --out delivery [--model ID] [--max-tokens N]
//   node dist/r0-azzle.mjs verify <folder or https link> --task-id v2:nano:37   (reads workHash and task text from Base)
//   node dist/r0-azzle.mjs verify delivery --task task.md [--hash 0x...] [--require-measured-model] [--json]   (offline)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { verifyDelivery } from './verify.ts';

const argv = process.argv.slice(2);
const cmd = argv.shift();
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const bool = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return false; argv.splice(i, 1); return true; };
const usage = () => { console.error('usage:\n  r0-azzle nano-open [--rpc URL]\n  r0-azzle nano-prepare --task-id v2:nano:N --worker 0xADDR --out DIR [--delivery DIR | --plan-only] [--model ID] [--rpc URL]   (never signs or sends)\n  r0-azzle deliver --task-id ID --worker 0xADDR --task FILE --out DIR [--model ID] [--max-tokens N]\n  r0-azzle verify DIR|https-link --task-id v2:nano:N [--task FILE] [--hash 0x...] [--rpc URL] [--require-measured-model] [--json]\n  r0-azzle verify DIR|https-link --task FILE [--hash 0x...] [--require-measured-model] [--json]   (offline)'); process.exit(2); };

async function main() {
  if (cmd === 'verify') {
    // AZZLE-verify: verify <folder or https link> [--task-id v2:nano:N] [--task FILE] [--hash 0x...] [--rpc URL]
    const json = bool('json'), requireMeasuredModel = bool('require-measured-model');
    const taskFile = flag('task'), hash = flag('hash'), taskId = flag('task-id'), rpc = flag('rpc');
    const [where] = argv;
    if (!where || (!taskFile && !taskId)) usage();
    const { checkDelivery, folderSource, urlSource } = await import('./check.ts');
    const src = /^[a-z]+:\/\//i.test(where) ? urlSource(where) : folderSource(where);
    // AZZLE-err: the given RPC (--rpc or BASE_RPC_URL) first, then each public Base RPC in turn.
    const chain = taskId ? { read: async (id: string) => { const n = await import('./nano.ts'); return n.readSubmissionsAny(n.rpcList(rpc), await n.loadManifestOrCouldNot(), id, undefined, (l) => console.error(`note: ${l}`)); } } : undefined;
    const out = await checkDelivery(src, { taskId, task: taskFile ? readFileSync(taskFile, 'utf8') : undefined, hash, requireMeasuredModel }, chain);
    const verdict = out.valid ? 'VALID' : out.couldNotCheck ? 'COULD NOT CHECK' : 'NOT VALID';
    if (json) console.log(JSON.stringify({ result: verdict, valid: out.valid, reason: out.reason, chain: out.chain, steps: out.res?.steps ?? [], receiptHash: out.res?.receiptHash }, null, 2));
    else {
      console.log(`delivery       ${src.label}`);
      for (const l of out.chain) console.log(l);
      if (out.res) { console.log(''); for (const s of out.res.steps) console.log(`${s.info ? 'info' : s.ok ? 'pass' : 'FAIL'}  ${s.id}: ${s.detail}`); }
      console.log(`\n${verdict}: ${out.reason}${out.couldNotCheck ? '. Nothing was decided about the delivery; try again later or pass --rpc URL.' : ''}`);
    }
    // 0 VALID, 1 NOT VALID, 2 something missing (the task text), 3 COULD NOT CHECK (network, RPC or download)
    process.exit(out.valid ? 0 : out.couldNotCheck ? 3 : out.needTask ? 2 : 1);
  } else if (cmd === 'deliver') {
    const { deliver, writeDelivery } = await import('./worker.ts');
    const taskId = flag('task-id'), worker = flag('worker'), taskFile = flag('task'), out = flag('out'), model = flag('model'), max = flag('max-tokens'), api = flag('api');
    if (!taskId || !worker || !taskFile || !out) usage();
    const d = await deliver({ taskId: taskId!, worker: worker!, task: readFileSync(taskFile!, 'utf8'), model, maxTokens: max ? Number(max) : undefined, effort: 'none', ...(api ? { api } : {}) })
      .catch((e: any) => { if (e?.delivery) { writeDelivery(out! + '.not-valid', e.delivery); console.error(`${e.message}\nKept in ${out}.not-valid for you to read; do not hand it in.`); process.exit(1); } throw e; });
    writeDelivery(out!, d);
    console.log(`delivered to ${out}\nreceiptHash ${d.receipt.receiptHash} (pass this as workHash)`);
  } else if (cmd === 'nano-open') {
    const n = await import('./nano.ts');
    const rpc = flag('rpc');
    console.log(JSON.stringify(await n.openBounties(n.client(rpc), await n.loadManifest()), null, 2));
  } else if (cmd === 'nano-prepare') {
    // Never signs or sends: prints unsigned transactions and what the worker wallet needs.
    const n = await import('./nano.ts');
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const taskId = flag('task-id'), worker = flag('worker'), out = flag('out'), rpc = flag('rpc'), have = flag('delivery'), model = flag('model');
    if (!taskId || !worker || !out) usage();
    const pc = n.client(rpc), m = await n.loadManifest();
    const t = await n.readTask(pc, m, taskId!, worker as any);
    if (!t.scope) throw new Error(`${taskId} has no public scope to work from`);
    mkdirSync(out!, { recursive: true });
    writeFileSync(path.join(out!, 'task.md'), t.scope); // the posted task, byte for byte: what the verifier compares
    let workHash: string;
    const planOnly = bool('plan-only');
    if (planOnly) workHash = '0x' + '00'.repeat(32); // placeholder: amounts and calldata shape only, not for sending
    else if (have) {
      // AZZLE-gpu: only a delivery that passes its own verifier against the posted task is prepared for submit.
      const receipt = JSON.parse(readFileSync(path.join(have, 'receipt.json'), 'utf8'));
      const res = await verifyDelivery({ receipt, work: new Uint8Array(readFileSync(path.join(have, 'work.md'))), proof: new Uint8Array(readFileSync(path.join(have, 'proof.json'))) }, { task: t.scope });
      if (!res.valid) { const bad = res.steps.find((x) => !x.ok)!; console.error(`not prepared: ${have} does not pass the verifier (${bad.id}: ${bad.detail})`); process.exit(1); }
      workHash = res.receiptHash;
    }
    else {
      const { deliver, writeDelivery } = await import('./worker.ts');
      const d = await deliver({ taskId: taskId!, worker: worker!, task: t.scope, model, effort: 'none' });
      writeDelivery(path.join(out!, 'delivery'), d);
      workHash = d.receipt.receiptHash;
    }
    const plan: any = await n.prepareSubmit(pc, t, worker as any, workHash as any);
    if (planOnly) plan.notes.unshift('PLAN ONLY: workHash is a zero placeholder; do the work and run again before any use');
    writeFileSync(path.join(out!, 'unsigned.json'), JSON.stringify(plan, null, 2) + '\n');
    console.log(JSON.stringify(plan, null, 2));
  } else usage();
}
// A failure (no network, no free credits, a bad link) is one plain line, not a stack trace.
main().catch((e: any) => { console.error(`r0-azzle: ${e?.message ?? e}`); process.exit(1); });

