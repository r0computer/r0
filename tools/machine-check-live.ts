// X402-check live check (no payment, no model request): fetches real attestation reports through r0's public report
// route, runs the paid check's code on them (real Intel, AMD and NVIDIA services), then verifies the signed result the
// way a buyer would (offline replay) and prints any outcome that differs.
// Usage (bundle first): node scripts/bundle-node.mjs tools/machine-check-live.ts dist/tools/machine-check-live.mjs
//   node dist/tools/machine-check-live.mjs <model id> [<model id> ...]
import { runMachineCheck } from '../packages/gateway/src/machineCheck.ts';
import { kdsFetcher } from '../packages/gateway/src/amdKds.ts';
import { verifyMachineCheck } from '../packages/attest/src/machineCheck.ts';
import { newNonce } from '../packages/attest/src/near.ts';
import { bytesToHex, randomBytes } from '../packages/attest/src/bytes.ts';

const API = process.env.R0_API ?? 'https://app.r0.computer/api';
const models = process.argv.slice(2);
if (!models.length) { console.error('usage: machine-check-live <model id> ...'); process.exit(2); }
let bad = 0;
for (const model of models) {
  const nonce = newNonce();
  const t0 = Date.now();
  try {
    const r = await fetch(`${API}/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}`);
    if (!r.ok) throw new Error(`report ${r.status}`);
    const report = await r.json();
    const s = await runMachineCheck({ mode: 'evidence', model, nonce, report }, {
      upstream: { models: () => [], report: async () => ({ status: 500, contentType: '', body: new Uint8Array() }) },
      engineBlocks: () => [], amdKds: kdsFetcher(fetch), build: 'live-check', secret: () => bytesToHex(randomBytes(32)),
    });
    const ms = Date.now() - t0;
    const v = await verifyMachineCheck(JSON.parse(JSON.stringify(s)), { key: s.signature.key });
    const c = s.check;
    console.log(`${model} (${c.input.provider}, ${c.evidence.format}): ${c.result.state}, ${c.result.passed} passed, ${c.result.warnings} warnings, ${c.result.notChecked} not checked, ${c.result.failed} failed; ${JSON.stringify(s).length} bytes; ${ms} ms`);
    console.log(`  verify: signature ${v.signature}, consistent ${v.consistent}, replay ${v.replayed?.state ?? v.replayError}, mismatches ${v.mismatches.length ? v.mismatches.join(' | ') : 'none'} -> ${v.ok ? 'OK' : 'NOT OK'}`);
    for (const x of c.checks.filter((x) => x.outcome !== 'passed')) console.log(`  ${x.outcome}: ${x.id} ${x.label}`);
    if (!v.ok) bad++;
  } catch (e: any) { bad++; console.log(`${model}: did not run: ${e?.message ?? e}`); }
}
process.exit(bad ? 1 : 0);
