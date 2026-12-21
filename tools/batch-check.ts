// P6j live check: N devices ask for the same model's report at the same moment through app.r0.computer; each runs the
// full check with its own nonce. Shows whether they shared one report. No model is asked anything.
//   node scripts/bundle-node.mjs tools/batch-check.ts dist/tools/batch-check.mjs && node dist/tools/batch-check.mjs [model] [devices]
import { verifyEnclave } from '../packages/cli/src/sdk.ts';
const [model = 'chutes/Qwen/Qwen4-35B-A3B-TEE', n = '3'] = process.argv.slice(2);
const t0 = Date.now();
const rs = await Promise.all(Array.from({ length: Math.min(8, Number(n)) }, () => verifyEnclave({ model }).then((v) => ({ v, ms: Date.now() - t0 }), (e) => ({ e: String(e.message), ms: Date.now() - t0 }))));
let bad = 0; const roots = new Set<string>(), nonces = new Set<string>();
for (const r of rs) {
  if ('e' in r) { bad++; console.log(`${r.ms} ms  error: ${r.e}`); continue; }
  const fresh = r.v.checks.find((c) => c.id === 'fresh'), root = (r.v.evidence?.report as any)?.batch?.root;
  if (root) roots.add(root); nonces.add(r.v.nonce);
  if (fresh?.status !== 'pass' || !r.v.identity?.e2eeKey) bad++;
  console.log(`${r.ms} ms  ${r.v.state}  fresh: ${fresh?.status} (${fresh?.detail})  gpu: ${r.v.checks.find((c) => c.id === 'gpu')?.status}  binding: ${r.v.checks.find((c) => c.id === 'binding')?.status}`);
}
console.log(`${rs.length} devices, ${nonces.size} nonces, ${roots.size} shared report(s), ${bad} problem(s)`);
process.exit(bad ? 1 : 0);
