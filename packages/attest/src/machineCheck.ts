// X402-check: the result of a machine check that r0's server ran for a paying caller (one x402 call, no account).
// The signed body holds every check as passed / warning / not checked / failed, the time, the raw evidence (the
// provider's report plus the Intel, AMD and NVIDIA answers the check used) and the emergency block list it applied,
// so the caller can repeat the check offline (verifyMachineCheck) instead of trusting r0's word.
// "not checked" is never folded into "passed": the counts and the list keep it apart.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';
import type { CheckStatus, EnclaveIdentity, VerificationResult, VerifyState } from './types.ts';
import type { EngineBlock } from './enginePolicy.ts';
import { replayEvidence, validEvidence, type Evidence } from './evidence.ts';

export const MACHINE_CHECK_KIND = 'r0-machine-check';
/** Signed message prefix: a check signature can never pass for a JWT (EAR), a receipt or a key log entry. */
export const MACHINE_CHECK_DOMAIN = 'r0 machine check v1\n';
export const MACHINE_CHECK_NOTE = 'r0 ran this check on its server. To avoid trusting r0, verify the evidence yourself: r0 verify-check <this file> repeats every check offline.';

export type Outcome = 'passed' | 'warning' | 'not checked' | 'failed';
export const OUTCOME: Record<CheckStatus, Outcome> = { pass: 'passed', warn: 'warning', skip: 'not checked', fail: 'failed' };

export interface MachineCheckItem { id: string; outcome: Outcome; label: string; detail?: string; by: string }
export interface MachineCheck {
  v: 1;
  kind: typeof MACHINE_CHECK_KIND;
  checkedAt: string;
  input: { mode: 'model' | 'evidence'; model: string; provider: string; nonce: string; nonceFrom: 'caller' | 'r0' };
  result: { state: VerifyState; summary: string; passed: number; warnings: number; notChecked: number; failed: number };
  checks: MachineCheckItem[];
  identity?: EnclaveIdentity;
  /** r0's emergency list of blocked inference builds as applied in this check (the replay applies the same list) */
  engineBlocks: EngineBlock[];
  evidence: Evidence;
  checker: { by: string; build: string };
  note: string;
}
export interface SignedMachineCheck {
  check: MachineCheck;
  signature: { alg: 'Ed25519'; key: string; digest: string; sig: string; keyLog: string };
}

/** JSON with object keys sorted at every depth (arrays keep their order); undefined fields are left out. */
export function canonicalJson(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null';
  if (Array.isArray(x)) return '[' + x.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  const o = x as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
}

export function machineCheckDigest(c: MachineCheck): Uint8Array {
  return sha256(enc.encode(MACHINE_CHECK_DOMAIN + canonicalJson(c)));
}

export function countOutcomes(items: { outcome: Outcome }[]) {
  const n = (o: Outcome) => items.filter((i) => i.outcome === o).length;
  return { passed: n('passed'), warnings: n('warning'), notChecked: n('not checked'), failed: n('failed') };
}

export function buildMachineCheck(v: VerificationResult, o: { mode: 'model' | 'evidence'; nonceFrom: 'caller' | 'r0'; evidence: Evidence; engineBlocks: EngineBlock[]; build: string; checkedAt?: string }): MachineCheck {
  const checks = v.checks.map((c) => ({ id: c.id, outcome: OUTCOME[c.status] ?? 'not checked', label: c.label, ...(c.detail ? { detail: c.detail } : {}), by: c.by }));
  return {
    v: 1, kind: MACHINE_CHECK_KIND, checkedAt: o.checkedAt ?? o.evidence.capturedAt,
    input: { mode: o.mode, model: o.evidence.model, provider: o.evidence.provider, nonce: o.evidence.nonce, nonceFrom: o.nonceFrom },
    result: { state: v.state, summary: v.summary, ...countOutcomes(checks) },
    checks, ...(v.identity ? { identity: v.identity } : {}), engineBlocks: o.engineBlocks, evidence: o.evidence,
    checker: { by: "r0's server (app.r0.computer)", build: o.build }, note: MACHINE_CHECK_NOTE,
  };
}

