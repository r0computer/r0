// P6b: checks one Chutes model's public evidence end to end, as the browser would (no API key, no message):
// Intel collateral from PCCS and NVIDIA's service directly. Args: [chute_id] [model id]
//   node scripts/bundle-node.mjs tools/chutes-check.ts dist/tools/chutes-check.mjs && node dist/tools/chutes-check.mjs
import { fetchChutesEvidence, CHUTES_PROBE } from '../packages/gateway/src/upstream/chutes.ts';
import { verifyNearReport, newNonce } from '../packages/attest/src/near.ts';
import { pccsFetcher } from '../packages/attest/src/dcap.ts';
import { verifyNrasResponse, freshNrasKeys } from '../packages/attest/src/nvidia.ts';
import { NRAS_URL, NRAS_JWKS } from '../packages/gateway/src/fullCheck.ts';

const [chuteId = CHUTES_PROBE.chuteId, model = CHUTES_PROBE.model] = process.argv.slice(2);
const nonce = newNonce();
const r = await fetchChutesEvidence(fetch, chuteId, model, nonce);
if (r.status !== 200) { console.log('evidence:', r.status, new TextDecoder().decode(r.body)); process.exit(1); }
const data = JSON.parse(new TextDecoder().decode(r.body));
const v = await verifyNearReport(data, {
  nonce, model, engineBlocks: [], fetchCollateral: pccsFetcher(),
  verifyGpu: async (payload, n) => {
    const [a, k] = await Promise.all([fetch(NRAS_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }), fetch(NRAS_JWKS)]);
    const resp = await a.json();
    return verifyNrasResponse(resp, await freshNrasKeys(resp, await k.json(), () => fetch(NRAS_JWKS).then((x) => x.json())), n);
  },
});
console.log(`${model} (${chuteId}) instance ${data.evidence.instance_id}: ${v.state}`);
for (const c of v.checks) console.log(`[${c.status.padEnd(4)}] ${c.label}${c.detail ? `\n         ${c.detail.slice(0, 220)}` : ''}`);
