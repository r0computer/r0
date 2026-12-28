// U-panel: the verification sheet in plain words. One sentence on top, then one short title per check with a
// green/amber/red/grey status; the technical text stays available under "Details" (nothing is dropped).
// Pure functions of the check list, so they are testable without a browser. Presentation only: the verify state
// (and so whether the app sends) is never changed here.
import type { Check } from '../../../attest/src/types.ts';

type C = Pick<Check, 'id' | 'status' | 'detail'> & { label?: string };
type V = { state: string; checks?: C[] };

const TITLE: Record<string, string> = {
  report: 'Model report received',
  quote: 'Hardware report is readable',
  intel: 'Signed by the Intel chip',
  amd: 'Signed by the AMD chip',
  debug: 'Enclave runs without debug mode',
  fresh: 'Made just now, for you',
  binding: 'Only this enclave can read your messages',
  e2ee: 'Only this enclave can read your messages',
  pq: 'Post-quantum encryption',
  'ohttp-key': "The enclave's relay key is genuine",
  eventlog: 'Boot steps match the measurement',
  mrtd: 'Boot image matches',
  compose: 'Enclave configuration matches',
  code: 'Model software is logged',
  measurement: 'Enclave software is a published version',
  containers: 'Helper software next to the model',
  workload: 'The report names the model that runs',
  weights: 'Which weights answer',
  tls: "The enclave's certificate key is genuine",
  nvswitch: 'NVSwitch evidence',
  engine: 'Inference software',
  'engine-advisory': 'Known flaws in the inference software',
  operator: 'Who runs the server',
  'gpu-nonce': 'GPU report made for you',
  gpu: 'NVIDIA GPUs are genuine and in confidential mode',
  keylog: "r0's keys match its public log",
  witness: 'An independent witness agrees',
  devices: 'Your other devices agree',
  registry: 'Recorded onchain',
  envelope: 'Attestation document',
  provenance: 'Signed code release',
  policy: 'Enclave policy',
  demo: 'Simulated enclave (not private)',
  simulated: 'Simulated enclave (not private)',
};

/** Short plain title for a check; the full label stays under Details. */
export function plainTitle(c: C): string {
  if (c.id === 'intel' && /simulated/i.test(c.label ?? '')) return 'Simulated chip signature (not real hardware)';
  if (c.id === 'quote' && /simulated/i.test(c.label ?? '')) return 'Simulated hardware report (not real hardware)';
  return TITLE[c.id] ?? c.label ?? c.id;
}

const TCB = /\bTCB\b|out ?of ?date|security update|advisor/i;

/** Warnings that are about the provider's own setup (r0 checked, and is telling you something), as opposed to a check
 *  r0 could not complete. Only these may show as "Verified, N notes". */
function providerSide(c: C): boolean {
  if (c.status !== 'warn') return false;
  if (c.id === 'intel' || c.id === 'amd') return TCB.test(c.detail ?? '');
  return c.id === 'compose' || c.id === 'code' || c.id === 'containers' || c.id === 'workload' || c.id === 'weights';
}

/** One plain clause for a check that is not a clean pass (lower case, no full stop), or undefined for a pass. */
export function plainNote(c: C): string | undefined {
  if (c.status === 'pass') return undefined;
  if (c.status === 'fail') return `${plainTitle(c).replace(/^./, (x) => x.toLowerCase())}: failed`;
  switch (c.id) {
    case 'containers': return c.status === 'skip' ? 'the provider can update helper software after boot' : 'some helper software next to the model is not pinned at boot';
    case 'engine': case 'engine-advisory': return 'the inference software does not name its version, so it cannot be checked against known flaws';
    case 'operator': return 'the data centre itself is not checked, and physical attacks on the server are not covered';
    case 'intel': return TCB.test(c.detail ?? '') ? "the provider's Intel platform is missing security updates" : 'the Intel signature came with a warning';
    case 'amd': return TCB.test(c.detail ?? '') ? "the provider's AMD platform is missing security updates" : 'the AMD signature came with a warning';
    case 'compose': return 'the configuration was reported but not measured at boot';
    case 'workload': return 'which model runs is stated by the provider, not measured';
    case 'weights': return c.status === 'warn' ? 'the model answers through an add-on (LoRA) on top of other weights' : 'which weights answer is named by the provider, not proven';
    case 'nvswitch': return 'the GPU interconnect evidence is not checked with NVIDIA yet';
    case 'binding': return c.status === 'skip' ? 'the encryption key is checked once r0 can reach this provider' : undefined;
    case 'code': return 'the model code and weights are not measured';
    case 'gpu': return 'the GPUs could not be checked';
    case 'witness': return c.status === 'skip' ? "no independent witness checks r0's key log yet (soon)" : "r0's key log could not be fully compared";
    case 'devices': return c.status === 'skip' ? 'no other device of yours to compare with' : "r0's key log could not be fully compared";
    case 'keylog': return "r0's key log could not be fully compared";
    case 'ohttp-key': return "the enclave's relay key could not be checked";
    case 'registry': return 'not recorded onchain yet';
    case 'demo': case 'simulated': return 'a simulated enclave on r0 answers, so this is not private';
  }
  const t = plainTitle(c).replace(/^./, (x) => x.toLowerCase());
  return c.status === 'warn' ? `${t}: could not be fully checked` : `${t}: not checked`;
}

