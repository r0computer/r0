/** Where the docs explain each check. Values are `<page>#<section anchor>` on docs.r0.computer. */
import EXPLAIN from './checkExplain.json' with { type: 'json' };
export const DOCS_BASE = 'https://docs.r0.computer/';

/** U-explain: one docs section per check (verify.html#check-...), and one or two plain sentences on why each check
 *  matters, shown in the app under the check's Details. Same file feeds the docs page. Only #fragments are used, so
 *  the docs server never learns which check someone opened. */
type Explained = { id: string; title: string; why: string; anchor: string };
const EXPLAINED: Record<string, Explained> = Object.fromEntries(EXPLAIN.groups.flatMap((g) => g.checks).map((c) => [c.id, c as Explained]));
export const checkWhy = (id: string): string | undefined => (Object.hasOwn(EXPLAINED, id) ? EXPLAINED[id].why : undefined);

const V = 'verify.html#what-the-device-checks';
const R = 'receipts.html#receipts';
const APP = 'verify-app.html#';

/** Checks as listed by the verification sheet, the status page, the receipt check page and Verify this app. */
export const CHECK_DOC: Record<string, string> = {
  // enclave (both providers, own enclave, simulated)
  report: V, quote: V, intel: V, amd: V, debug: V, fresh: V, binding: V, mrtd: V, eventlog: V, compose: V, code: V,
  measurement: V, gpu: V, 'gpu-nonce': V, workload: V, nvswitch: V, tls: V, engine: V, 'engine-advisory': V, containers: V, operator: V, registry: V, reach: V, download: APP + 'public-key-log', 'tls-cert': 'cli.html#check-r0-s-tls-certificates',
  host: 'how-it-works.html#1-verify', envelope: 'how-it-works.html#1-verify',
  e2ee: 'how-it-works.html#models', pq: 'security.html#post-quantum-protection', 'ohttp-key': 'how-it-works.html#2-encrypt',
  demo: 'how-it-works.html#demo-mode', simulated: 'how-it-works.html#demo-mode',
  // receipts and proofs
  hash: R, read: R, enclave: R, content: R, reasoning: 'receipts.html#reasoning', checked: R, checkedlog: R, r0sig: R,
  r0pq: 'receipts.html#post-quantum-signature', anchor: 'receipts.html#onchain-records',
  evidence: 'receipts.html#full-proof', bundle: 'receipts.html#full-proof', shown: 'receipts.html#shared-answers', 'lcard-bind': 'receipts.html#shared-answers', 'lcard-system': 'receipts.html#shared-answers', 'lcard-readback': 'receipts.html#shared-answers', 'lcard-cite': 'receipts.html#shared-answers', 'lcard-turns': 'receipts.html#shared-answers', reply: 'receipts.html#proof-that-the-enclave-wrote-the-words',
  // the app itself and the key log
  manifest: APP + 'build-manifest-and-root-hash', root: APP + 'build-manifest-and-root-hash', pinned: APP + 'build-manifest-and-root-hash',
  files: APP + 'build-manifest-and-root-hash', commit: APP + 'reproducible', sri: APP + 'while-the-app-runs',
  // r0 keys (item 89)
  'keys-ext-format': 'cli.html#check-the-relay-keys', 'keys-ext-config': 'cli.html#check-the-relay-keys', 'keys-ext-json': 'cli.html#check-the-relay-keys', 'keys-ext-now': 'cli.html#check-the-relay-keys', 'keys-ext-max': 'cli.html#check-the-relay-keys', 'keys-ext-log': 'cli.html#check-the-relay-keys',
  keylog: APP + 'public-key-log', checkpoint: APP + 'public-key-log', witness: APP + 'witnesses', devices: APP + 'compare-with-someone-else',
  // PHALA-relay: the enclave relay's own checks
  owner: 'relay-kit.html#updates-no-quiet-code-change', announced: 'relay-kit.html#updates-no-quiet-code-change', 'relay-tls': 'relay-kit.html#who-opens-the-connection',
  // PHALA-shield: the Shielded record's own checks (signature, key, code and model share ids with the checks above)
  shape: 'shielded.html#shielded-record', model: 'shielded.html#shielded-record', request: 'shielded.html#shielded-record', question: 'shielded.html#shielded-record', answer: 'shielded.html#shielded-record',
};

/** Rows of the per-answer checks panel. */
export const ANSWER_DOC: Record<string, string> = {
  model: 'verify.html#checks-on-each-answer', intel: 'verify.html#checks-on-each-answer', measurement: 'verify.html#checks-on-each-answer', hardware: 'verify.html#checks-on-each-answer',
  code: 'verify.html#checks-on-each-answer', nvidia: 'verify.html#checks-on-each-answer', engine: 'verify.html#checks-on-each-answer',
  encryption: 'verify.html#checks-on-each-answer', signature: 'verify.html#checks-on-each-answer', receipt: 'verify.html#checks-on-each-answer',
  anchor: 'receipts.html#onchain-records', later: 'verify.html#checked-again-later', restored: 'how-it-works.html#6-keep-nothing-on-the-server',
  page: 'security.html#browser-extensions', memory: 'how-it-works.html#memory', order: 'how-it-works.html#5-answer',
};

const own = (m: Record<string, string>, id: string) => (Object.hasOwn(m, id) ? DOCS_BASE + m[id] : undefined);
export const checkDoc = (id: string) => (Object.hasOwn(EXPLAINED, id) ? `${DOCS_BASE}verify.html#${EXPLAINED[id].anchor}` : own(CHECK_DOC, id));
export const answerDoc = (id: string) => own(ANSWER_DOC, id);

/** Item 78: errors that stop a send, matched by their fixed wording (errors are r0's own sentences; anything else,
 *  such as a provider's message, gets no link). First match wins. */
const ERROR_DOC: [RegExp, string][] = [
  [/new relay key|public key log|key log was contradicted/i, 'security.html#key-consistency'],
  [/NVIDIA's (attestation|check) service/, 'security.html#what-you-still-trust'],
  [/^Strict mode: something outside r0 changed this page/, 'security.html#browser-extensions'],
  [/^Strict mode:/, 'verify.html#the-badge'],
  [/^Enclave verification failed/, 'verify.html#what-the-device-checks'],
  [/out of credits/i, 'credits.html#limits'],
  [/^This model is not offered/, 'how-it-works.html#models'],
  [/cut off|ended without|incomplete/i, 'how-it-works.html#5-answer'],
];
export function errorDoc(message: string | undefined): string | undefined {
  if (!message) return undefined;
  const hit = ERROR_DOC.find(([re]) => re.test(message));
  return hit ? DOCS_BASE + hit[1] : undefined;
}
