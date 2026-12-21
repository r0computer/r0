// Records Intel collateral for every quote in a NEAR report fixture (for offline tests).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { getCollateral } from '@phala/dcap-qvl';
const [, , inFile, outFile] = process.argv;
const d = JSON.parse(fs.readFileSync(inFile));
const out = { recordedAt: Math.floor(Date.now() / 1000), collateral: {} };
const quotes = [];
// P6b: also a Chutes evidence answer ({ evidence: [{ quote (base64) }] }).
const chutes = Array.isArray(d.evidence);
if (chutes) for (const e of d.evidence) quotes.push(e.quote);
else {
  for (const m of d.model_attestations) { quotes.push(m.intel_quote); if (m.compose_manager_attestation) quotes.push(m.compose_manager_attestation.quote); }
  quotes.push(d.gateway_attestation.intel_quote);
}
for (const q of quotes) {
  const b = Buffer.from(q, chutes ? 'base64' : 'hex');
  const h = crypto.createHash('sha256').update(b).digest('hex');
  out.collateral[h] = await getCollateral('https://pccs.phala.network', b);
}
fs.writeFileSync(outFile, JSON.stringify(out));
console.log(Object.keys(out.collateral).length, 'collaterals');