const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];

/** Standing notes that are the same for every model (who runs the server, r0's key log witness, your other devices,
 *  the onchain registry, which waits for testnet funding):
 *  shown on their own rows and in the footer, not counted in the top sentence. */
const STANDING = new Set(['operator', 'witness', 'devices', 'registry']);

/** Notes for the top sentence: provider-side warnings and per-model checks that could not be done (skip). */
export function notes(v: V): string[] {
  const cs = v.checks ?? [];
  return uniq(cs.filter((c) => (c.status === 'skip' && !STANDING.has(c.id)) || providerSide(c)).map(plainNote));
}

/** Warnings that mean r0 could not complete a check (these keep "Partly verified"). */
function gaps(v: V): string[] {
  return uniq((v.checks ?? []).filter((c) => c.status === 'warn' && !providerSide(c)).map(plainNote));
}

/** True when a "degraded" result has only provider-side notes, so the label can say "Verified, N notes". */
export function onlyNotes(v: V): boolean {
  const cs = v.checks ?? [];
  // The core of the promise (fresh report, your messages encrypted to the enclave's key) must have passed, not been
  // skipped: a provider r0 cannot send to yet is never "Verified, N notes".
  const core = cs.filter((c) => c.id === 'fresh' || c.id === 'binding');
  return v.state === 'degraded' && !!cs.length && !cs.some((c) => c.status === 'fail') && gaps(v).length === 0 && core.length > 0 && core.every((c) => c.status === 'pass');
}

const count = (n: number) => `${n} note${n === 1 ? '' : 's'}`;
/** Sentence case, but never "R0": r0 is always written lower case. */
export const cap = (s: string) => (/^r0\b/.test(s) ? s : s.replace(/^./, (x) => x.toUpperCase()));

/** Label for "degraded": "Verified" when only provider-side notes remain, else "Partly verified". REVIEW-B: the
 *  chip no longer carries a count (it left the not-done rows out); the sheet's heading gives every number. */
export function degradedLabel(v: V): string {
  return onlyNotes(v) ? 'Verified' : 'Partly verified';
}

/** REVIEW-B: every row of the sheet counted once: passed, passed with a note (warn), not done (skip), failed. */
export function tally(v: V): { passed: number; noted: number; notDone: number; failed: number } {
  const cs = v.checks ?? [];
  const n = (st: string) => cs.filter((c) => c.status === st).length;
  return { passed: n('pass'), noted: n('warn'), notDone: n('skip'), failed: n('fail') };
}

/** "11 checks passed, 1 with a note, 4 not done": the numbers for the sheet's heading (none left out). */
export function countLine(v: V): string {
  const t = tally(v);
  const parts = [`${t.passed} check${t.passed === 1 ? '' : 's'} passed`];
  if (t.noted) parts.push(`${t.noted} with a note`);
  if (t.notDone) parts.push(`${t.notDone} not done`);
  if (t.failed) parts.push(`${t.failed} failed`);
  return parts.join(', ');
}

/** REVIEW-B: shown right under the heading of every check result, never folded away. No provider name in it. */
export const BUG_LIMIT = 'This checks the machine and the software it started. It cannot see a bug in that software. In November 2026 an attacker used such a bug in a checked enclave, and this badge would have stayed green.';
export const BUG_LIMIT_DOC = 'https://docs.r0.computer/security.html#what-tees-do-not-guarantee';

/** The one plain sentence at the top of the sheet. Never hides a failure. */
export function plainSummary(v?: V): string {
  if (!v) return 'Not checked yet.';
  if (v.state === 'demo') return "Demo mode: a simulated enclave on r0's server answers. This is not private; do not send anything sensitive.";
  const cs = v.checks ?? [];
  if (v.state === 'failed') {
    const f = cs.filter((c) => c.status === 'fail');
    const first = f[0] ? plainTitle(f[0]) : 'a check';
    return `Not verified: ${first.replace(/^./, (x) => x.toLowerCase())} failed${f.length > 1 ? ` (and ${f.length - 1} more)` : ''}. Nothing was sent.`;
  }
  const ns = notes(v), gs = v.state === 'degraded' ? gaps(v) : [];
  const head = gs.length ? `Hardware verified, but not everything could be checked: ${gs.join('; ')}.` : 'Hardware verified.';
  if (!ns.length) return head;
  return `${head} ${cap(count(ns.length))}: ${ns.join('; ')}.`;
}
