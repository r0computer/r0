// r0 gateway entry point. Listens on 127.0.0.1:8787 only; nginx proxies https://app.r0.computer/api/ to it.
import { recordLeaf, type ShieldRecord } from '../../attest/src/shieldRecord.ts';
import { enclaveRelayFromEnv } from './enclaveRelay.ts';
import { createHash } from 'node:crypto';
import { shieldedFromEnv, shieldedSwitchedOn, ShieldedService, DEMO_SHIELDED_START, DEMO_SHIELDED_MANY, demoShieldedFetch } from './shielded.ts';

/** S1-seal (prepared, off): the sealed Shielded path needs R0_SHIELDED_SEAL=1 and .secrets/forwarder.env (written by
 *  r0-provision after it checked the forwarder's attestation). Production has neither today. */
/** PHALA-shield: `onRecord` puts each signed Shielded record into the next batch on Base (counted apart);
 *  R0_FORWARDER_COMPOSE (comma-separated) names the forwarder builds r0 published. */
function sealFromEnv(onRecord?: (r: ShieldRecord) => void) {
  const file = path.join(SECRETS, 'forwarder.env');
  if (process.env.R0_SHIELDED_SEAL !== '1' || !fs.existsSync(file)) return undefined;
  const read = () => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').map((l) => l.split(/=(.*)/s, 2)).filter((x) => x.length === 2)) as Record<string, string>;
  const url = read().R0_FORWARDER_URL;
  const composes = (read().R0_FORWARDER_COMPOSE ?? '').split(',').map((x) => x.trim()).filter((x) => /^[0-9a-f]{64}$/.test(x));
  return url ? { url, token: () => read().R0_FORWARDER_TOKEN, onRecord, ...(composes.length ? { composes } : {}) } : undefined;
}
import { InviteBook, DEMO_INVITE } from './shieldedTickets.ts';
import { ShieldedTrial } from './shieldedTrial.ts';
import { SHIELDED_TRIAL_ORIGIN } from '../../attest/src/shieldedTrial.ts';
import { remoteMcp } from './remoteMcp.ts';
import { TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, PROGRAM_TICKET_ORIGIN } from '../../attest/src/credits.ts';
import { chainReadRoutes } from './chainRead.ts';
import { stocksRoutes } from './stocks.ts';
import { svagRoutes } from './svag.ts';
import { startTlsWatch } from './tlsWatch.ts';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createPublicClient, http, type Hex } from 'viem';
import { base } from 'viem/chains';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createApp } from './app.ts';
import { kdsFetcher } from './amdKds.ts';
import { parseSidecars } from './sidecar.ts';
import { useSendLock } from './sendQueue.ts';
import { startHttp } from './http.ts';
import { SwitchingUpstream } from './upstream/switching.ts';
import { CreditIssuer, FileSpentStore } from './credits.ts';
import { KeyRing, rotationFromEnv } from './keyRing.ts';
import { KeyLog } from './keyLog.ts';
import { logDownloads } from './downloads.ts';
import { fileURLToPath } from 'node:url';
import { parseTargets, WitnessSubmitter } from './witnessSubmit.ts';
import { MockUpstream } from './upstream/mock.ts';
import { NearUpstream } from './upstream/near.ts';
import { TinfoilUpstream, fetchRouterReport } from './upstream/tinfoil.ts';
import { fetchChutesEvidence, CHUTES_PROBE, ChutesUpstream } from './upstream/chutes.ts';
import { fullCheck } from './fullCheck.ts';
import { SeenSignatures } from './sigSeen.ts';
import { BusyBoard } from './providerBusy.ts';
import { OwnTests, OPERATOR_TOKENS_FILE } from './ownTests.ts';
import { MockEhbpUpstream, MOCK_B_PROVIDER } from './upstream/mockEhbp.ts';
import { MultiUpstream } from './upstream/multi.ts';
import { idleUpstream } from './upstream/idle.ts';
import { TINFOIL_PROVIDER } from '../../attest/src/tinfoil.ts';
import type { Upstream } from './upstream/types.ts';
import { detectChain, type Chain } from './chain.ts';
import { ReceiptBook, PUBLIC_NETWORKS } from './receipts.ts';
import { SyncStore } from './syncStore.ts';
import { RegistryWatch } from './registryWatch.ts';
import { earFromVerification, signEar, earPublicKey } from '../../attest/src/ear.ts';
import { StatusWatch } from './statusWatch.ts';
import { createPayments, PACKS } from './x402.ts';
import type { MainSale } from './x402Job.ts';
import { checkSaleRoutes } from './checkSale.ts';
import { notarySaleRoutes } from './notarySale.ts';
import { reportSaleRoutes, sdkWriter, RunCounter, reportRunsFile } from './reportSale.ts';
import { directReader, directSource } from './chainRead.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { JOB_LIMITS, PRICES } from './x402Prices.ts';
import { openApiDoc, JOB_DOCS } from './openapi.ts';
import { paidLookup, mainnetPaidLookup } from './x402Paid.ts';
import { main2Gate, Main2Guard, testSalesLimits, startReconcile, cdpAuthHeaders, MAIN2_ORIGIN, BASE_MAINNET, CDP_FACILITATOR, LIMITS } from './main2.ts';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { CodeBook } from './creditCodes.ts';
import { AnchorSchedule, anchorEvery } from './anchorSchedule.ts';
import { log } from './log.ts';
import { startLogTrim } from './logTrim.ts';
import { autoDeploy, describeDeploy } from './testnetDeploy.ts';
import { SpendGuard, ownerNote, ethText, MAINNET_LOW_BALANCE_WEI, lowBalance } from './spendGuard.ts';
import { EngineBlocks } from './engineBlocks.ts';
import { AgentDemo } from './agentDemo.ts';
import { BoxDemo } from './boxDemo.ts';
import { ANCHOR_CHAINS } from '../../attest/src/anchorCheck.ts';
import { bytesToHex, hexToBytes, randomBytes } from '../../attest/src/bytes.ts';
import { encodeVkey, SIG_ED25519 } from '../../attest/src/note.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { freeBoostFromEnv } from './freeBoost.ts';

