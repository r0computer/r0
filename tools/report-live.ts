// X402-report: one live report through the production writer (strict SDK client against app.r0.computer), paid with the
// operator grant instead of an x402 payment; facts read live from Base. Prints the report and checks it like
// `r0 verify-report`. Usage: node dist/tools/report-live.mjs <address> <out.json>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, mintTokens } from '../packages/gateway/src/operatorGrant.ts';
import { directReader, directSource } from '../packages/gateway/src/chainRead.ts';
import { gatherReportFacts } from '../packages/gateway/src/chainReport.ts';
import { sdkWriter, writeReport, RunCounter } from '../packages/gateway/src/reportSale.ts';
import { verifyReportFile } from '../packages/cli/src/sdk.ts';

const HOME = os.homedir();
const SECRETS = path.join(HOME, 'work/.secrets'), DATA = path.join(HOME, 'work/chat/.data');
const GRANT = path.join(DATA, 'operator-grant.json');
const [address, outFile] = process.argv.slice(2);
const facts = await gatherReportFacts(address, directReader(), directSource());
let asked = 0;
const write = sdkWriter({ api: 'https://app.r0.computer/api', tokens: async (n) => { takeRequest(GRANT); asked++; return mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT); } });
const t0 = Date.now();
const out: any = await writeReport(facts, write, new RunCounter(path.join(os.tmpdir(), 'r0-report-live-runs.json'), 2));
console.log(`model requests: ${asked}, ${Math.round((Date.now() - t0) / 100) / 10} s`);
if (!out.ok) { console.log('NOT MADE:', out.error); process.exit(1); }
fs.writeFileSync(outFile, JSON.stringify(out.body, null, 1));
console.log(out.body.report.model, 'via', out.body.report.provider, '\n---\n' + out.body.report.text + '\n---');
const v = await verifyReportFile(out.body);
console.log('match:', v.match, 'receipt:', v.receipt.checks.map((c: any) => `${c.status} ${c.label}`).join('\n  '));