export function signMachineCheck(c: MachineCheck, secretHex: string, keyLog = 'https://app.r0.computer/api/keylog/entries'): SignedMachineCheck {
  const sk = hexToBytes(secretHex);
  const d = machineCheckDigest(c);
  return { check: c, signature: { alg: 'Ed25519', key: bytesToHex(ed25519.getPublicKey(sk)), digest: bytesToHex(d), sig: bytesToHex(ed25519.sign(d, sk)), keyLog } };
}

export function isMachineCheck(x: any): x is SignedMachineCheck {
  return !!x && typeof x === 'object' && x.check?.kind === MACHINE_CHECK_KIND && x.check?.v === 1 && typeof x.signature?.sig === 'string' && typeof x.signature?.key === 'string';
}

export interface MachineCheckVerdict {
  /** r0's signature over the whole check is valid for the key it names */
  signature: boolean;
  /** that key is the one the caller pinned (undefined: nothing pinned; compare it with r0's key log) */
  keyPinned?: boolean;
  key: string;
  /** the evidence carries the nonce, model and provider the check names, and the counts add up */
  consistent: boolean;
  /** the same checks run again here, offline, on the recorded evidence as at the time of the check */
  replayed?: VerificationResult;
  replayError?: string;
  /** checks whose outcome here differs from the signed one ("id: signed -> here") */
  mismatches: string[];
  ok: boolean;
}

/** Verifies a machine check: r0's signature, that its parts agree, and repeats every check on its evidence offline. */
export async function verifyMachineCheck(s: SignedMachineCheck, o: { key?: string; replay?: (e: Evidence, blocks: EngineBlock[]) => Promise<VerificationResult> } = {}): Promise<MachineCheckVerdict> {
  if (!isMachineCheck(s)) throw new Error('not an r0 machine check');
  const c = s.check;
  let signature = false;
  try {
    const d = machineCheckDigest(c);
    signature = bytesToHex(d) === String(s.signature.digest).toLowerCase() && ed25519.verify(hexToBytes(s.signature.sig), d, hexToBytes(s.signature.key));
  } catch { signature = false; }
  const keyPinned = o.key ? o.key.toLowerCase() === String(s.signature.key).toLowerCase() : undefined;
  const e = c.evidence;
  const counts = countOutcomes(c.checks ?? []);
  const consistent = validEvidence(e) && e.nonce === c.input?.nonce && e.model === c.input?.model && e.provider === c.input?.provider
    && Array.isArray(c.checks) && c.checks.every((i) => Object.values(OUTCOME).includes(i.outcome))
    && counts.passed === c.result?.passed && counts.warnings === c.result?.warnings && counts.notChecked === c.result?.notChecked && counts.failed === c.result?.failed;
  let replayed: VerificationResult | undefined, replayError: string | undefined;
  const mismatches: string[] = [];
  if (consistent) {
    try {
      replayed = await (o.replay ?? ((ev, blocks) => replayEvidence(ev, { engineBlocks: blocks })))(e, Array.isArray(c.engineBlocks) ? c.engineBlocks : []);
      // Each check id with its outcomes, compared as lists (an id can appear more than once, e.g. one per GPU).
      const byId = (xs: { id: string; out: string }[]) => { const m = new Map<string, string[]>(); for (const x of xs) m.set(x.id, [...(m.get(x.id) ?? []), x.out].sort()); return m; };
      const signed = byId(c.checks.map((i) => ({ id: i.id, out: i.outcome })));
      const here = byId(replayed.checks.map((i) => ({ id: i.id, out: OUTCOME[i.status] })));
      for (const id of new Set([...signed.keys(), ...here.keys()])) {
        const a = (signed.get(id) ?? []).join(', ') || 'absent', b = (here.get(id) ?? []).join(', ') || 'absent';
        if (a !== b) mismatches.push(`${id}: ${a} (signed) -> ${b} (here)`);
      }
      if (replayed.state !== c.result.state) mismatches.push(`overall: ${c.result.state} (signed) -> ${replayed.state} (here)`);
    } catch (err: any) { replayError = String(err?.message ?? err).slice(0, 300); }
  }
  return { signature, keyPinned, key: String(s.signature.key), consistent, replayed, replayError, mismatches, ok: signature && keyPinned !== false && consistent && !!replayed && !mismatches.length };
}