const HOME = os.homedir();
const SECRETS = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const DATA = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
const DEPLOY = process.env.R0_DEPLOYMENTS ?? path.join(HOME, 'work/chat/contracts/deployments');
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 });

function readEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/); if (m) out[m[1]] = m[2]; }
  return out;
}
function secretFile(name: string, make: () => string): string {
  const p = path.join(SECRETS, name);
  if (!fs.existsSync(p)) { fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 }); fs.writeFileSync(p, make(), { mode: 0o600 }); }
  return fs.readFileSync(p, 'utf8').trim();
}

const testnet = readEnv(path.join(SECRETS, 'testnet.env'));
// MAIN1 (owner decision i): the hot key that may record enclaves and anchor batches on Base mainnet, nothing else.
// Only the production process uses it (demo stacks and tests have their own secrets folder and no NODE_ENV).
const mainnetKey = process.env.NODE_ENV === 'production' ? readEnv(path.join(SECRETS, 'mainnet.env')).MAINNET_ANCHOR_KEY as Hex | undefined : undefined;
const OWNER_TODO = process.env.R0_OWNER_TODO ?? path.join(HOME, 'work/OWNER_TODO.md');
const MAX_BODY = 1_500_000;
/** MAIN-test (1): SHA-256 (hex) of the owner's preview token (.secrets/trade-preview.env TRADE_PREVIEW_TOKEN, or
 *  R0_TRADE_PREVIEW_TOKEN for tests); undefined when there is none. Read at start. */
const tradePreview = ((t) => (t && /^[A-Za-z0-9_-]{20,100}$/.test(t) ? createHash('sha256').update(t).digest('hex') : undefined))(process.env.R0_TRADE_PREVIEW_TOKEN ?? readEnv(path.join(SECRETS, 'trade-preview.env')).TRADE_PREVIEW_TOKEN);

