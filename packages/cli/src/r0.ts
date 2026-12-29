// r0 command line: check r0 receipts, enclaves and the web app from your own computer.
//   r0 verify <receipt.json | proof.json>          check an answer receipt (signatures, conversation hash, anchoring);
//                                                  a proof file also redoes the attestation check behind it, offline;
//                                                  a chat audit file checks every answer of a chat; a Shielded
//                                                  record file (--question FILE.json --answer FILE: its hashes too)
//   r0 verify-share <link | file>                   a shared answer, checked as the app's share page does (r0 verify
//                                                  also takes a shared file); the text is printed only if it passes
//   r0 verify-enclave [ID | --model ID | --provider ID] [--direct]
//                                                  fresh attestation of an enclave, checked here (--direct: straight
//                                                  from the provider, no r0 server involved)
//   r0 verify-app [--root HASH] [--origin URL]     every file of the web app against its build manifest
//   r0 keylog [--state FILE] [--root HASH]         r0's public key log: signed, complete, contains every key r0 gives
//                                                  out (and --root), and only grew since the head saved in FILE
//   r0 keylog ... [--witness NAME:KEY,...]         also require cosignatures by these witnesses
//   r0 keylog --compare CODE                       compare someone else's head code (r0head1:...) with your log
//   r0 witness --key FILE --state FILE --name NAME run one witness round: check the log only grew, cosign its head
//                                                  (key FILE is created on first run; run it from cron, e.g. hourly)
//   r0 verify-evidence <evidence.json> [--fresh]   redo an answer's attestation check from its saved evidence, offline
//                                                  (--fresh: today, with new Intel collateral and r0's block list)
//   r0 verify-enclave ... --ear [--ear-key FILE]   print the result as an IETF RATS EAR claims-set (signed as a JWT
//   r0 verify-check <check.json> [--key HEX]       a paid machine check from r0's server (POST /api/check, x402):
//                                                  r0's signature, and every check repeated here offline
//   r0 verify-notary <hash | note.json> [--key HEX] is this hash timestamped in a batch on Base (paid notary, x402)
//   r0 buy check|notary|report <arg> --key-file F  X402-live: one paid job (test USDC), checked before signing and after
//   r0 verify-report <report.json>                 a paid chain report (POST /api/report, x402): receipt + facts/text match
//   r0 verify-enclave ... --save-evidence FILE     keep the raw evidence of this check (redo it later with verify-evidence)
//                                                  with --ear-key; the key file is created on first use)
//   r0 ear                                         r0's own signed results (EAR JWTs) from its status watcher, checked
//   r0 status                                      r0's attestation history (last 24 hours)
//   r0 models                                      models offered now
//   r0 serve [--port N] (--key-file FILE | --free)  W6: OpenAI-compatible endpoint on 127.0.0.1 for your agents; each call
//                                                  is checked and end-to-end encrypted on this machine, paid with x402
//                                                  blind credits from your Base Sepolia key, and answered with a receipt
//   r0 advisories                                  the hardware and inference engine advisories r0 checks, and how (items 92, 134)
// Options: --api URL (default https://app.r0.computer/api), --json. Exit code 1 if any check fails (with --strict, also
// on any warning: verify-enclave exits 1, chat sends nothing).
// Also importable: import { verifyEnclave, verifyReceiptFile, verifyAppBuild, status } from './r0.mjs'
import { pastedKey, keyProblem, pastedHash, HEX_KEY } from './pasted.ts';
import { stallFetch } from './stallFetch.ts';
import { strictReason } from '../../attest/src/strict.ts';
import { chainText } from '../../attest/src/anchorCheck.ts';
import { advisoryTable, advisoryLines } from '../../attest/src/advisories.ts';
import { ENGINE_ADVISORIES, REVIEWED as ENGINE_REVIEWED, advisoryUrl, engineAdvisoryLines } from '../../attest/src/engineAdvisories.ts';
import { errorDoc } from '../../attest/src/checkDocs.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyShare } from './sdk.ts';
import { statusLines } from './statusText.ts';
import { relayCheckNow } from './sdk.ts';
import { fetchConfig, ctCerts, verifyDownload, syncDelete, chat, verifyReceiptFile, verifyEnclave, verifyAppBuild, verifyKeyLog, checkRelayKeys, compareKeyLogHead, encodeHead, witnessRound, verifyEvidenceFile, verifyCheckFile, verifyNotary, verifyShieldRecord, verifyReportFile, statusEar, status, DEFAULT_API } from './sdk.ts';
import { earFromVerification, signEar, earPublicKey } from '../../attest/src/ear.ts';
import { isBundle, checkBundleEvidence } from '../../attest/src/proofBundle.ts';
const R0_VERSION = '0.1.0';
import { isChatProof, checkChatProof, auditSummary } from '../../attest/src/chatProof.ts';
import { parseWitnesses, witnessPublicKey } from '../../attest/src/witness.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import type { Check } from '../../attest/src/types.ts';
/** NIGHT-51d: how long r0 serve lets answers in progress finish after a stop (docker stop waits 10 s before it kills). */
export const DRAIN_MS = 5_000;
import { printable } from '../../code/src/visible.ts';

export * from './sdk.ts';
export { R0, R0Error, type R0Options, type Completion, type Chunk, type CompletionParams } from './client.ts';

const MARK: Record<string, string> = { pass: '[ ok ]', fail: '[FAIL]', warn: '[warn]', skip: '[skip]' };
const USAGE = `usage:
  r0 chat [--model ID] [--key-file FILE | --pool FILE] [--receipt FILE] [--state FILE] [--no-pace] [--no-cache-salt] [--reasoning] [--strict] "question" | -   (- reads the question from standard input)
  r0 verify <receipt.json | shielded-record.json [--question MESSAGES.json --answer FILE]>
  r0 verify-share <app.r0.computer/#/s/... link | shared file>
  r0 verify-enclave [ID | --model ID | --provider ID] [--direct] [--strict] [--ear [--ear-key FILE]]
  r0 certs [--domain NAME] [--from FILE] [--state FILE]   (certificates in CT logs vs r0's key log)
  r0 ear
  r0 verify-app [--root HASH] [--origin URL]
  r0 keylog [--state FILE] [--root HASH] [--witness NAME:KEY,...] [--compare CODE]
  r0 keys
  r0 witness --key FILE --state FILE --name NAME
  r0 verify-evidence <evidence.json> [--fresh]
  r0 buy check <model> | notary <0x hash | --file PATH> | report <0x address> --key-file FILE [--out FILE] [--network base --yes]   (one paid job, x402 on Base Sepolia test USDC, or real USDC on Base with --network base (sold since 2026-12-26); checked before signing and after)
  r0 verify-notary <0x hash | note.json> [--key HEX]   (a timestamped hash: in which batch on Base, and since when)
  r0 verify-check <check.json> [--key HEX]   (a paid machine check from r0's server: signature, then every check repeated offline)
  r0 verify-report <report.json>   (a paid report on a Base address: its receipt, and that the facts and text are what it covers)
  r0 verify-enclave ... --save-evidence FILE
  r0 status
  r0 relay-check [--relay enclave] [--json]   (the enclave relay at Phala Cloud: its checks, when its code last changed and what waits, from r0's delay contract on Base)
  r0 models
  r0 serve [--port 8790] (--key-file FILE | --pool FILE | --free | R0_CODE set) [--token-file FILE] [--receipts FILE] [--strict]   (OpenAI-compatible endpoint on 127.0.0.1; R0_SHIELDED_INVITE=r0i-... adds Shielded models, used only when named)
  r0 endpoint [--port 8790] (--key-file FILE | --pool FILE | --free | R0_CODE set) [--strict]   (r0 serve for coding tools: a local key, receipts kept on this computer)
  r0 mcp (--key-file FILE | --free | R0_CODE set) [--pool FILE] [--strict]   (MCP server on standard input/output, for Claude Desktop, Cursor and other MCP clients)
  r0 advisories
  r0 verify-download [--state FILE] <file>   (is this file (r0.mjs, r0-relay.mjs, or node.mjs / browser.mjs of the SDK) one r0 published in its key log?)
  r0 sync-delete [--state FILE] (- | --code-file FILE)   (deletes the synced copy; the sync code is read from standard input or a file)
options: --api URL (default ${DEFAULT_API}), --json, --relay URL (a third-party OHTTP relay) or --relay enclave (r0's enclave relay at Phala Cloud, once offered), --config FILE (from r0 save-config FILE: no direct request to r0), --plain-ohttp (RFC 9458 messages)`;

