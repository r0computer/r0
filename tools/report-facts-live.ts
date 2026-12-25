// X402-report: reads the facts of a report from real Base (read-only, no model request) and prints the text the model
// would get. Usage: node dist/tools/report-facts-live.mjs <address> [...]
import { directReader, directSource } from '../packages/gateway/src/chainRead.ts';
import { gatherReportFacts } from '../packages/gateway/src/chainReport.ts';
import { reportFactsText } from '../packages/attest/src/chainReport.ts';
const read = directReader(), source = directSource();
for (const a of process.argv.slice(2)) {
  const t = Date.now();
  try { const f = await gatherReportFacts(a, read, source); console.log(reportFactsText(f)); console.log(`(${Date.now() - t} ms)\n`); }
  catch (e: any) { console.log(a, 'NOT RUN:', e.message, `(${Date.now() - t} ms)\n`); }
}