async function main() {
  // Each provider is demo (or idle) until ~/work/.secrets/provider.env has its key; re-read every minute, no restart.
  const pollMs = Number(process.env.R0_PROVIDER_POLL_MS ?? 60_000);
  // r0's emergency list of blocked inference builds; model listing applies it too.
  const blocks = new EngineBlocks(path.join(DATA, 'engine-blocks.json'));
  // One AMD key service cache for the whole process (listing, status watch, the app's route), kept on disk.
  const amdKds = kdsFetcher(fetch, Date.now, path.join(DATA, 'amd-kds'));
  const nrasApiKey = () => readEnv(path.join(SECRETS, 'provider.env')).NVIDIA_API_KEY; // U-nraskey: none set today
  const near = new SwitchingUpstream(
    await MockUpstream.create(),
    () => readEnv(path.join(SECRETS, 'provider.env')).NEAR_API_KEY,
    (key) => new NearUpstream(key, fetch, undefined, { engineBlocks: () => blocks.get(), listAmd: process.env.R0_LIST_AMD === '1', amdKds, nrasApiKey, file: path.join(DATA, 'near-models.json') }),
  );
  // Second provider. Its attestation is public, so it is checkable before r0 has a key; answers need TINFOIL_API_KEY.
  const tinfoil = new SwitchingUpstream(
    idleUpstream(TINFOIL_PROVIDER),
    () => readEnv(path.join(SECRETS, 'provider.env')).TINFOIL_API_KEY,
    (key) => Object.assign(new TinfoilUpstream(key, fetch, undefined, undefined, undefined, undefined, undefined, path.join(DATA, 'tinfoil-models.json')), { webSearch: process.env.R0_WEB_SEARCH === '1' }),
  );
  // P6c: third provider. Public attestation is checkable without a key; answers need CHUTES_API_KEY (no deploy needed).
  const chutes = new SwitchingUpstream(
    idleUpstream('chutes'),
    () => readEnv(path.join(SECRETS, 'provider.env')).CHUTES_API_KEY,
    (key) => new ChutesUpstream(key, fullCheck({ engineBlocks: () => blocks.get(), amdKds, nrasApiKey }), fetch, Date.now, undefined, path.join(DATA, 'chutes-models.json')),
  );
  // P6d: Chutes is checked model by model at the provider's evidence rate (about one a minute), so its first round
  // takes minutes; it runs in the background and its models appear when it finishes. Never wait for it here: the
  // HTTP port opens only after this line (a blocking start took production down on 2026-12-20).
  chutes.start(pollMs).catch(() => {});
  await Promise.all([near.start(pollMs), tinfoil.start(pollMs)]);
  const upstream = new MultiUpstream([
    { id: 'near-ai', name: 'NEAR AI', up: near },
    { id: TINFOIL_PROVIDER, name: 'Tinfoil', up: tinfoil, publicReport: (n) => fetchRouterReport(fetch, n) },
    // P6b: third provider, encryption ends in the model instance. Attestation only until CHUTES_API_KEY exists (P6c).
    { id: 'chutes', name: 'Chutes', up: chutes, publicReport: (n) => fetchChutesEvidence(fetch, CHUTES_PROBE.chuteId, CHUTES_PROBE.model, n) },
    // R0_DEMO_SECOND_PROVIDER=1: a simulated second provider for demo mode (failover tests). Never shown in live mode.
    ...(process.env.R0_DEMO_SECOND_PROVIDER === '1' ? [{ id: MOCK_B_PROVIDER, name: 'Demo provider B', up: new MockEhbpUpstream() }] : []),
  ]);

  const issuer = await CreditIssuer.create({ keyFile: path.join(SECRETS, 'issuer-key.json'), spent: new FileSpentStore(path.join(DATA, 'spent.txt')) });
  const pk = testnet.TESTNET_PRIVATE_KEY as Hex | undefined;
  const spend = new SpendGuard(path.join(DATA, 'mainnet-spend.json'));
  // sends with r0's keys go out one at a time, also with any other process on this machine that takes the same lock
  useSendLock(process.env.R0_SEND_LOCK ?? path.join(DATA, 'send.lock'));
  const chainOpts = { privateKey: pk, deploymentsDir: DEPLOY, anvilRpc: process.env.R0_ANVIL_RPC ?? 'http://127.0.0.1:18545', baseRpc: process.env.R0_BASE_RPC,
    mainnet: { privateKey: mainnetKey && /^0x[0-9a-fA-F]{64}$/.test(mainnetKey) ? mainnetKey : undefined, rpc: process.env.R0_BASE_MAINNET_RPC, guard: spend, ownerTodo: OWNER_TODO } };
  let chain: Chain = await detectChain(chainOpts);
  const getChain = () => chain;
  setInterval(async () => { try { chain = await detectChain(chainOpts); } catch { /* keep */ } }, 600_000).unref();

  const receipts = new ReceiptBook(DATA, secretFile('receipt.key', () => generatePrivateKey()) as Hex, getChain,
    secretFile('receipt-pq.seed', () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)))));
  const seenSignatures = new SeenSignatures();
  receipts.seenSignatures = seenSignatures;
  // U-count: own test requests are known by the operator grant's token ids (same data directory as its tools).
  const ownTests = new OwnTests(path.join(DATA, OPERATOR_TOKENS_FILE));
  receipts.ownTests = ownTests;
  receipts.mailToken = process.env.R0_MAIL_BATCH_TOKEN; // MAIL-batch: unset = POST /receipts/mail answers 404
  // Public key log: every key and app build served is logged before use (see keyLog.ts).
  const keylog = new KeyLog(path.join(DATA, 'keylog.json'), { address: receipts.signer, sign: (m) => receipts.signText(m) });
  // Relay keys rotate daily with 1 hour of grace (keyRing.ts, item 88); each new key is logged before it is offered.
  const rotation = rotationFromEnv(process.env, (m) => console.error('r0 gateway: ' + m));
  const keyRing = await KeyRing.open(path.join(SECRETS, 'ohttp-keys.json'), {
    ...rotation,
    legacySeedFile: path.join(SECRETS, 'gateway-ohttp.seed'),
    onNew: (k, info) => keylog.add('ohttp-key', bytesToHex(k.config), `OHTTP key id ${info.id}, ${info.kem}, offered until ${info.currentUntil}, accepted until ${info.expires}`),
  });
  for (const k of keyRing.accepted()) keylog.add('ohttp-key', bytesToHex(k.config), `OHTTP key id ${k.keyId}`);
  setInterval(() => { keyRing.rotate(); }, Math.min(60_000, Math.max(1000, rotation.periodMs / 4))).unref();
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', receipts.signer);
  keylog.add('receipt-pq-key', receipts.pqKeyId);
  const logAppBuild = () => {
    try {
      const m = JSON.parse(fs.readFileSync(process.env.R0_APP_MANIFEST ?? '/var/www/r0-app/build-manifest.json', 'utf8'));
      if (typeof m.root === 'string' && /^[0-9a-f]{64}$/.test(m.root)) keylog.add('app-build', m.root, typeof m.commit === 'string' ? `commit ${m.commit.slice(0, 40)}` : undefined);
    } catch { /* no published app on this machine */ }
  };
  logAppBuild();
  setInterval(logAppBuild, 60_000).unref();
  // Item 99: the command line and relay downloads of this build, logged before the deploy copies them out.
  const distDir = process.env.R0_DIST_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let buildCommit: string | undefined, buildDirty = false;
  try { const m = JSON.parse(fs.readFileSync(path.join(distDir, '..', 'packages/app/dist/build-manifest.json'), 'utf8')); buildCommit = m.commit; buildDirty = m.dirty === true; } catch { /* no manifest next to it */ }
  logDownloads(distDir, (k, v, n) => keylog.add(k, v, n), buildCommit, buildDirty);
  // Item 121: the TLS certificate r0's address serves, logged within 10 minutes of any renewal.
  startTlsWatch(process.env.R0_TLS_HOST, (k, v, n) => keylog.add(k, v, n));
  // Every block and every explicit unblock goes into the public key log, so the policy cannot change quietly.
  blocks.logTo(keylog);
  setInterval(() => blocks.logTo(keylog), 60_000).unref();
  const registry = new RegistryWatch(upstream, getChain, path.join(DATA, 'registry.json'), fullCheck({ engineBlocks: () => blocks.get(), amdKds, nrasApiKey }));
  // Signed attestation results (IETF RATS EAR, JWT EdDSA) from the status watcher; the key is in the public key log.
  const earSecret = secretFile('ear-key', () => bytesToHex(randomBytes(32)));
  const earKey = earPublicKey(earSecret);
  keylog.add('ear-key', earKey, 'signs attestation results (EAR)');
  // Standard checkpoints (item 67): an Ed25519 key that signs the log's tree in the format public witnesses use.
  const cpOrigin = process.env.R0_KEYLOG_ORIGIN ?? 'app.r0.computer/keylog';
  const cpSecret = hexToBytes(secretFile('checkpoint-key', () => bytesToHex(randomBytes(32))));
  const checkpointKey = encodeVkey(cpOrigin, SIG_ED25519, ed25519.getPublicKey(cpSecret));
  keylog.checkpointSigner = { origin: cpOrigin, secret: cpSecret };
  keylog.add('checkpoint-key', checkpointKey, 'signs standard checkpoints of this log');
  // Independent witnesses (item 69): none until one accepts r0; then R0_WITNESS_SUBMIT lists them.
  const witnessTargets = parseTargets(process.env.R0_WITNESS_SUBMIT);
  if (witnessTargets.length) {
    const submitter = new WitnessSubmitter(keylog, witnessTargets);
    const go = () => { submitter.round().catch(() => {}); };
    setTimeout(go, 30_000).unref();
    setInterval(go, 10 * 60_000).unref();
  }
  let appRoot = 'unknown';
  try { appRoot = JSON.parse(fs.readFileSync(process.env.R0_APP_MANIFEST ?? '/var/www/r0-app/build-manifest.json', 'utf8')).root?.slice(0, 16) ?? 'unknown'; } catch { /* no app here */ }
  const status = new StatusWatch(upstream, path.join(DATA, 'status.json'), {
    amdKds, nrasApiKey,
    engineBlocks: () => blocks.get(),
    ear: { publicKey: earKey, sign: (v, iat) => signEar(earFromVerification(v, { build: `r0-status-watch (app build ${appRoot})`, iat, ttlS: 3600 }), earSecret) },
  });
  const payTo = testnet.TESTNET_ADDRESS ?? '0x0000000000000000000000000000000000000000';
  // SEC-self: test USDC is free from a faucet, but the credits it buys spend real provider balance; daily limits per
  // paying wallet and in total (the agent demo needs 2 USD a day from its own wallet). tools/test-sales-off.sh stops them.
  const testCap = new Main2Guard(path.join(DATA, 'test-sales-ledger.jsonl'), path.join(DATA, 'test-sales-off'), Date.now, testSalesLimits(process.env), 'Test-network purchases');
  const payments = createPayments(issuer, { payTo, network: 'eip155:84532', allowMainnet: false, facilitatorUrl: process.env.R0_X402_FACILITATOR, settledFile: path.join(DATA, 'settled.txt'), lookup: paidLookup(), shielded: () => (shielded ? shieldCredits : undefined), cap: testCap, ...(pk ? { smart: pk } : {}) });

  // MAIN2 (prepared, switched off): Base mainnet purchases at /credits/base/*, only when main2Gate() opens, which needs
  // the owner's line "MAIN2 GO" in TASK.md. A fourth blind key: test credits are never mainnet credits.
  const gate = main2Gate({ env: process.env, taskFile: path.join(os.homedir(), 'work', 'TASK.md'), offFile: path.join(DATA, 'main2-off'), cdpFile: path.join(SECRETS, 'cdp.env'),
    hot: [payTo, ...(mainnetKey ? [privateKeyToAccount(mainnetKey).address] : [])] });
  // X402-live (b): while the gate is open, the paid jobs are also sold on Base mainnet at /<job>/base, with the same
  // ledger, limits and hourly reconciliation as mainnet credit sales. Closed gate: no mainnet route exists.
  const mainRpc = process.env.R0_MAIN2_RPC ?? 'https://base-rpc.publicnode.com';
  const mainGuard = gate.on ? new Main2Guard(path.join(DATA, 'main2-ledger.jsonl'), path.join(DATA, 'main2-off')) : undefined;
  const mainSale: MainSale | undefined = gate.on ? { payTo: gate.payTo, facilitator: new HTTPFacilitatorClient({ url: CDP_FACILITATOR, createAuthHeaders: cdpAuthHeaders(gate.cdp) }), cap: mainGuard!, lookup: mainnetPaidLookup(mainRpc) } : undefined;

  // X402-check: one paid machine check per x402 call (test network). Own signing key (in the key log), own limits and
  // ledger apart from credit sales; tools/test-sales-off.sh-style stop file .data/check-sales-off.
  const checkSecret = secretFile('check-key', () => bytesToHex(randomBytes(32)));
  const checkKey = bytesToHex(ed25519.getPublicKey(hexToBytes(checkSecret)));
  keylog.add('check-key', checkKey, 'signs paid machine checks (x402)');
  const checkRoutes = checkSaleRoutes({
    deps: { upstream, engineBlocks: () => blocks.get(), amdKds, nrasApiKey, build: `r0 gateway (app build ${appRoot})`, secret: () => checkSecret },
    publicKey: checkKey, payTo, demo: upstream.mode === 'demo', facilitatorUrl: process.env.R0_X402_FACILITATOR, lookup: paidLookup(), dir: path.join(DATA, 'x402-jobs'),
    main: mainSale, cap: new Main2Guard(path.join(DATA, 'check-sales-ledger.jsonl'), path.join(DATA, 'check-sales-off'), Date.now, JOB_LIMITS, 'Paid checks', 'checks'),
  });
  // X402-notary: one paid 32-byte hash into the next receipt batch (own note key, own limits, stop file .data/notary-sales-off)
  const notarySecret = secretFile('notary-key', () => bytesToHex(randomBytes(32)));
  const notaryKey = bytesToHex(ed25519.getPublicKey(hexToBytes(notarySecret)));
  keylog.add('notary-key', notaryKey, 'signs notary notes (x402)');
  const notaryRoutes = notarySaleRoutes({
    book: receipts, chain: () => ({ chainId: chain.info.chainId, anchor: chain.info.anchor, network: chain.info.network }), secret: () => notarySecret, publicKey: notaryKey,
    payTo, facilitatorUrl: process.env.R0_X402_FACILITATOR, lookup: paidLookup(), dir: path.join(DATA, 'x402-jobs'),
    main: mainSale, cap: new Main2Guard(path.join(DATA, 'notary-sales-ledger.jsonl'), path.join(DATA, 'notary-sales-off'), Date.now, JOB_LIMITS, 'Notary entries', 'notary entries'),
  });

  // X402-report: one paid report on a Base contract or address (facts by code, text by a Verified model with its
  // receipt). The model call goes through r0's public API like any agent's; its credits are minted here for the paid
  // job. Own limits and ledger, stop file .data/report-sales-off, model runs capped per day (report-runs.json).
  const reportRoutes = reportSaleRoutes({
    read: directReader(), source: directSource(), runs: new RunCounter(reportRunsFile(DATA)),
    write: sdkWriter({ api: process.env.R0_REPORT_API ?? 'https://app.r0.computer/api', models: process.env.R0_REPORT_MODELS?.split(','), tokens: async (n) => {
      const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes)));
      const resps = await issuer.issue(pend.map((p) => p.request));
      return Promise.all(pend.map((p, i) => p.finalize(resps[i])));
    } }),
    payTo, facilitatorUrl: process.env.R0_X402_FACILITATOR, lookup: paidLookup(), dir: path.join(DATA, 'x402-jobs'),
    listed: () => upstream.models().map((m) => m.id), // REPORT-models: the offer names only models r0 lists now
    main: mainSale, cap: new Main2Guard(path.join(DATA, 'report-sales-ledger.jsonl'), path.join(DATA, 'report-sales-off'), Date.now, JOB_LIMITS, 'Paid reports', 'reports'),
  });

  let mainRoutes: Record<string, any> = {};
  let mainIssuer: CreditIssuer | undefined;
  if (gate.on) {
    mainIssuer = await CreditIssuer.create({ keyFile: path.join(SECRETS, 'main2-credit-key.json'), spent: new FileSpentStore(path.join(DATA, 'main2-credits-spent.txt')), origin: MAIN2_ORIGIN });
    const guard = mainGuard!, rpc = mainRpc;
    const mp = createPayments(mainIssuer!, { payTo: gate.payTo, network: BASE_MAINNET, allowMainnet: true, prefix: '/credits/base', guard, settledFile: path.join(DATA, 'main2-settled.txt'), lookup: mainnetPaidLookup(rpc),
      facilitator: new HTTPFacilitatorClient({ url: CDP_FACILITATOR, createAuthHeaders: cdpAuthHeaders(gate.cdp) }) });
    mainRoutes = Object.fromEntries(Object.entries(mp.routes).map(([k, v]) => [k.replace(' /credits/', ' /credits/base/'), v]));
    startReconcile(guard, { client: createPublicClient({ chain: base, transport: http(rpc, { timeout: 15_000 }) }), payTo: gate.payTo, stateFile: path.join(DATA, 'main2-reconcile.json'), refundFile: path.join(DATA, 'main2-refunds.txt'), log: (m) => console.log(m),
      alert: (line) => fs.appendFileSync(process.env.R0_SHIELDED_DAILY_FILE || path.join(os.homedir(), 'work', 'OWNER_TODO.md'), line) });
    // the log promise (log-audit.mjs) allows no long id in a warning: the start of the payee is enough to tell which one
    console.warn(`r0 gateway: MAIN2 mainnet purchases ON, paying to ${gate.payTo.slice(0, 6)}… (see /api/config)`);
  } else console.warn(`r0 gateway: MAIN2 mainnet purchases off (${gate.why})`);

  const sync = new SyncStore(path.join(DATA, 'sync'));
  // Review 110: R0_SYNC_HOLD_MS (0 to 1 hour) shortens the delete hold for the demo stack's browser tests.
  const hold = process.env.R0_SYNC_HOLD_MS;
  if (hold !== undefined) { const n = Number(hold); if (Number.isInteger(n) && n >= 0 && n <= 3_600_000) sync.holdMs = n; else console.error(`r0 gateway: R0_SYNC_HOLD_MS=${hold.slice(0, 20)} is not a whole number from 0 to 3600000; using ${sync.holdMs}`); }
  sync.sweep();
  // SA-logkeep: keep the gateway's own pm2 log to 13 days (privacy policy: 14 days or less)
  startLogTrim(undefined, undefined, (bytes) => log({ event: 'log_trim', bytes }));
  setInterval(() => { try { sync.sweep(); } catch { /* next time */ } }, 24 * 3600_000).unref();
  // S1d: off unless .secrets/shielded.env exists and R0_SHIELDED=1 (owner confirmation)
  // S1d part 2: a separate blind issuer for invite tickets (own key, own origin, own spent list); codes in .data
  const shieldTickets = async () => ({
    issuer: await CreditIssuer.create({ keyFile: path.join(SECRETS, 'shielded-ticket-key.json'), spent: new FileSpentStore(path.join(DATA, 'shielded-tickets-spent.txt')), origin: TICKET_ORIGIN }),
    invites: new InviteBook(path.join(DATA, 'shielded-invites.json')),
  });
  const demoShielded = upstream.mode === 'demo' && process.env.R0_DEMO_SHIELDED === '1';
  const shieldedOn = demoShielded || shieldedSwitchedOn(SECRETS);
  const tickets = shieldedOn ? await shieldTickets() : undefined;
  // S1f: bought Shielded credits, a third blind key (own origin, own spent list). Only x402 purchases are signed with it.
  const shieldCredits = shieldedOn ? await CreditIssuer.create({ keyFile: path.join(SECRETS, 'shielded-credit-key.json'), spent: new FileSpentStore(path.join(DATA, 'shielded-credits-spent.txt')), origin: SHIELDED_CREDIT_ORIGIN }) : undefined;
  if (demoShielded && tickets) tickets.invites.addKnown(process.env.R0_DEMO_INVITE ?? DEMO_INVITE); // demo stacks only: a code the browser test knows
  // S1-trial: public free trial, off unless R0_SHIELDED_TRIAL=1 (owner: "S1 PUBLIC" in TASK.md)
  const trial = shieldedOn && process.env.R0_SHIELDED_TRIAL === '1' ? new ShieldedTrial(await CreditIssuer.create({ keyFile: path.join(SECRETS, 'shielded-trial-key.json'), spent: new FileSpentStore(path.join(DATA, 'shielded-trial-spent.txt')), origin: SHIELDED_TRIAL_ORIGIN })) : undefined;
  const dailyFile = process.env.R0_SHIELDED_DAILY_FILE || undefined;
  // S1-dev: Shielded for programs (SDK, local endpoint, r0 code), off unless R0_SHIELDED_PROGRAMS=1; a fifth blind key;
  // tools/shielded-programs-off.sh closes it at once (stop file), without a restart
  const programs = shieldedOn && process.env.R0_SHIELDED_PROGRAMS === '1' ? { tickets: await CreditIssuer.create({ keyFile: path.join(SECRETS, 'shielded-program-ticket-key.json'), spent: new FileSpentStore(path.join(DATA, 'shielded-program-tickets-spent.txt')), origin: PROGRAM_TICKET_ORIGIN }),
    capUsd: Number(process.env.R0_SHIELDED_PROGRAM_CAP_USD ?? 2), off: () => fs.existsSync(path.join(DATA, 'shielded-programs-off')) } : undefined;
  const addRecord = (r: ShieldRecord) => { receipts.addShielded(recordLeaf(r)); }; // PHALA-shield
  const shielded = demoShielded
    ? new ShieldedService({ seal: sealFromEnv(addRecord), key: () => 'demo', creditUsd: 0.001, start: process.env.R0_DEMO_MANY === '1' ? DEMO_SHIELDED_MANY : DEMO_SHIELDED_START, fetchImpl: demoShieldedFetch(), tickets, credits: shieldCredits, trial, trialOff: () => fs.existsSync(path.join(DATA, 'shielded-trial-off')), dailyFile, programs }) // simulated, demo stacks only
    : shieldedFromEnv(SECRETS, readEnv, { seal: sealFromEnv(addRecord), creditUsd: 0.001, capUsd: Number(process.env.R0_SHIELDED_CAP_USD ?? 5), dataDir: DATA, tickets, credits: shieldCredits, trial, trialOff: () => fs.existsSync(path.join(DATA, 'shielded-trial-off')), dailyFile, programs }); // off unless key file + R0_SHIELDED=1
  shielded?.start();
  // S1f: both Shielded blind keys are in the public key log, so a device can see it got the same keys as everyone else
  // (a key made for one user would link that user's messages).
  if (shielded && tickets) keylog.add('shielded-ticket-key', tickets.issuer.publicKeyB64);
  if (shielded && shieldCredits) keylog.add('shielded-credit-key', shieldCredits.publicKeyB64);
  if (shielded && trial) keylog.add('shielded-trial-key', trial.issuer.publicKeyB64);
  if (shielded && programs) keylog.add('shielded-program-ticket-key', programs.tickets.publicKeyB64);
  // PHALA-relay: the approved code hashes of the enclave relay, so every device can check the relay against this log
  const enclaveRelay = enclaveRelayFromEnv(process.env);
  for (const c of shielded?.sealInfo()?.compose ?? []) keylog.add('forwarder-compose', c, 'Shielded forwarder enclave (dstack app-compose.json)'); // PHALA-shield
  if (enclaveRelay) for (const c of enclaveRelay.composes) keylog.add('relay-compose', c, 'enclave relay at Phala Cloud (dstack app-compose.json)');
  if (mainIssuer) keylog.add('main2-credit-key', mainIssuer.publicKeyB64); // MAIN2-b: users can check the mainnet key like the others
  // M1: remote MCP for web assistants (remoteMcp.ts); off unless R0_REMOTE_MCP=1. Public at mcp.r0.computer once the
  // owner adds its nginx block (OWNER_TODO.md). Its tools reach r0 through the public API, as any client does.
  const remoteIssuer = process.env.R0_REMOTE_MCP_ISSUER ?? 'https://mcp.r0.computer';
  const remote = process.env.R0_REMOTE_MCP === '1' ? remoteMcp({
    issuer: remoteIssuer,
    connectUrl: process.env.R0_REMOTE_MCP_CONNECT ?? 'https://app.r0.computer/#/connect/',
    file: path.join(DATA, 'remote-mcp.json'), checkCredits: (t) => issuer.check(t),
    mcp: { api: process.env.R0_REMOTE_MCP_API ?? 'https://app.r0.computer/api' },
    origins: process.env.R0_REMOTE_MCP_ORIGINS ? process.env.R0_REMOTE_MCP_ORIGINS.split(',') : [],
  }) : undefined;
  // X7: the example agent of agents.r0.computer (its own test wallet in .secrets/agent-demo.env; off without it).
  const agentDemo = new AgentDemo({
    dir: DATA, script: path.join(import.meta.dirname, '../agent-demo/r0-demo-agent.mjs'), keyFile: path.join(SECRETS, 'agent-demo.env'),
    progressFile: process.env.NODE_ENV === 'production' ? path.join(HOME, 'work/PROGRESS.md') : undefined,
    api: process.env.R0_DEMO_AGENT_API, rpc: process.env.R0_DEMO_AGENT_RPC, model: process.env.R0_DEMO_AGENT_MODEL,
  });
  // BOX-page: agents.r0.computer/blackbox (same wallet as the example agent; its own daily counter in box/).
  const boxDemo = new BoxDemo({
    dir: DATA, script: path.join(import.meta.dirname, '../agent-demo/r0-box-agent.mjs'), keyFile: path.join(SECRETS, 'agent-demo.env'),
    signer: () => receipts.signer, proofOf: (leaf) => receipts.proof(leaf), nextAt: () => receipts.dueAt(), every: () => receipts.every(),
    chainOf: (n) => PUBLIC_NETWORKS[n], contractOf: (id) => ANCHOR_CHAINS[id]?.contract,
    progressFile: process.env.NODE_ENV === 'production' ? path.join(HOME, 'work/PROGRESS.md') : undefined,
    api: process.env.R0_DEMO_AGENT_API, rpc: process.env.R0_DEMO_AGENT_RPC, model: process.env.R0_DEMO_AGENT_MODEL,
  });
  // X-openapi: describes the network the gateway sells on (mainnet route only while MAIN2 is on)
  const jobs = JOB_DOCS(PRICES);
  const openapi = JSON.stringify(gate.on ? openApiDoc({ network: BASE_MAINNET, prefix: '/credits/base', packs: PACKS, jobs, jobsMain: true }) : openApiDoc({ network: 'eip155:84532', prefix: '/credits', packs: PACKS, jobs }));
  const openapiRoute = { 'GET /openapi.json': async () => ({ status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' }, body: openapi }) };
  const app = createApp({
    upstream, issuer, keyRing, maxBody: MAX_BODY, amdKds, shielded, seenSignatures, ownTests, busy: new BusyBoard(path.join(DATA, 'provider-busy.json')), spendKeys: () => (mainIssuer ? [mainIssuer] : []), codes: new CodeBook(path.join(DATA, 'credit-codes.json')),
    freeCreditsPerDay: Number(process.env.R0_FREE_CREDITS ?? 20),
    ...(Number(process.env.R0_FREE_DAILY_TOTAL) > 0 ? { freeTotalPerDay: Number(process.env.R0_FREE_DAILY_TOTAL) } : {}), // SEC-self
    freeTotalFile: path.join(DATA, 'free-total.json'), // SA-restart
    ...freeBoostFromEnv(process.env, log), // FREE-day
    nrasApiKey,
    relayLimitPerMin: Number(process.env.R0_RELAY_LIMIT ?? 360),
    gatewayLimitPerMin: Number(process.env.R0_GATEWAY_LIMIT ?? 1200),
    ...(enclaveRelay ? { enclaveRelay: { tokenSha256: enclaveRelay.tokenSha256, limitPerMin: enclaveRelay.limitPerMin } } : {}),
    attestPerMin: Number(process.env.R0_ATTEST_PER_MIN ?? 600),
    extraRoutes: { ...openapiRoute, ...receipts.routes(), ...registry.routes(), ...status.routes(), ...payments.routes, ...checkRoutes, ...notaryRoutes, ...reportRoutes, ...mainRoutes, ...sync.routes(), ...blocks.routes(), ...keylog.routes(), ...chainReadRoutes(), ...stocksRoutes(), ...svagRoutes(), ...agentDemo.routes(), ...boxDemo.routes(), ...(remote?.routes ?? {}) },
    publicConfig: () => ({
      chain: chain.info, receiptSigner: receipts.signer, receiptPqKeyId: receipts.pqKeyId, earKey, checkpointKey, checkKey, notaryKey, packs: PACKS, payTo, paymentNetwork: 'eip155:84532', smartPay: !!pk,
      creditUsd: 0.001, maxUploadBytes: 1_000_000, mainnet: false,
      // MAIN2-b: present only while mainnet purchases are open (main2Gate)
      ...(mainIssuer && gate.on ? { main2: { key: mainIssuer.publicKeyB64, network: BASE_MAINNET, payTo: gate.payTo, packs: PACKS, buy: '/credits/base/buy', limits: LIMITS } } : {}),
      ...(remote ? { remoteMcp: { url: remoteIssuer + '/mcp' } } : {}),
      ...(enclaveRelay ? { enclaveRelay: enclaveRelay.info } : {}), // PHALA-relay
      // W-trade: swaps on Base mainnet in the app. OFF until the owner writes "TRADE GO" in TASK.md and the operator sets it.
      ...(process.env.R0_TRADE_MAINNET === '1' ? { tradeMainnet: true } : {}),
      // W-suite B1: revoke an approval from the approvals view (the user signs in their own wallet). OFF until TRADE GO.
      ...(process.env.R0_WALLET_ACTIONS === '1' ? { walletActions: true } : {}),
      // MAIN-test (1): the owner's one-device preview of mainnet swaps; only the token's SHA-256 is public
      ...(tradePreview ? { tradePreview } : {}),
    }),
  });

  const port = Number(process.env.PORT ?? 8787);
  startHttp(app.handle, { port, host: '127.0.0.1', maxBody: MAX_BODY, trustProxy: true, corsOrigins: process.env.R0_CORS_ORIGINS ? process.env.R0_CORS_ORIGINS.split(',') : undefined, sidecars: parseSidecars(process.env.R0_SIDECAR) });
  log({ event: 'start', mode: upstream.mode, provider: upstream.name, chain: chain.info.network });

  // Testnet: check the key's Base Sepolia balance every hour and deploy the contracts once it is funded; then switch
  // to the public chain at once and anchor every queued receipt batch. Until then this only reads the balance.
  const checkTestnet = async () => {
    const r = await autoDeploy({ privateKey: pk, deploymentsDir: DEPLOY, rpc: process.env.R0_BASE_RPC });
    try { fs.writeFileSync(path.join(DATA, 'testnet.json'), JSON.stringify({ checkedAt: new Date().toISOString(), state: r.state, line: describeDeploy(r) }) + '\n'); } catch { /* status only */ }
    log({ event: 'testnet', status: r.state });
    if ((r.state === 'deployed' || r.state === 'already') && (chain.info.network === 'none' || chain.info.network === 'anvil-fork')) {
      chain = await detectChain(chainOpts);
      await receipts.anchor().catch(() => {});
      await keylog.anchor(chain).catch(() => {});
    }
  };
  if (process.env.R0_AUTO_DEPLOY !== '0') {
    setTimeout(() => checkTestnet().catch(() => {}), 30_000).unref();
    setInterval(() => checkTestnet().catch(() => {}), Number(process.env.R0_TESTNET_CHECK_MS ?? 3600_000)).unref();
  }

  // ANCHOR-1min (owner, 2026-12-28): one round a minute, at most one transaction per round, none when nothing is new.
  // On Base mainnet the rounds slow down as the day's spending nears the limit (anchorEvery); a minute again after
  // 00:00 UTC. The daily limit and the gas price cap stay what they were.
  const anchorBase = Number(process.env.R0_ANCHOR_MS ?? 60_000);
  const spentShare = () => {
    if (chain.info.network !== 'base') return undefined;
    try { return Number(spend.spentToday()) / Number(spend.limitWei); } catch { return 1; } // unreadable ledger: slowest
  };
  const rounds = new AnchorSchedule(path.join(DATA, 'anchor-round.json'), () => anchorEvery(anchorBase, spentShare()));
  receipts.nextAt = () => rounds.nextAt();
  receipts.dueAt = () => rounds.dueAt();
  receipts.every = () => rounds.everyMs();
  // proof.r0.computer/batches.json (Base Sepolia, history) and batches-8453.json (Base mainnet, MAIN1): the lists of
  // anchored receipts as files, for the receipt checker there. Written when a batch is out (or the interval changes);
  // an empty round writes nothing. The interval in the file lets a reader work out the real next round.
  const publishList = () => {
    const dir = process.env.R0_PROOF_DIR;
    if (!dir || !PUBLIC_NETWORKS[chain.info.network]) return;
    for (const [id, name] of [[84532, 'batches.json'], [8453, 'batches-8453.json']] as const) {
      try { fs.writeFileSync(path.join(dir, `.${name}.new`), JSON.stringify(receipts.list(id)) + '\n', { mode: 0o644 }); fs.renameSync(path.join(dir, `.${name}.new`), path.join(dir, name)); }
      catch (e: any) { log({ event: 'batch_list_error', reason: String(e?.code ?? 'write failed') }); }
    }
  };
  receipts.onAnchored = publishList;
  // MAIN1 step 7: the hot wallet's balance, every hour. Under 0.001 ETH the owner gets a top-up note (once a day);
  // anchoring goes on while it can, and batches it cannot pay for stay queued (never lost).
  const checkBalance = async () => {
    const c = chain;
    if (c.info.network !== 'base' || !c.pub || !mainnetKey) return;
    const me = privateKeyToAccount(mainnetKey).address;
    const wei: bigint = await c.pub.getBalance({ address: me });
    try { fs.writeFileSync(path.join(DATA, 'mainnet.json'), JSON.stringify({ checkedAt: new Date().toISOString(), address: me, balanceEth: ethText(wei), spentTodayEth: ethText(spend.spentToday()) }) + '\n'); } catch { /* status only */ }
    const use = spend.dailyUse();
    if (lowBalance(wei, use)) {
      ownerNote(OWNER_TODO, 'mainnet-topup', `Top up the Base mainnet hot wallet`
        + `\n\n${me} holds ${ethText(wei)} ETH on Base mainnet: under ${ethText(MAINNET_LOW_BALANCE_WEI)}, or under 14 days at the last 7 days' use (${ethText(use)} ETH a day).`
        + ` It pays for the receipt batches (one a minute while answers come in) and enclave records. Send Base mainnet ETH to that address. Until then receipts stay queued; none are lost.`);
      log({ event: 'mainnet_low_balance', chain: 'base' });
    }
  };
  setTimeout(() => checkBalance().catch(() => {}), 60_000).unref();
  setInterval(() => checkBalance().catch(() => {}), 3600_000).unref();
  // ANCHOR-1min (5): the key log head goes out only when it changed (keylog.anchor checks), at most once an hour as
  // before, and never in a round that already sent a receipt batch (one transaction per round).
  let keylogAt = 0, lastEvery = rounds.everyMs();
  rounds.start(async () => {
    const sent = await receipts.anchor().catch(() => true);   // one after the other: both send from the same key
    let did = sent;
    if (!sent && Date.now() - keylogAt >= 3600_000) { keylogAt = Date.now(); await keylog.anchor(chain).catch(() => {}); did = true; }
    const every = rounds.everyMs();
    if (every !== lastEvery) { lastEvery = every; publishList(); did = true; } // the files say the new interval
    return did;
  });
  publishList();
  receipts.locate().then(publishList).catch(() => {});
  setTimeout(() => registry.runOnce().catch(() => {}), 5_000).unref();
  setInterval(() => registry.runOnce().catch(() => {}), 6 * 3600_000).unref();
  const statusEvery = Number(process.env.R0_STATUS_MS ?? 30 * 60_000);
  setTimeout(() => status.runOnce().catch(() => {}), 20_000).unref();
  setInterval(() => status.runOnce().catch(() => {}), statusEvery).unref();
  // When a key is added later and the gateway switches to live, record the new enclaves right away.
  let lastMode = upstream.mode;
  setInterval(() => { if (upstream.mode !== lastMode) { lastMode = upstream.mode; registry.runOnce().catch(() => {}); } }, 30_000).unref();
}

// Review 110: the error code (EADDRINUSE …) survives the log rules; the message can name the bind address, which the
// rules drop, so it is logged without addresses.
main().catch((e) => {
  const msg = String(e?.message ?? e).replace(/\[?[0-9a-fA-F:.]*[:.][0-9a-fA-F:.]*\]?:\d+|127\.0\.0\.1|::1?\b/g, '<local address>');
  log({ event: 'fatal', ...(typeof e?.code === 'string' ? { reason: e.code } : {}), error: msg.slice(0, 80) });
  process.exit(1);
});