export function parseArgs(argv: string[]): { cmd?: string; pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = [], flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (['direct', 'json', 'help', 'fresh', 'ear', 'no-pace', 'no-cache-salt', 'reasoning', 'strict', 'free', 'plain-ohttp'].includes(k) || v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; } }
    else pos.push(a);
  }
  return { cmd: pos.shift(), pos, flags };
}

export function printChecks(checks: Check[], out: (s: string) => void) {
  for (const c of checks) out(`${MARK[c.status] ?? c.status} ${c.label}${c.detail ? `\n         ${c.detail}` : ''}${(c.links ?? []).map((l) => `\n         ${l.text}: ${l.href}`).join('')}`);
}

/** Reads the question from standard input (`r0 chat -`, item 80), at most 1 MB. */
const MAX_STDIN = 1_000_000;
/** U-codes: the credits file of `serve` and `mcp` (--pool, or ~/.r0/agent-credits.json). */
/** Where the blind credits come from for serve, endpoint and chat: a test wallet key file (x402 packs), a credit code
 *  (R0_CODE), a pool file, or the free tier (undefined). A number is an exit code: nothing was sent. */
/** NIGHT-4an: options r0 serve and r0 endpoint read. Others were ignored without a word: `--host 0.0.0.0` (as Docker
 *  guides write it) still listened on 127.0.0.1 only, so a mapped port answered nothing and nobody said why. */
export const SERVE_OPTIONS = ['port', 'key-file', 'pool', 'free', 'token-file', 'receipts', 'strict', 'api', 'config', 'relay', 'plain-ohttp', 'no-pace', 'no-cache-salt', 'json', 'help'];
const editDistance = (a: string, b: string) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
export function serveOptionProblem(cmd: string, given: string[], port: number): string | undefined {
  const k = given.find((x) => !SERVE_OPTIONS.includes(x));
  if (k === undefined) return undefined;
  if (/^(host|hostname|bind|listen|address|addr|ip|interface)$/i.test(k)) return `r0 ${cmd} has no --${k}: it listens on 127.0.0.1 only, because anyone who can reach it can spend your credits. In Docker, run it in the same container as the program that calls it (which then uses http://127.0.0.1:${port}/v1), or on Linux with docker run --network host. Nothing was started.`;
  const near = SERVE_OPTIONS.filter((o) => o !== 'help' && editDistance(k, o) <= 2).sort((a, b) => editDistance(k, a) - editDistance(k, b))[0];
  return `--${k} is not an option of r0 ${cmd}${near ? `: did you mean --${near}?` : '.'} Nothing was started. Its options: ${SERVE_OPTIONS.filter((o) => !['json', 'help', 'config', 'api', 'relay', 'plain-ohttp', 'no-pace', 'no-cache-salt'].includes(o)).map((o) => '--' + o).join(', ')} (r0 help lists all).`;
}

async function creditSource(flags: Record<string, string | boolean>, net: Record<string, unknown>, out: (l: string) => void): Promise<{ tokens?: import('./agent.ts').TokenSource } | number> {
  const { x402Credits, codeCredits, TokenPool, creditsDir } = await import('./agent.ts');
  const codePool = poolOf(TokenPool, creditsDir);
  const keyFile = typeof flags['key-file'] === 'string' ? flags['key-file'] : undefined;
  const havePool = typeof flags.pool === 'string' && fs.existsSync(flags.pool);
  if (!keyFile && !process.env.R0_CODE && !havePool && flags.free !== true) { out('Give --key-file FILE (a Base Sepolia test wallet key that holds test USDC, to buy credits with x402), a credit code in the R0_CODE environment variable, --pool FILE (credits you already have), or --free (the public free tier, for trying it out).'); return 2; }
  let tokens;
  if (keyFile) {
    const st = fs.statSync(keyFile);
    if (st.mode & 0o077) out(`warning: ${keyFile} can be read by other users of this machine; chmod 600 it`);
    const kt = fs.readFileSync(keyFile, 'utf8'), k = pastedKey(kt); // NIGHT-53d: quotes around it (a .env habit) are dropped
    if (!HEX_KEY.test(k)) { out(`${keyFile} must hold only a hex private key (64 hex characters, with or without 0x; test network only): ${keyProblem(kt)}`); return 2; }
    const poolFile = typeof flags.pool === 'string' ? flags.pool : path.join(os.homedir(), '.r0', 'agent-credits.json');
    creditsDir(fs, poolFile, path.dirname(poolFile));
    const pool = new TokenPool(poolFile, fs);
    tokens = x402Credits({ ...net, privateKey: (k.startsWith('0x') ? k : '0x' + k) as `0x${string}`, pool, onBuy: (n, tx) => out(`bought ${n} credits with x402 on Base Sepolia${tx ? ` (tx ${tx})` : ''}`) });
    out(`credits: ${pool.left()} in ${poolFile} (bearer tokens: keep this file private)`);
  }
  else if (process.env.R0_CODE) { // U-codes: from the environment, not an argument (the process list shows arguments)
    const pool = codePool(flags);
    tokens = codeCredits({ ...net, code: process.env.R0_CODE, pool });
    out(`credits from your code are kept in ${pool.file} (bearer tokens: keep this file private); the code is claimed once, at the first request`);
  }
  else if (havePool) { // OC1: spend credits already in a pool file; nothing is bought
    const { savedCredits } = await import('./agent.ts');
    const pool = codePool(flags);
    tokens = savedCredits({ ...net, pool });
    out(`credits: ${pool.left()} in ${pool.file} (bearer tokens: keep this file private); nothing is bought when they run out`);
  }
  return { tokens };
}

function poolOf(TP: typeof import('./agent.ts').TokenPool, creditsDir: typeof import('./agent.ts').creditsDir) {
  return (flags: Record<string, string | boolean>) => {
    const file = typeof flags.pool === 'string' ? flags.pool : path.join(os.homedir(), '.r0', 'agent-credits.json');
    creditsDir(fs, file, path.dirname(file));
    return Object.assign(new TP(file, fs), { file });
  };
}
async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of process.stdin) { n += (c as Buffer).length; if (n > MAX_STDIN) throw new Error('the question on standard input is larger than 1 MB'); parts.push(c as Buffer); }
  return Buffer.concat(parts).toString('utf8');
}

/** The opencode.json that `r0 endpoint` prints. NIGHT-4e: the same as docs.r0.computer/opencode (tools on for the
 *  models that passed the tool test, sharing off so OpenCode never uploads a session to a share link). */
export function openCodeConfig(port = 8790) {
  const m = (name: string) => ({ name, tool_call: true });
  return { $schema: 'https://opencode.ai/config.json',
    provider: { r0: { npm: '@ai-sdk/openai-compatible', name: 'r0 (verified)', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: '{file:~/.r0/local-key}' },
      models: { 'Qwen/Qwen3.6-35B-A3B-FP8': m('Qwen3.6 35B A3B (r0)'), 'tinfoil/gpt-oss-120b': m('gpt-oss 120B (r0)'), 'Qwen/Qwen3.8-27B': m('Qwen3.8 27B (r0)') } } },
    model: 'r0/Qwen/Qwen3.6-35B-A3B-FP8', share: 'disabled' };
}

