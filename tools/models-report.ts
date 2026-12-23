// Writes docs/models.md: every model in NEAR AI Cloud's catalog (all pages), what kind it is, whether r0's full
// attestation check passed right now, and why. Uses the gateway's own listing code (NearUpstream.check), so the doc
// and the app follow the same rules. Attestation reports are public: no API key and no chat request is used.
//   npx esbuild tools/models-report.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/tools/models-report.mjs
//   node dist/tools/models-report.mjs docs/models.md
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kdsFetcher } from '../packages/gateway/src/amdKds.ts';
import { NearUpstream, NEAR_BASE, type ModelCheck } from '../packages/gateway/src/upstream/near.ts';
import { fetchCatalog, screen, toModelInfo } from '../packages/gateway/src/upstream/nearCatalog.ts';

const out = process.argv[2] ?? 'docs/models.md';
/** Hand-written parts (the NEAR weights table, the Tinfoil and Chutes sections) are kept as they are by a new run:
 *  everything from the first hand-written heading up to "Checked but not listed yet". */
const before = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
const keptAt = Math.min(...['\n### Which weights', '\n## Tinfoil'].map((h) => before.indexOf(h)).filter((i) => i >= 0)), keptEnd = before.indexOf('\n## Checked but not listed yet');
const kept = keptAt >= 0 && keptEnd > keptAt ? before.slice(keptAt + 1, keptEnd + 1).split('\n').slice(0, -1) : [];
const kdsDir = path.join(process.env.R0_DATA ?? path.join(os.homedir(), 'work/chat/.data'), 'amd-kds'); // the gateway's AMD key service cache
const up = new NearUpstream('', fetch, NEAR_BASE, { listAmd: process.env.R0_LIST_AMD !== '0', amdKds: kdsFetcher(fetch, Date.now, kdsDir) }); // the gateway lists AMD SEV-SNP models (R0_LIST_AMD=1 since P1d)
const at = new Date().toISOString();
const catalog = await fetchCatalog(fetch, NEAR_BASE);
const rows: (ModelCheck & { context: number; credits?: number; per64k?: number; backend: string })[] = [];
for (const e of catalog) {
  const c = await up.check(e, at);
  const info = !screen(e) ? toModelInfo(e, 'near-ai') : undefined;
  rows.push({ ...c.result, context: e.context, credits: info?.credits, per64k: info?.creditsPer64k, backend: e.providerType || '?' });
  process.stderr.write(`${c.result.offered ? 'OFFERED' : 'no     '} ${e.id}: ${c.result.why}\n`);
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const kb = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));
const offered = rows.filter((r) => r.offered && r.kind.startsWith('chat'));
const offeredOther = rows.filter((r) => r.offered && !r.kind.startsWith('chat'));
const lines = [
  '# Models',
  '',
  `Generated ${at.slice(0, 16).replace('T', ' ')} UTC by \`tools/models-report.ts\` from NEAR AI Cloud's full catalog`,
  `(${catalog.length} models, every page of \`/v1/model/list\`). Each candidate's attestation was fetched with a fresh`,
  'random nonce and run through r0\'s full check, the same code the browser runs: Intel TDX quote and its chain to',
  'Intel\'s root, debug off, nonce, key binding, boot log replay, containers, NVIDIA GPU evidence through NVIDIA\'s',
  'attestation service, and r0\'s inference engine policy.',
  '',
  'The gateway repeats this at start and every hour, so a model that starts verifying appears in the app without a',
  'deploy and a model that stops verifying disappears. The browser checks the enclave again before every chat. This',
  'file is a snapshot; regenerate it with the command at the top of the tool.',
  '',
  'Tinfoil and Chutes are listed in their own sections, kept as they are when this file is made again.',
  '',
  'Rules, applied before any attestation is fetched: no closed models (anthropic/, openai/, google/, x-ai/ and other',
  'closed names, see `packages/attest/src/modelPolicy.ts`), nothing the catalog marks as proxied to a third-party API',
  '(`providerType: external`, for example `deepseek/deepseek-v4.1-flash`), no "abliterated" variants (safety training',
  'removed), and chat models only. The catalog\'s own `verifiable` flag is not trusted: only r0\'s check counts.',
  '',
  `## NEAR AI Cloud: offered now (${offered.length})`,
  '',
  '| Model | Kind | Context | Credits per message | Credits per extra 64 KiB |',
  '|---|---|---|---|---|',
  ...offered.map((r) => `| \`${r.id}\` | ${r.kind} | ${kb(r.context)} | ${r.credits} | ${r.per64k} |`),
  '',
  ...(offeredOther.length ? [`Also verified and offered outside the chat list: ${offeredOther.map((r) => `\`${r.id}\` (${r.kind})`).join(', ')}, in the app's image tool.`, ''] : []),
  'Prices: 1 credit = 0.001 USDC. Models r0 already offered keep their published price; others are priced from the',
  'provider\'s token prices for a message of 2,000 tokens in and 1,500 out, rounded up. Each started 64 KiB of',
  'request beyond the first costs the input price of about 16,384 tokens, rounded up (at least 1 credit).',
  '',
  'Models on AMD SEV-SNP (dstack format) are checked in full (AMD signature, launch measurement, app identity, GPUs)',
  'and listed since 2026-12-20, after end-to-end encrypted test messages to DeepSeek V4.1 Flash 1214 and Kimi K3.1 Pro',
  'decrypted on the sending machine. Their warnings (no signed deploy log on AMD; containers next to the model) show in',
  'the app.',
  '',
  ...kept,
  '## Checked but not listed yet',
  '',
  'Some open chat models run in enclaves r0 checks but does not list yet. r0 does not list a model on the',
  'provider\'s word:',
  '',
  '- Models NEAR AI Cloud runs at a second TEE provider (backend `chutes`: `moonshotai/kimi-k3`, `moonshotai/kimi-k2.6`,',
  '  `deepseek/deepseek-v3.2`): r0 now checks their evidence fully (Intel TDX quote, our nonce, the enclave\'s',
  '  post-quantum ML-KEM-768 key, the VM image against published values pinned in r0, 8 NVIDIA GPU reports). They',
  '  are still not listed: the provider\'s gateway encrypts the message to that key itself, so the message is readable',
  '  inside the provider\'s gateway before it reaches the model enclave, and the model\'s code and weights are loaded',
  '  after boot and not measured. r0 lists a model only when your device\'s encryption ends inside the model enclave.',
  '- `z-ai/glm-5.3` (backend `tinfoil`): the provider returned an error for its attestation when this file was made.',
  '',
  '## Every catalog model',
  '',
  '| Model | Kind | Backend | TEE verified by r0 | Why |',
  '|---|---|---|---|---|',
  ...rows.map((r) => `| \`${r.id}\` | ${r.kind} | ${r.backend} | ${r.offered ? (r.state === 'verified' ? 'yes' : 'yes, with warnings') : 'no'} | ${esc(r.why)} |`),
  '',
];
fs.writeFileSync(out, lines.join('\n'));
console.log(`wrote ${out}: ${offered.length} chat models and ${offeredOther.length} others offered of ${catalog.length}`);
