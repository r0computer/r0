// The measured software of an enclave, as short comparable facts: what the status watch tracks over time (change
// list, Atom feed) and what a device remembers about the models it used ("changed since your last chat").
import type { VerificationResult } from './types.ts';
import { intelFact } from './intelTcb.ts';

export type ChangeField = 'measurement' | 'compose' | 'deploy' | 'engine' | 'release' | 'gpu' | 'tdx' | 'snp' | 'intel' | 'amd';
export type Facts = Partial<Record<ChangeField, string>>;

export const CHANGE_LABEL: Record<ChangeField, string> = {
  measurement: 'Enclave measurement',
  compose: 'Container configuration',
  deploy: 'Latest deployed code',
  engine: 'Inference engine',
  release: 'Code release',
  gpu: 'GPU firmware (driver, VBIOS)',
  tdx: 'TDX module (version, MRSEAM)',
  snp: 'AMD SEV-SNP firmware and TCB',
  intel: "Intel's verdict (TCB status, evaluation, advisories)",
  amd: "r0's AMD verdict (advisories not fixed)",
};

/** Facts about the enclave's own software. Intel's verdict (and r0's AMD verdict, which moves with r0's table) can change without the enclave changing, so the device's
 *  "since your last chat" view leaves it out; the status change list and feed include it. */
export const SOFTWARE_FIELDS: ChangeField[] = (Object.keys(CHANGE_LABEL) as ChangeField[]).filter((k) => k !== 'intel' && k !== 'amd');

export function identityFacts(v: VerificationResult): Partial<Record<ChangeField, string>> {
  const id = v.identity;
  if (!id || v.state === 'failed') return {};
  const f: Partial<Record<ChangeField, string>> = {};
  if (id.measurement) f.measurement = id.measurement;
  if (id.composeHash) f.compose = id.composeHash;
  const last = id.codeRefs?.at(-1);
  if (last?.commit) f.deploy = `${last.commit.slice(0, 12)} ${last.file}`;
  if (id.engines?.length) f.engine = [...new Set(id.engines.map((e) => `${e.kind} ${e.digest ?? e.commit?.slice(0, 12) ?? e.image ?? ''}`.trim()))].sort().join(', ');
  if (id.gpuFirmware?.length) f.gpu = [...new Set(id.gpuFirmware.map((g) => `driver ${g.driver ?? '?'}, VBIOS ${g.vbios ?? '?'}`))].sort().join(' / ');
  if (id.tdxModule) f.tdx = `${id.tdxModule.id} SVN ${id.tdxModule.svn}${id.tdxModule.updated ? ` (now ${id.tdxModule.updated.id} SVN ${id.tdxModule.updated.svn})` : ''}, MRSEAM ${id.tdxModule.mrSeam.slice(0, 16)}`;
  if (id.intelTcb) f.intel = intelFact(id.intelTcb);
  if (id.snpPlatform) f.snp = `${id.snpPlatform.cpu}, firmware ${id.snpPlatform.firmware}, TCB ${id.snpPlatform.reportedTcb}`;
  if (id.snpPlatform?.amdOpen) f.amd = id.snpPlatform.amdOpen.length ? `not fixed: ${[...id.snpPlatform.amdOpen].sort().join(' ')}` : 'no known advisory open';
  const rel = v.summary.match(/\bv\d+\.\d+\.\d+\b/);
  if (rel) f.release = rel[0];
  return f;
}

/** Facts that differ between two snapshots. Only facts present in both count: a fact missing on one side means that
 *  part was not checked that time (for example the GPU check), not that it changed. */
export function factChanges(before: Facts, now: Facts): { what: ChangeField; from: string; to: string }[] {
  return (Object.keys(CHANGE_LABEL) as ChangeField[]).filter((k) => before[k] !== undefined && now[k] !== undefined && before[k] !== now[k]).map((what) => ({ what, from: before[what]!, to: now[what]! }));
}