export async function main(argv: string[], out: (s: string) => void = console.log, fetchImpl?: typeof fetch, stdin: () => Promise<string> = readStdin): Promise<number> {
  const { cmd, pos, flags } = parseArgs(argv);
  const api = typeof flags.api === 'string' ? flags.api : DEFAULT_API;
  // Item 125: --relay URL (a third party's OHTTP relay) and --plain-ohttp (RFC 9458 messages) for every relayed call.
  // PHALA-relay: --relay enclave = the relay r0 deploys in an enclave at Phala Cloud, checked before the first request
  if (flags.relay !== undefined && (typeof flags.relay !== 'string' || (flags.relay !== 'enclave' && !/^https?:\/\//.test(flags.relay)))) { out('--relay needs the relay URL (https://...), or "enclave" for the enclave relay at Phala Cloud'); return 2; }
  let savedConfig: any;
  if (typeof flags.config === 'string') { try { savedConfig = JSON.parse(fs.readFileSync(flags.config, 'utf8')); } catch { out('--config: not a readable configuration file (make one with "r0 save-config FILE")'); return 2; } }
  // NIGHT-48c: requests over a silent connection end with a plain sentence after 75 s (Node waits about five minutes)
  const net = { api, fetchImpl: stallFetch(fetchImpl ?? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init))), ...(flags.relay === 'enclave' ? { enclaveRelay: true } : typeof flags.relay === 'string' ? { relayUrl: flags.relay } : {}), ...(flags['plain-ohttp'] === true ? { plainOhttp: true } : {}), ...(savedConfig ? { savedConfig } : {}) };
  const json = !!flags.json;
  // NIGHT-50d: what r0 prints for people shows control characters, direction marks and characters that print as
  // nothing as codes: receipts, proof files and shared links come from other people, and an escape code in a shared
  // question could move the cursor and write over the verdict above it. --json stays exact (JSON escapes control
  // characters itself), and so does an answer of r0 chat that goes to a pipe or a file.
  const rawOut = out;
  if (!json) out = (s: string) => rawOut(printable(s));
  const answerOut = !json && !process.stdout.isTTY ? rawOut : out;
  const fail = (checks: Check[]) => (checks.some((c) => c.status === 'fail') ? 1 : 0);
  try {
    // U-verifyshare: a shared answer, from its link or its file
    const isLink = (x?: string) => !!x && /^https?:\/\/\S*#\/s\//.test(x);
    let shareText: string | undefined;
    if (cmd === 'verify-share') {
      if (!pos[0]) { out(USAGE); return 2; }
      shareText = isLink(pos[0]) ? pos[0] : fs.readFileSync(pos[0], 'utf8');
    } else if (cmd === 'verify' && pos[0] && !isLink(pos[0])) {
      const t = fs.readFileSync(pos[0], 'utf8');
      if (/^\s*\{\s*"k"\s*:\s*"r0-share"/.test(t)) shareText = t;
    } else if (cmd === 'verify' && isLink(pos[0])) shareText = pos[0];
    if (shareText !== undefined) {
      const r = await verifyShare(shareText, { ...net });
      if (json) { out(JSON.stringify(r, null, 1)); return r.ok ? 0 : 1; }
      const TITLE = { verified: 'Verified answer', partly: 'Partly verified answer', demo: 'Demo answer (test server)', failed: 'Not verified', unchecked: 'Could not check now' } as const;
      out(`${TITLE[r.verdict]}: ${r.why}`);
      out(`${r.model} at ${r.provider}, answered ${r.answeredAt}${r.fromEnclave ? '; the answer was opened here from the enclave\'s signed reply' : '; the text is what the sender\'s app recorded'}`);
      printChecks(r.checks, out);
      if (r.opened) {
        if (r.opened.question !== undefined) out(`\nquestion:\n${r.opened.question}`);
        out(`\nanswer:\n${r.opened.answer}`);
      } else out('the text is not printed: it could not be checked');
      return r.ok ? 0 : 1;
    }
    if (cmd === 'verify') {
      if (!pos[0]) { out(USAGE); return 2; }
      // NIGHT-4al: the receipts file r0 serve --receipts and r0 endpoint write holds one {at, model, receipt} per line
      // (lines of bare receipts too): every receipt is checked. A single such line is one receipt.
      const text = fs.readFileSync(pos[0], 'utf8');
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const unwrap = (x: any) => (x && typeof x === 'object' && !x.core && !x.kind && !x.record && x.receipt && typeof x.receipt === 'object' ? x.receipt : x);
      if (lines.length > 1 && lines.every((l) => l.startsWith('{'))) {
        let list: any[];
        try { list = lines.map((l) => unwrap(JSON.parse(l))); } catch { list = []; }
        if (list.length) {
          const results: { ok: boolean; model?: string; answeredAt?: string; receiptHash?: string; checks: Check[] }[] = [];
          for (const r of list) {
            try { const v = await verifyReceiptFile(r, { ...net }); results.push({ ok: !v.checks.some((c) => c.status === 'fail'), model: r.core?.model, answeredAt: r.core?.answeredAt, receiptHash: r.receiptHash, checks: v.checks }); }
            catch (e: any) { results.push({ ok: false, checks: [{ id: 'read', label: 'Read the receipt', status: 'fail', detail: e?.message ?? String(e), by: 'this computer' } as Check] }); }
          }
          const bad = results.filter((x) => !x.ok).length;
          if (json) { out(JSON.stringify({ ok: !bad, receipts: results }, null, 1)); return bad ? 1 : 0; }
          results.forEach((x, i) => {
            out(`${x.ok ? MARK.pass : MARK.fail} receipt ${i + 1}: ${x.model ?? 'unreadable'}${x.answeredAt ? `, answered ${x.answeredAt}` : ''}`);
            if (!x.ok) printChecks(x.checks.filter((c) => c.status === 'fail'), out);
          });
          out(bad ? `${bad} of ${results.length} receipts failed a check.` : `All ${results.length} receipts are valid.`);
          return bad ? 1 : 0;
        }
      }
      const file = unwrap(JSON.parse(text));
      if (file?.kind === 'r0-chat-proof') {
        // A chat's audit file: every answer's receipt, evidence and binding.
        if (!isChatProof(file)) { out('error: incomplete audit file'); return 1; }
        const res = await checkChatProof(file, async (r) => (await verifyReceiptFile(r, { ...net })).checks, 'this computer');
        if (json) { out(JSON.stringify(res, null, 1)); return res.ok ? 0 : 1; }
        for (const a of res.answers) {
          out(`${a.ok ? MARK.pass : MARK.fail} answer ${a.index + 1}: ${a.model}, ${a.answeredAt}${a.receiptOnly ? ' (receipt only: evidence not kept)' : ''}`);
          if (!a.ok) printChecks([...a.receipt, ...(a.bind ? [a.bind] : []), ...(a.attestation?.checks ?? [])].filter((c) => c.status === 'fail'), out);
        }
        out(auditSummary(res.answers));
        return res.ok ? 0 : 1;
      }
      if (file?.kind === 'r0-answer-proof') {
        // Full proof: the receipt, the attestation evidence behind it, and that the two belong together.
        if (!isBundle(file)) { out('error: incomplete proof file'); return 1; }
        const res = await verifyReceiptFile(file.receipt, { ...net });
        const { attestation, bind } = await checkBundleEvidence(file, {}, 'this computer');
        const att = attestation.checks.map((c) => ({ ...c, by: c.by.replace(/your browser/g, 'this computer') }));
        const all = [...res.checks, bind, ...att];
        if (json) out(JSON.stringify({ ok: !all.some((c) => c.status === 'fail'), receipt: res.checks, bind, attestation: { ...attestation, checks: att } }, null, 1));
        else {
          out(`proof for ${file.receipt.core.model} via ${file.receipt.core.provider}, answered ${file.receipt.core.answeredAt}`);
          out('receipt:'); printChecks(res.checks, out);
          out('evidence (checked offline, as at the time of the answer):'); printChecks([bind, ...att], out);
          out(all.some((c) => c.status === 'fail') ? 'Proof failed a check.' : 'Proof is valid.');
        }
        return fail(all);
      }
      if (file?.record?.kind === 'r0-shielded-record') {
        // PHALA-shield: a Shielded record (the forwarder enclave's signed statement), not a Verified receipt
        const messages = typeof flags.question === 'string' ? JSON.parse(fs.readFileSync(flags.question, 'utf8')) : undefined;
        const answer = typeof flags.answer === 'string' ? fs.readFileSync(flags.answer, 'utf8') : undefined;
        const v = await verifyShieldRecord(file, { ...net, messages, answer });
        if (json) { out(JSON.stringify(v, null, 1)); return v.ok ? 0 : 1; }
        out(`Shielded record: ${v.record.model} (as the provider reported it) at ${v.record.host}, ${v.record.at}`);
        printChecks(v.checks.map((c) => ({ ...c, by: 'this computer' })) as Check[], out);
        if (!v.keyLogRead) out(`${MARK.warn} The forwarder's build was not checked: r0's public key log could not be read`);
        if (!messages || answer === undefined) out(`${MARK.skip} The question and answer hashes were not checked (give --question and --answer with the exact text sent, placeholders included)`);
        const a2 = v.anchor;
        if (a2.state === 'anchored') out(`${MARK.pass} Its hash is in a batch on ${chainText(a2.chainId)} since ${new Date(a2.time * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC\n         root ${a2.root}, transaction ${a2.tx}`);
        else out(`${MARK[a2.state === 'pending' ? 'warn' : 'fail']} ${a2.state === 'pending' ? 'Its hash is not in a batch on the chain yet (batches usually go out within a minute)' : `${a2.state === 'unknown' ? 'Could not check the chain' : 'Does not match'}: ${a2.why}`}`);
        out(v.ok ? `${v.says} ${v.limits}` : v.says); // NIGHT-45d: says is RECORD_FAILED then
        return v.ok ? 0 : 1;
      }
      const r = file;
      const res = await verifyReceiptFile(r, { ...net });
      if (json) out(JSON.stringify(res, null, 1));
      else {
        out(`receipt for ${r.core?.model} via ${r.core?.provider}, answered ${r.core?.answeredAt}`);
        printChecks(res.checks, out);
        out(res.ok ? 'Receipt is valid.' : 'Receipt failed a check.');
      }
      return fail(res.checks);
    }
    if (cmd === 'verify-enclave') {
      // NIGHT-4ah: `r0 verify-enclave <id>` (no --model) checked the first listed model and said Verified: the id was ignored
      if (pos.length > 1 || (pos.length && (typeof flags.model === 'string' || typeof flags.provider === 'string'))) throw new Error('give one model, as r0 verify-enclave <model> or --model <model>');
      if (pos.length) flags.model = pos[0];
      const v = await verifyEnclave({ ...net, model: typeof flags.model === 'string' ? flags.model : undefined, provider: typeof flags.provider === 'string' ? flags.provider : undefined, direct: !!flags.direct });
      if (flags.ear) {
        const claims = earFromVerification(v, { build: 'r0 command line', developer: 'this computer' });
        if (typeof flags['ear-key'] === 'string') {
          const kf = flags['ear-key'];
          if (!fs.existsSync(kf)) fs.writeFileSync(kf, bytesToHex(randomBytes(32)) + '\n', { mode: 0o600, flag: 'wx' });
          const sk = fs.readFileSync(kf, 'utf8').trim();
          out(signEar(claims, sk));
          out(`# EdDSA public key ${earPublicKey(sk)}`);
        } else out(JSON.stringify(claims, null, 1));
      } else if (json) out(JSON.stringify({ ...v, evidence: undefined }, null, 1));
      else {
        out(`${v.model} (${v.provider})${flags.direct ? ', fetched straight from the provider' : ', fetched through the r0 relay'}`);
        printChecks(v.checks, out);
        out(v.summary);
        if (v.identity?.measurement) out(`measurement ${v.identity.measurement}`);
      }
      // Item 93: --strict makes any warning count, as strict mode does in the app (exit code 1).
      const strictWhy = flags.strict === true ? strictReason(v) : undefined;
      if (strictWhy && !json && !flags.ear) out(`Strict mode: not every check passed (${strictWhy}).`);
      if (typeof flags['save-evidence'] === 'string' && v.evidence) {
        fs.writeFileSync(flags['save-evidence'], JSON.stringify(v.evidence) + '\n');
        if (!json && !flags.ear) out(`evidence saved to ${flags['save-evidence']}; redo this check later with: r0 verify-evidence ${flags['save-evidence']}`);
      }
      return v.state === 'failed' || strictWhy ? 1 : 0;
    }
    if (cmd === 'verify-app') {
      const res = await verifyAppBuild({ origin: typeof flags.origin === 'string' ? flags.origin : undefined, root: typeof flags.root === 'string' ? flags.root : undefined, fetchImpl });
      if (json) out(JSON.stringify(res, null, 1));
      // NIGHT-4c: the manifest's commit is r0's internal numbering; a developer looking for it on GitHub finds nothing.
      else { out(`root ${res.root}\ncommit ${res.commit} (r0's own numbering)`); printChecks(res.checks, out); out(`Public source: the commit at https://github.com/r0computer/r0 whose message names root ${res.root.slice(0, 16)}… (git log --grep=${res.root.slice(0, 16)}); a deploy from the last minutes may not be there yet.`); }
      return fail(res.checks);
    }
    if (cmd === 'serve' || cmd === 'endpoint') {
      // OC1: `r0 endpoint` is `r0 serve` for coding tools: a random local key (kept in ~/.r0/local-key), strict checks,
      // and every receipt kept in ~/.r0/receipts.jsonl.
      const ep = cmd === 'endpoint';
      // W6. Secrets come from files, never from arguments (they would show in the process list and shell history).
      const { serve, TokenPool, creditsDir } = await import('./agent.ts');
      const port = typeof flags.port === 'string' ? Number(flags.port) : 8790;
      if (!Number.isInteger(port) || port < 0 || port > 65535) { out('--port must be a port number'); return 2; }
      const odd = serveOptionProblem(cmd, Object.keys(flags), port);
      if (odd) { out(odd); return 2; }
      const src = await creditSource(flags, net, out);
      if (typeof src === 'number') return src;
      const tokens = src.tokens;
      const keyFile = typeof flags['key-file'] === 'string', havePool = typeof flags.pool === 'string' && fs.existsSync(flags.pool);
      const r0dir = path.join(os.homedir(), '.r0');
      let token = typeof flags['token-file'] === 'string' ? fs.readFileSync(flags['token-file'], 'utf8').trim() : undefined;
      let onReceipt: ((r: unknown, model: string) => void) | undefined;
      if (ep) {
        fs.mkdirSync(r0dir, { recursive: true, mode: 0o700 });
        const kf = path.join(r0dir, 'local-key');
        if (!token) {
          if (!fs.existsSync(kf)) fs.writeFileSync(kf, 'r0-local-' + (await import('node:crypto')).randomBytes(24).toString('hex') + '\n', { mode: 0o600 });
          token = fs.readFileSync(kf, 'utf8').trim();
        }
        const rf = path.join(r0dir, 'receipts.jsonl');
        onReceipt = (r, model) => fs.appendFileSync(rf, JSON.stringify({ at: new Date().toISOString(), model, receipt: r }) + '\n', { mode: 0o600 });
      }
      // NIGHT-4ak: frameworks that read only the OpenAI fields (LangChain, LlamaIndex, ...) drop the r0 field with the
      // receipt; --receipts FILE keeps each receipt on this computer, as r0 endpoint does in ~/.r0/receipts.jsonl
      if (!ep && typeof flags.receipts === 'string') {
        const rf = path.resolve(flags.receipts);
        fs.mkdirSync(path.dirname(rf), { recursive: true, mode: 0o700 });
        onReceipt = (r, model) => fs.appendFileSync(rf, JSON.stringify({ at: new Date().toISOString(), model, receipt: r }) + '\n', { mode: 0o600 });
        out(`receipts: appended to ${rf} (they hold the conversation: keep the file private)`);
      } else if (!ep && flags.receipts !== undefined) { out('--receipts needs a file name'); return 2; }
      const strict = flags.strict === true; // a failed check always refuses; --strict refuses on a warning too
      // S1-dev: Shielded models (the provider reads what is sent) only with an invite code, from the environment
      const invite = process.env.R0_SHIELDED_INVITE?.trim();
      let shielded;
      if (invite) {
        const tf = path.join(r0dir, 'agent-shielded-tickets.json');
        creditsDir(fs, tf, r0dir);
        shielded = { invite, pool: new TokenPool(tf, fs) };
        out(`Shielded models on (R0_SHIELDED_INVITE): only when a request names one ("shielded/..."; list them with GET /v1/models?shielded=1). Their provider reads what is sent; personal data is swapped on this computer first. Tickets are kept in ${tf}`);
      }
      const s = await serve({ ...net, port, tokens, token, strict, onReceipt, shielded, freeHint: 'agent-api.html#start-it', log: (l) => out(`${new Date().toISOString().slice(11, 19)} ${l}`) });
      const a = s.address() as { port: number };
      out(`r0 agent endpoint on http://127.0.0.1:${a.port}/v1 (OpenAI-compatible: POST /v1/chat/completions, GET /v1/models, GET /v1/models/{model})${token ? '; send Authorization: Bearer <token>' : ''}`);
      out(keyFile ? 'paying with x402 blind credits (Base Sepolia test USDC only)' : havePool && !process.env.R0_CODE ? 'paying with the blind credits in the pool file' : tokens ? 'paying with the blind credits from your code' : 'using the public free tier (limited per day)');
      if (ep) {
        out(`local key: in ${path.join(r0dir, 'local-key')} (send it as the API key; only programs on this computer can use it)`);
        out(`receipts: ${path.join(r0dir, 'receipts.jsonl')}; a message is never sent when a check fails${strict ? ', nor when one warns (--strict)' : ' (add --strict to refuse on warnings too)'}`);
        out(`OpenCode: put this in opencode.json (docs.r0.computer/opencode):\n${JSON.stringify(openCodeConfig(a.port), null, 2)}`);
      }
      // NIGHT-51d: a stop (Ctrl+C, docker stop, systemctl restart) used to cut every answer in progress: the program on
      // the other end got a broken connection ('terminated', 'Connection error.') and no word. Now answers in progress
      // get DRAIN_MS to finish, and those still open end with a sentence and code server_stopping; a second stop ends at once.
      const sig = await new Promise<string>((done) => { process.once('SIGINT', () => done('SIGINT')); process.once('SIGTERM', () => done('SIGTERM')); });
      const n = s.inProgress();
      if (n) { out(`stopping (${sig}): ${n === 1 ? '1 answer in progress gets' : `${n} answers in progress get`} up to ${DRAIN_MS / 1000} s to finish; stop again to end now`); process.once('SIGINT', () => process.exit(130)); process.once('SIGTERM', () => process.exit(143)); }
      const cut = await s.drain(DRAIN_MS);
      if (cut) out(`ended ${cut} answer${cut === 1 ? '' : 's'} still in progress, with a message saying r0 serve was stopped`);
      return 0;
    }
    if (cmd === 'mcp') {
      // W6b. Standard output carries the protocol only: every message for the user goes to standard error.
      const say = (l: string) => process.stderr.write(l + '\n');
      const { x402Credits, codeCredits, TokenPool, creditsDir } = await import('./agent.ts');
      const { runMcp } = await import('./mcp.ts');
      const keyFile = typeof flags['key-file'] === 'string' ? flags['key-file'] : undefined;
      if (!keyFile && !process.env.R0_CODE && flags.free !== true) { say('Give --key-file FILE (a Base Sepolia test wallet key that holds test USDC, to buy credits with x402), a credit code in the R0_CODE environment variable, or --free (the public free tier, for trying it out).'); return 2; }
      let tokens;
      if (keyFile) {
        if (fs.statSync(keyFile).mode & 0o077) say(`warning: ${keyFile} can be read by other users of this machine; chmod 600 it`);
        const kt = fs.readFileSync(keyFile, 'utf8'), k = pastedKey(kt); // NIGHT-53d: quotes around it (a .env habit) are dropped
        if (!HEX_KEY.test(k)) { say(`${keyFile} must hold only a hex private key (64 hex characters, with or without 0x; test network only): ${keyProblem(kt)}`); return 2; }
        const poolFile = typeof flags.pool === 'string' ? flags.pool : path.join(os.homedir(), '.r0', 'agent-credits.json');
        creditsDir(fs, poolFile, path.dirname(poolFile));
        const pool = new TokenPool(poolFile, fs);
        tokens = x402Credits({ ...net, privateKey: (k.startsWith('0x') ? k : '0x' + k) as `0x${string}`, pool, onBuy: (n, tx) => say(`r0: bought ${n} credits with x402 on Base Sepolia${tx ? ` (tx ${tx})` : ''}`) });
      }
      else if (process.env.R0_CODE) tokens = codeCredits({ ...net, code: process.env.R0_CODE, pool: poolOf(TokenPool, creditsDir)(flags) });
      say(`r0 MCP server ready (${keyFile ? 'paying with x402 blind credits, Base Sepolia test USDC only' : tokens ? 'paying with the blind credits from your code' : 'public free tier, limited per day'})`);
      await runMcp({ ...net, tokens, strict: flags.strict === true, version: R0_VERSION, freeHint: 'mcp.html#without-npm', log: (l) => say(`r0 ${new Date().toISOString().slice(11, 19)} ${l}`) });
      return 0;
    }
    if (cmd === 'chat') {
      // `-` reads the question from standard input, so it stays out of shell history and the process list (item 80).
      const question = (pos.length === 1 && pos[0] === '-' ? await stdin() : pos.join(' ')).trim();
      if (!question) { out(pos[0] === '-' ? 'standard input was empty; nothing was sent.' : USAGE); return 2; }
      const state = typeof flags.state === 'string' ? flags.state : undefined;
      let seen;
      if (state && fs.existsSync(state)) {
        try { seen = JSON.parse(fs.readFileSync(state, 'utf8')); } catch { out(`${state} is not a saved key log head (bad JSON); nothing was sent. Remove it to start fresh.`); return 2; }
      }
      // AGENTS-PAGE: chat pays like serve does: --key-file (x402 packs, test USDC), R0_CODE or --pool; else the free tier.
      // Notes about credits go to standard error so the answer on standard output stays clean.
      let paid: Pick<Parameters<typeof chat>[0], 'tokens' | 'onUnanswered'> = {};
      if (typeof flags['key-file'] === 'string' || typeof flags.pool === 'string' || process.env.R0_CODE) {
        const src = await creditSource({ ...flags, free: true }, net, (l) => process.stderr.write(l + '\n'));
        if (typeof src === 'number') return src;
        const t = src.tokens;
        if (!t) { out(`${flags.pool} does not exist: no credits there. Nothing was sent.`); return 2; }
        paid = { tokens: (n) => t.take(n), onUnanswered: (k, e) => t.failed?.(k, e) };
      }
      const res = await chat({ ...net, ...paid, question, model: typeof flags.model === 'string' ? flags.model : undefined, receipt: typeof flags.receipt === 'string', keyLogSeen: seen, pace: flags['no-pace'] !== true, cacheSalt: flags['no-cache-salt'] !== true, strict: flags.strict === true });
      if (state && res.keyLog.ok && res.keyLog.accept) fs.writeFileSync(state, JSON.stringify(res.keyLog.accept) + '\n');
      if (res.sent && typeof flags.receipt === 'string' && res.receipt) { fs.writeFileSync(flags.receipt, JSON.stringify(res.receipt, null, 1) + '\n', { mode: 0o600 }); fs.chmodSync(flags.receipt, 0o600); } // mode applies only to new files (review 65b)
      const strictWhy = !res.sent && 'strict' in res ? res.strict : undefined;
      if (json) { out(JSON.stringify({ sent: res.sent, model: res.model, state: res.verification.state, ...(strictWhy ? { refused: `strict: ${strictWhy}` } : {}), checks: res.checks, answer: res.sent ? res.answer : undefined, reasoning: res.sent ? res.reasoning || undefined : undefined, receipt: res.sent && !!res.receipt, relay: res.sent ? res.relay : undefined }, null, 1)); return res.sent ? 0 : 1; }
      if (!res.sent && strictWhy) {
        out(`Strict mode: not every check passed (${strictWhy}), so nothing was sent. Run without --strict to accept warnings.`);
        printChecks(res.checks.filter((c) => c.status === 'fail' || c.status === 'warn'), out);
        return 1;
      }
      if (!res.sent) {
        out(`${res.model}: a check failed, so nothing was sent.`);
        printChecks(res.checks.filter((c) => c.status === 'fail'), out);
        return 1;
      }
      out(`${res.model} (${res.verification.provider}): ${res.verification.summary}; key log ${res.keyLog.check.status === 'pass' ? 'checked' : res.keyLog.check.detail}.`);
      const warns = res.checks.filter((c) => c.status === 'warn');
      if (warns.length) out(`warnings: ${warns.map((c) => c.label).join('; ')}`);
      out('');
      const r = res.reasoning.trim();
      if (r && flags.reasoning === true) { out('Reasoning:'); answerOut(r); out(''); out('Answer:'); }
      answerOut(res.answer.trim() || (r ? `(the model used its output on reasoning and gave no answer${flags.reasoning === true ? '' : '; add --reasoning to see it'})` : '(the model sent no answer text)'));
      if (r && flags.reasoning !== true && res.answer.trim()) out(`(the model also reasoned, ${r.split(/\s+/).length} words; add --reasoning to see it)`);
      out('');
      if (typeof flags.receipt === 'string') out(res.receipt ? `receipt saved to ${flags.receipt} (it contains the question and answer); check it with: r0 verify ${flags.receipt}` : 'no receipt: r0 could not sign one');
      return 0;
    }
    if (cmd === 'keys') {
      // Item 89: relay keys and lifetimes from the standard binary list, checked against /config and the key log.
      const res = await checkRelayKeys({ ...net });
      if (json) out(JSON.stringify(res, null, 1));
      else {
        const t = (s?: number) => (s === undefined ? 'not stated' : new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
        for (const k of res.keys) out(`relay key ${k.id} (${k.kem}): valid from ${t(k.notBefore)} until ${t(k.expires)}${k.hoursLeft !== undefined ? `, ${k.hoursLeft} h left` : ''}`);
        printChecks(res.checks, out);
        if ('retried' in res) out('(checked twice: the first key list did not match /config, as when a daily rotation falls between the two requests)');
      }
      return res.ok ? 0 : 1;
    }
    if (cmd === 'keylog' && typeof flags.compare === 'string') {
      const { log, compare } = await compareKeyLogHead({ ...net, code: flags.compare });
      if (json) out(JSON.stringify({ ok: log.ok, check: log.check, head: encodeHead(log.head), compare }, null, 1));
      else {
        printChecks([log.check], out);
        out(`your head code: ${encodeHead(log.head)}`);
        if (compare) out(`compare: ${compare.status}: ${compare.detail}`);
      }
      return log.ok && compare && ['same', 'older', 'newer'].includes(compare.status) ? 0 : 1;
    }
    if (cmd === 'relay-check') {
      // PHALA-relay2: the enclave relay's check, with what r0's delay contract shows (no message is sent)
      const r = await relayCheckNow({ ...net, enclaveRelay: true });
      if (flags.json === true) { out(JSON.stringify({ ok: r.ok, checks: r.check?.checks ?? [], delay: r.check?.delay, lines: r.lines, error: r.error })); return r.ok ? 0 : 1; }
      if (r.check) printChecks(r.check.checks, out);
      for (const l of r.lines) out(l);
      out(r.ok ? 'enclave relay checked' : (r.error ?? 'the enclave relay failed its check'));
      return r.ok ? 0 : 1;
    }
    if (cmd === 'save-config') {
      // Review 127: one direct request now; later runs with --relay --config FILE make none.
      if (!pos[0]) { out('usage: r0 save-config FILE'); return 2; }
      const c = await fetchConfig({ api, fetchImpl });
      fs.writeFileSync(pos[0], JSON.stringify(c) + '\n');
      out(`saved r0's configuration to ${pos[0]}; its relay keys are replaced daily, so save it again within a day`);
      return 0;
    }
    if (cmd === 'certs') {
      // Item 122: certificates in CT logs for r0's name, against the tls-cert entries of r0's key log.
      const state = typeof flags.state === 'string' ? flags.state : undefined;
      const seen = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : undefined;
      const list = typeof flags.from === 'string' ? JSON.parse(fs.readFileSync(flags.from, 'utf8')) : undefined;
      if (list !== undefined && !Array.isArray(list)) { out('--from: the file must hold a JSON list of issuances (the format of api.certspotter.com/v1/issuances)'); return 2; }
      const res = await ctCerts({ ...net, domain: typeof flags.domain === 'string' ? flags.domain : undefined, list, keyLogSeen: seen });
      if (state && res.keyLog.ok && res.keyLog.accept) fs.writeFileSync(state, JSON.stringify(res.keyLog.accept) + '\n');
      if (json) { out(JSON.stringify({ ok: res.ok, domain: res.domain, keyLog: res.keyLog.check, certificates: res.certificates, ...(res.cannotJudge ? { cannotJudge: res.cannotJudge } : {}) }, null, 1)); return res.ok ? 0 : 1; }
      if (!res.keyLog.ok) { printChecks([res.keyLog.check, ...(res.keyLog.witness ? [res.keyLog.witness] : [])].filter(Boolean) as any, out); out('The key log check failed, so certificates were not compared.'); return 1; }
      out(`${res.certificates.length} certificate${res.certificates.length === 1 ? '' : 's'} in CT logs for ${res.domain}${list ? ' (from file)' : ' (source: api.certspotter.com)'}:`);
      const mark = { logged: 'ok  ', 'own-key': 'ok  ', expired: 'old ', 'not-r0': 'FAIL' } as const;
      for (const c of res.certificates) out(`  ${mark[c.status]} ${c.notBefore?.slice(0, 10) ?? '?'} to ${c.notAfter?.slice(0, 10) ?? '?'}  ${c.cert.slice(0, 16)}…  ${c.detail}`);
      if (res.certificates.some((c) => c.status === 'not-r0')) out('A certificate for this name is not in r0\'s key log. Someone other than r0 may be able to pose as r0 to browsers. Report it to r0.');
      else if (res.cannotJudge) out(`Cannot judge: ${res.cannotJudge}.`);
      else out('Every unexpired certificate for this name is r0\'s own.');
      return res.ok ? 0 : 1;
    }
    if (cmd === 'keylog') {
      const state = typeof flags.state === 'string' ? flags.state : undefined;
      const seen = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : undefined;
      const witnesses = typeof flags.witness === 'string' ? parseWitnesses(flags.witness) : undefined;
      const res = await verifyKeyLog({ ...net, seen, root: typeof flags.root === 'string' ? flags.root : undefined, witnesses });
      if (state && res.ok && res.accept) fs.writeFileSync(state, JSON.stringify(res.accept) + '\n');
      if (json) out(JSON.stringify({ ok: res.ok, check: res.check, checkpoint: res.checkpoint, witness: res.witness, tls: res.tls, head: res.head, entries: res.entries }, null, 1));
      else {
        out(`key log: ${res.head.size} entries, root ${res.head.root}, signed ${res.head.at} by ${res.head.signer}`);
        out(`head code (to compare with others): ${encodeHead(res.head)}`);
        for (const e of res.entries) out(`  ${e.at}  ${e.kind.padEnd(17)} ${e.value.length > 48 ? e.value.slice(0, 48) + '…' : e.value}${e.note ? `  (${e.note})` : ''}`);
        printChecks([res.check, ...(res.checkpoint ? [res.checkpoint] : []), ...(res.witness ? [res.witness] : []), ...(res.tls && res.tls.status !== 'skip' ? [res.tls] : [])], out);
        if (state) out(res.ok ? `head saved to ${state}; next run checks the log only grew` : 'head not saved');
      }
      return res.ok ? 0 : 1;
    }
    if (cmd === 'verify-evidence') {
      const file = pos[0];
      if (!file) { out('usage: r0 verify-evidence <evidence.json> [--fresh]'); return 2; }
      const v = await verifyEvidenceFile(JSON.parse(fs.readFileSync(file, 'utf8')), { ...net, fresh: flags.fresh === true });
      if (json) out(JSON.stringify(v, null, 1));
      else {
        out(`${v.model} via ${v.provider}: ${v.state}${flags.fresh ? ' (judged today, fresh Intel and AMD collateral)' : ' (judged as at the time of the answer, offline)'}`);
        printChecks(v.checks, out);
      }
      return v.state === 'failed' ? 1 : 0;
    }
    if (cmd === 'buy') {
      // X402-live: one paid job from r0's x402 shelf (Base Sepolia test USDC), checked here before and after paying
      const [job, arg] = pos;
      const usage = 'usage: r0 buy check <model> | notary <0x hash | --file PATH> | report <0x address>  --key-file FILE [--out FILE] [--key HEX] [--network base --yes]   (Base Sepolia test USDC; --network base: real USDC on Base, sold since 2026-12-26)';
      if (!['check', 'notary', 'report'].includes(job ?? '')) { out(usage); return 2; }
      const keyFile = typeof flags['key-file'] === 'string' ? flags['key-file'] : undefined;
      if (!keyFile) { out('Give --key-file FILE: a Base Sepolia test wallet key that holds test USDC (it signs one payment for this job, nothing else).'); return 2; }
      if (fs.statSync(keyFile).mode & 0o077) out(`warning: ${keyFile} can be read by other users of this machine; chmod 600 it`);
      const kt = fs.readFileSync(keyFile, 'utf8'), k = pastedKey(kt); // NIGHT-53d: quotes around it (a .env habit) are dropped
      if (!HEX_KEY.test(k)) { out(`${keyFile} must hold only a hex private key (64 hex characters, with or without 0x; test network only): ${keyProblem(kt)}`); return 2; }
      const privateKey = (k.startsWith('0x') ? k : '0x' + k) as `0x${string}`;
      let input = arg;
      if (job === 'notary' && typeof flags.file === 'string') {
        const { createHash } = await import('node:crypto');
        input = '0x' + createHash('sha256').update(fs.readFileSync(flags.file)).digest('hex');
        out(`SHA-256 of ${flags.file} (made here; only this hash is sent): ${input}`);
      }
      if (!input) { out(usage); return 2; }
      const pin = typeof flags.key === 'string' ? flags.key : undefined;
      // X402-mainnet: real USDC on Base only when asked for by name, and only after the buyer saw what it pays and to whom
      const nw = flags.network === undefined || flags.network === 'base-sepolia' ? 'base-sepolia' : flags.network === 'base' ? 'base' : undefined;
      if (!nw) { out('--network must be base-sepolia (test USDC, the default) or base (real USDC on Base)'); return 2; }
      if (nw === 'base') {
        const { JOB_PRICES, R0_MAIN_PAY_TO, R0_HOSTS } = await import('../../attest/src/payCheck.ts');
        const r0Host = R0_HOSTS.has(new URL(String(net.api ?? 'https://app.r0.computer/api')).hostname.toLowerCase().replace(/\.+$/, ''));
        const { privateKeyToAccount } = await import('viem/accounts');
        const usd = (Number(JOB_PRICES[job as 'check']) / 1e6).toFixed(2);
        out(`This pays ${usd} real USDC on Base (mainnet, not a test network) from your wallet ${privateKeyToAccount(privateKey).address} to ${r0Host ? `r0's address ${R0_MAIN_PAY_TO}` : `the address that server names (${new URL(String(net.api)).host} is not r0: its address is not checked by this program)`}, once, for one ${job}.`);
        out("r0's spending limits apply: a purchase over them is refused before anything is paid. The payment is checked against these values before your key signs.");
        let yes = flags.yes === true;
        if (!yes && process.stdin.isTTY) {
          const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
          try { yes = (await rl.question('Type yes to pay: ')).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
        }
        if (!yes) { out(process.stdin.isTTY ? 'Not paid.' : 'Not paid: add --yes to pay real USDC without a question (no terminal to ask in).'); return 2; }
      }
      const { paidCheck, paidNotary, paidReport } = await import('./paidJobs.ts');
      const r: any = job === 'check' ? await paidCheck({ ...net, privateKey, model: input, key: pin, network: nw }) : job === 'notary' ? await paidNotary({ ...net, privateKey, hash: input, key: pin, network: nw }) : await paidReport({ ...net, privateKey, address: input, network: nw });
      const file = typeof flags.out === 'string' ? flags.out : `r0-${job}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
      fs.writeFileSync(file, JSON.stringify(r.result, null, 1) + '\n', { mode: 0o600 });
      const ok = job === 'check' ? r.verdict.ok : job === 'notary' ? r.status.noteValid !== false : r.verdict.ok;
      if (json) { out(JSON.stringify({ file, ok, payment: r.payment }, null, 1)); return ok ? 0 : 1; }
      out(`paid ${r.payment.testNetwork === false ? 'with real USDC on Base' : 'on Base Sepolia (test USDC)'}${r.payment.tx ? `: transaction ${r.payment.tx}` : ''}`);
      if (job === 'check') out(`${MARK[r.verdict.ok ? 'pass' : 'fail']} ${r.result.check.input.model}: ${r.result.check.result.state}; r0's signature and every check repeated here ${r.verdict.ok ? 'agree' : 'DO NOT agree'}`);
      if (job === 'notary') out(`${MARK[r.status.noteValid ? 'pass' : 'fail']} Note signed by ${r.status.key}; batch due about ${r.result.note.batchDue}. Later: r0 verify-notary ${file}`);
      if (job === 'report') out(`${MARK[r.verdict.ok ? 'pass' : 'fail']} Report on ${r.result.report.facts.address} at block ${r.result.report.facts.block}: receipt ${r.verdict.ok ? 'valid and covers exactly these facts and this text' : 'NOT OK'}\n\n${r.result.report.text}`);
      out(`saved to ${file}`);
      return ok ? 0 : 1;
    }
    if (cmd === 'verify-notary') {
      const a = pos[0];
      if (!a) { out('usage: r0 verify-notary <0x hash | note.json> [--key HEX]'); return 2; }
      // NIGHT-53d: a hash as pasted (spaces around it, 0X, capitals); otherwise a note file, said plainly when missing
      const h = pastedHash(a);
      if (!h && !fs.existsSync(a)) { out(/^\s*0x/i.test(a) ? `${JSON.stringify(a.trim().slice(0, 80))} is not a hash: 0x and 64 hex characters (${a.trim().replace(/^0x/i, '').length} after 0x here)` : `there is no file ${a} (looked from ${process.cwd()}); give the 0x hash or the note file that r0 buy notary saved`); return 2; }
      let arg: any = h;
      if (!h) try { arg = JSON.parse(fs.readFileSync(a, 'utf8')); } catch { out(`${a} is not a note file (not JSON): give the 0x hash or the note file that r0 buy notary saved`); return 2; }
      const v = await verifyNotary(arg, { ...net, key: typeof flags.key === 'string' ? flags.key : undefined });
      if (json) { out(JSON.stringify(v, null, 1)); return v.outcome.state === 'anchored' && v.noteValid !== false ? 0 : 1; }
      if (v.note) out(`${MARK[v.noteValid ? 'pass' : 'fail']} Note signed by the key ${v.key}: r0 received ${v.hash} at ${v.note.receivedAt} (r0's clock)`);
      const o2 = v.outcome;
      if (o2.state === 'anchored') out(`${MARK.pass} In a batch on ${chainText(o2.chainId)} since ${new Date(o2.time * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC (the chain's time)\n         root ${o2.root}, transaction ${o2.tx}`);
      else out(`${MARK[o2.state === 'pending' ? 'warn' : 'fail']} ${o2.state === 'pending' ? 'Not in a batch on the chain yet' : o2.state === 'unknown' ? 'Could not check' : 'Does not match'}: ${o2.why}`);
      out('It proves this hash existed by that time. It does not show who made the work, what it is, or that it is any good.');
      return o2.state === 'anchored' && v.noteValid !== false ? 0 : 1;
    }
    if (cmd === 'verify-report') {
      const file = pos[0];
      if (!file) { out('usage: r0 verify-report <report.json>'); return 2; }
      const x = JSON.parse(fs.readFileSync(file, 'utf8'));
      const v = await verifyReportFile(x, { ...net });
      if (json) { out(JSON.stringify(v, null, 1)); return v.ok ? 0 : 1; }
      const f = x.report.facts;
      out(`report on ${f.address} (${f.subject}) on Base, facts read at block ${f.block}; text by ${x.report.model} via ${x.report.provider}`);
      out(`${MARK[v.match.ok ? 'pass' : 'fail']} The facts, the rules and the text are exactly what the receipt covers${v.match.why.map((w) => `\n         ${w}`).join('')}`);
      printChecks(v.receipt.checks, out);
      out('The receipt proves model, hardware and unchanged text. It does not prove the report is right: read the facts again at that block to check them.');
      out(v.ok ? 'OK: report and receipt match, and the receipt is valid.' : 'NOT OK: do not rely on this report.');
      return v.ok ? 0 : 1;
    }
    if (cmd === 'verify-check') {
      const file = pos[0];
      if (!file) { out('usage: r0 verify-check <check.json> [--key HEX]'); return 2; }
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      const v = await verifyCheckFile(s, { key: typeof flags.key === 'string' ? flags.key : undefined });
      if (json) { out(JSON.stringify({ ...v, replayed: v.replayed ? { state: v.replayed.state, checks: v.replayed.checks } : undefined }, null, 1)); return v.ok ? 0 : 1; }
      const c = s.check;
      out(`${c.input.model} via ${c.input.provider}, checked by r0's server at ${c.checkedAt}: ${c.result.state} (${c.result.passed} passed, ${c.result.warnings} warnings, ${c.result.notChecked} not checked, ${c.result.failed} failed)`);
      out(`${MARK[v.signature ? 'pass' : 'fail']} Signed by the key ${v.key} (Ed25519)`);
      if (v.keyPinned === undefined) out("         To be sure this key is r0's, find it in r0's key log (kind check-key): r0 keylog, or pass it with --key");
      else out(`${MARK[v.keyPinned ? 'pass' : 'fail']} That is the key you gave with --key`);
      out(`${MARK[v.consistent ? 'pass' : 'fail']} The evidence carries the nonce (${c.input.nonceFrom === 'caller' ? 'yours' : "chosen by r0's server"}), model and provider the check names, and the counts add up`);
      if (v.replayError) out(`${MARK.fail} Repeating the checks here failed: ${v.replayError}`);
      else if (v.replayed) out(`${MARK[v.mismatches.length ? 'fail' : 'pass']} Every check repeated here, offline, as at ${c.checkedAt}: ${v.mismatches.length ? 'different outcomes' : 'same outcomes'}${v.mismatches.map((m) => `\n         ${m}`).join('')}`);
      if (v.replayed) { out('checks repeated here:'); printChecks(v.replayed.checks, out); }
      out(v.ok ? 'OK: the signed result matches what this computer found in the evidence.' : 'NOT OK: do not rely on this check.');
      return v.ok ? 0 : 1;
    }
    if (cmd === 'ear') {
      const res = await statusEar({ ...net });
      if (json) { out(JSON.stringify(res, null, 1)); return res.results.every((r) => r.ok) ? 0 : 1; }
      out(`signed by r0's result key ${res.publicKey} (EdDSA); run r0 keylog to check this key is in r0's public log`);
      for (const r of res.results) {
        if (!r.ok) { out(`[FAIL] ${r.target}: ${r.error}`); continue; }
        const [label, sm] = Object.entries(r.claims!.submods)[0];
        out(`${MARK[sm.ear_status === 'affirming' ? 'pass' : sm.ear_status === 'contraindicated' ? 'fail' : 'warn']} ${label}: ${sm.ear_status}, issued ${new Date(r.claims!.iat * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
        out(`         ${Object.entries(sm.ear_trustworthiness_vector).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      }
      return res.results.every((r) => r.ok) ? 0 : 1;
    }
    if (cmd === 'witness') {
      const keyFile = flags.key, state = flags.state, name = flags.name;
      if (typeof keyFile !== 'string' || typeof state !== 'string' || typeof name !== 'string') { out('usage: r0 witness --key FILE --state FILE --name NAME'); return 2; }
      if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, bytesToHex(randomBytes(32)) + '\n', { mode: 0o600, flag: 'wx' });
      const secretKey = fs.readFileSync(keyFile, 'utf8').trim();
      if (!/^[0-9a-f]{64}$/.test(secretKey)) { out('error: key file must hold 64 hex characters'); return 1; }
      const seen = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : undefined;
      // Written (and flushed to disk) before the cosignature is sent, whatever r0 answers (review 96a).
      const persist = (accept: unknown) => { const tmp = state + '.tmp'; const fd = fs.openSync(tmp, 'w', 0o600); fs.writeSync(fd, JSON.stringify(accept) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fs.renameSync(tmp, state); };
      const res = await witnessRound({ ...net, secretKey, name, seen, persist });
      if (json) out(JSON.stringify(res, null, 1));
      else {
        printChecks([res.check], out);
        out(res.ok ? `cosigned size ${res.head.size}, root ${res.head.root}${res.ok && res.cosignature.v === 2 ? ' (standard checkpoint cosignature)' : ''}` : 'NOT cosigned: the log failed a check (keep this output as evidence)');
        out(res.ok && res.cosignature.v === 2 ? `witness key (pin this): ${res.cosignature.vkey}` : `witness ${name}:${witnessPublicKey(secretKey)}`);
      }
      return res.ok ? 0 : 1;
    }
    if (cmd === 'status') {
      const s = await status({ ...net });
      if (json) { out(JSON.stringify(s, null, 1)); return 0; }
      for (const line of statusLines(s)) out(line);
      return 0;
    }
    if (cmd === 'verify-download') {
      if (!pos[0]) { out('usage: r0 verify-download <file>'); return 2; }
      // Review 105a: with --state, the log must only have grown since this computer last looked (as r0 keylog --state).
      const state = typeof flags.state === 'string' ? flags.state : undefined;
      const seen = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : undefined;
      const res = await verifyDownload({ ...net, bytes: fs.readFileSync(pos[0]), keyLogSeen: seen });
      if (state && res.keyLog.ok && res.keyLog.accept) fs.writeFileSync(state, JSON.stringify(res.keyLog.accept) + '\n');
      if (json) out(JSON.stringify({ ok: res.ok, sha256: res.sha256, check: res.check, keyLog: res.keyLog.check }, null, 1));
      else {
        printChecks([res.keyLog.check, ...(res.keyLog.witness ? [res.keyLog.witness] : []), res.check], out);
        if (res.ok) out('Note: this shows the file is in the log r0 showed you. Until independent witnesses cosign the log, compare your head code (r0 keylog) with someone else to be sure everyone sees the same log.');
      }
      return res.ok ? 0 : 1;
    }
    if (cmd === 'sync-delete') {
      // The code is never taken from the command line: it would stay in shell history and in the process list.
      const file = typeof flags['code-file'] === 'string' ? flags['code-file'] : undefined;
      if (!file && pos[0] !== '-') { out('usage: r0 sync-delete - (reads the sync code from standard input) | r0 sync-delete --code-file FILE'); return 2; }
      const code = file ? fs.readFileSync(file, 'utf8') : await stdin();
      let res;
      const state = typeof flags.state === 'string' ? flags.state : undefined;
      const seen = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : undefined;
      try { res = await syncDelete({ ...net, code, keyLogSeen: seen }); } catch (e: any) { if (String(e?.message).startsWith('That is not a sync code')) { out(e.message); return 2; } throw e; }
      // Review 106: save the head as keylog and verify-download do, so the next run proves the log only grew.
      if (state && res.keyLog.ok && res.keyLog.accept) fs.writeFileSync(state, JSON.stringify(res.keyLog.accept) + '\n');
      if (json) out(JSON.stringify({ deleted: res.deleted, sent: res.sent, gone: 'gone' in res ? res.gone : undefined, error: 'error' in res ? res.error : undefined, keyLog: res.keyLog.check }, null, 1));
      else out(res.deleted ? "Deleted: r0's server no longer has the encrypted synced copy for this code. Devices that still have sync on will upload their chats again; turn sync off on them too."
        : 'gone' in res ? "Nothing to delete: r0's server has no synced copy for this code."
        : `Not deleted: ${res.error}`);
      return res.deleted || 'gone' in res ? 0 : 1;
    }
    if (cmd === 'advisories') {
      // Built into this CLI, the same table the app uses: no network request.
      if (json) { out(JSON.stringify([...advisoryTable(), ...ENGINE_ADVISORIES.map((a) => ({ vendor: a.kind, ...a, url: advisoryUrl(a), reviewed: ENGINE_REVIEWED, how: 'engine-version' }))], null, 1)); return 0; }
      for (const l of advisoryLines()) out(l);
      for (const l of engineAdvisoryLines()) out(l);
      return 0;
    }
    if (cmd === 'models') {
      const c = await (await (fetchImpl ?? fetch)(api + '/config')).json() as any;
      if (json) { out(JSON.stringify(c.models, null, 1)); return 0; }
      out(`mode ${c.mode}`);
      for (const m of c.models) out(`${m.id}  ${m.name} via ${m.provider}, ${m.credits} credit(s) per message`);
      return 0;
    }
    out(USAGE);
    return cmd && cmd !== 'help' && !flags.help ? 2 : 0;
  } catch (e: any) {
    // NIGHT-53d: a file named on the command line that is not there (a typo, another folder) said plainly
    if (e?.syscall === 'open' && typeof e?.path === 'string' && (e.code === 'ENOENT' || e.code === 'EISDIR' || e.code === 'EACCES')) out(`error: ${e.code === 'ENOENT' ? `there is no file ${e.path} (looked from ${process.cwd()})` : e.code === 'EISDIR' ? `${e.path} is a folder; give a file` : `${e.path} cannot be read by this user (permissions)`}`);
    else out(`error: ${(await import('./agent.ts')).plainError(e)}`);
    const doc = errorDoc(String(e?.message ?? e)); // item 78
    if (doc) out(`what this means: ${doc}`);
    return 1;
  }
}

if (process.argv[1] && /(^|[\\/])r0(\.m?js|\.ts)?$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
