// Item 134: published advisories for the inference engines r0's providers run. The engine sees every prompt in clear
// inside the enclave, and attestation proves which build runs, not that the build is safe. This table turns a public
// advisory into a warning when the attested data states the engine's version (an image tag such as
// lmsysorg/sglang:v0.5.9). Rows: remote code execution, data exposure and authentication bypass rated high or
// critical (review 137: completed against OSV), from the GitHub advisory database via OSV (ecosystem PyPI), read by r0 on the date in REVIEWED. Many need a
// feature or deployment mode to be on; the table cannot see that, so a match is a warning, never a block (blocks are
// by digest or commit, enginePolicy.ts). No library imports, so the UI can use it.
import type { Check } from './types.ts';
import type { Engine, EngineKind } from './enginePolicy.ts';

export const REVIEWED = '2026-12-20';

export interface EngineAdvisory {
  kind: EngineKind;
  id: string; // GHSA id
  cve?: string;
  what: string;
  /** First affected version ('0' = all earlier). */
  introduced: string;
  /** First fixed version; when absent, `lastAffected` is the newest version known to be affected and no fix is listed. */
  fixed?: string;
  lastAffected?: string;
}

const A = (kind: EngineKind, id: string, cve: string | undefined, what: string, introduced: string, end: { fixed?: string; lastAffected?: string }): EngineAdvisory => ({ kind, id, ...(cve ? { cve } : {}), what, introduced, ...end });

export const ENGINE_ADVISORIES: readonly EngineAdvisory[] = [
  A('SGLang', 'GHSA-36m8-w8qf-g76p', 'CVE-2026-7304', 'remote code execution with --enable-custom-logit-processor', '0.4.1.post7', { lastAffected: '0.5.12' }),
  A('SGLang', 'GHSA-gwv6-pq6m-p3rq', 'CVE-2026-7301', 'multimodal scheduler deserialises untrusted pickle data', '0.5.5', { lastAffected: '0.5.12' }),
  A('SGLang', 'GHSA-qwrp-wghp-94q2', 'CVE-2026-7302', 'multimodal generation runtime: unauthenticated path traversal', '0.5.5', { lastAffected: '0.5.12' }),
  A('SGLang', 'GHSA-rgq9-fqf5-fv58', 'CVE-2026-3059', 'multimodal generation module: unauthenticated remote code execution', '0', { fixed: '0.5.10' }),
  A('SGLang', 'GHSA-jx93-g359-86wm', 'CVE-2026-3060', 'encoder parallel disaggregation: unauthenticated remote code execution', '0', { fixed: '0.5.10' }),
  A('SGLang', 'GHSA-hvwj-8w5g-28rg', 'CVE-2026-3989', 'insecure pickle.load in a request replay tool', '0', { fixed: '0.5.10' }),
  A('vLLM', 'GHSA-6757-hggm-hp2w', 'CVE-2026-115912', 'multimodal shared-memory handle forgery reaches pickle.loads', '0', { fixed: '0.32.0' }),
  A('vLLM', 'GHSA-h3rc-j82p-2c3h', 'CVE-2026-115915', 'untrusted EPS input: Ghostscript remote code execution', '0', { fixed: '0.32.0' }),
  A('vLLM', 'GHSA-h3rc-6mm3-gc2m', 'CVE-2026-114053', 'request-controlled code_revision allows remote code execution', '0.7.3', { fixed: '0.31.0' }),
  A('vLLM', 'GHSA-94f4-hr76-p5j6', 'CVE-2026-48746', 'OpenAI-compatible server authentication bypass', '0.3.0', { fixed: '0.22.0' }),
  A('vLLM', 'GHSA-7972-pg2x-xr59', 'CVE-2026-27893', 'hard-coded trust override in model files: remote code execution', '0.10.1', { fixed: '0.18.0' }),
  A('vLLM', 'GHSA-4r2x-xpjr-7cvv', 'CVE-2026-22778', 'remote code execution in video processing', '0.8.3', { fixed: '0.14.1' }),
  A('vLLM', 'GHSA-2pc9-4j83-qjmr', 'CVE-2026-22807', 'remote code execution via auto_map module loading', '0.10.1', { fixed: '0.14.0' }),
  A('vLLM', 'GHSA-8fr4-5q9j-m8gm', 'CVE-2025-66448', 'remote code execution via get_config', '0', { fixed: '0.11.1' }),
  A('vLLM', 'GHSA-mrw7-hf4f-83pf', 'CVE-2025-62164', 'deserialisation: denial of service and possible remote code execution', '0.10.2', { fixed: '0.11.1' }),
  A('vLLM', 'GHSA-79j6-g2m3-jgfw', 'CVE-2025-9141', 'remote code execution in a tool call parser', '0.10.0', { fixed: '0.10.1.1' }),
  A('vLLM', 'GHSA-9pcc-gvx5-r5wm', 'CVE-2025-30165', 'remote code execution in multi-node clusters', '0.5.2', { fixed: '0.10.0' }),
  A('vLLM', 'GHSA-9f8f-2vmf-885j', 'CVE-2025-30202', 'data exposure via ZeroMQ in multi-node deployments', '0.5.2', { fixed: '0.8.5' }),
  A('vLLM', 'GHSA-hjq4-87xh-g4fv', 'CVE-2025-47277', 'remote code execution via the PyNcclPipe service', '0.6.5', { fixed: '0.8.5' }),
  A('vLLM', 'GHSA-hj4w-hm2g-p6w5', 'CVE-2025-32444', 'remote code execution via the Mooncake integration', '0.6.5', { fixed: '0.8.5' }),
  A('vLLM', 'GHSA-q8gq-377p-jq3r', 'CVE-2026-41523', 'security check bypass in activation function loading', '0', { fixed: '0.22.0' }),
  A('vLLM', 'GHSA-wr9h-g72x-mwhm', 'CVE-2025-59425', 'timing attack on bearer authentication', '0', { fixed: '0.11.0' }),
  A('vLLM', 'GHSA-pgr7-mhp5-fgjp', 'CVE-2024-9052', 'deserialisation in distributed GroupCoordinator.recv_obj', '0', { lastAffected: '0.8.1' }),
  A('vLLM', 'GHSA-x3m8-f7g5-qhm7', 'CVE-2025-29783', 'remote code execution via the Mooncake integration', '0.6.5', { fixed: '0.8.0' }),
  A('vLLM', 'GHSA-ggpf-24jw-3fcw', '', 'malicious model remote code execution (fix bypass with PyTorch < 2.6)', '0', { fixed: '0.8.0' }),
  A('vLLM', 'GHSA-rh4j-5rhw-hr54', 'CVE-2025-24357', 'malicious model remote code execution via torch.load', '0', { fixed: '0.7.0' }),
  A('vLLM', 'GHSA-5vqr-wprc-cpp7', 'CVE-2024-11041', 'deserialisation of untrusted data', '0', { lastAffected: '0.6.2' }),
  A('vLLM', 'GHSA-cj47-qj6g-x7r4', 'CVE-2024-9053', 'pickle deserialisation in AsyncEngineRPCServer', '0', { lastAffected: '0.6.0' }),
];

export const advisoryUrl = (a: EngineAdvisory) => `https://github.com/advisories/${a.id}`;

/** "v0.5.10.post1" -> [0, 5, 10, 0, 1]: release numbers padded to 4, then the post-release number. Undefined for
 *  anything else (dev, rc, nightly and "latest" are not versions this table can judge). */
export function parseVersion(v: string): number[] | undefined {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.?post(\d+))?$/i.exec(v.trim());
  if (!m) return undefined;
  return [m[1], m[2], m[3] ?? '0', m[4] ?? '0', m[5] ?? '0'].map(Number);
}
export function cmpVersion(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; }
  return 0;
}

/** The engine version an image tag states: "lmsysorg/sglang:v0.5.9-cu126" -> "0.5.9"; digest-only or untagged images,
 *  and tags without a version ("latest", "nightly"), state none. */
export function engineVersion(e: Engine): string | undefined {
  if (!e.image) return undefined;
  const name = e.image.split('@')[0];
  const slash = name.lastIndexOf('/');
  const colon = name.indexOf(':', slash + 1);
  if (colon < 0) return undefined;
  const m = /^v?(\d+\.\d+(?:\.\d+)?(?:\.\d+)?(?:\.?post\d+)?)(?=$|[-_+])/i.exec(name.slice(colon + 1));
  return m && parseVersion(m[1]) ? m[1] : undefined;
}

/** affected: in a listed range; maybe: newer than the last version known affected, with no fix listed; no: outside. */
export function judge(a: EngineAdvisory, kind: EngineKind, version: string): 'affected' | 'maybe' | 'no' {
  const v = parseVersion(version);
  if (a.kind !== kind || !v) return 'no';
  const from = parseVersion(a.introduced) ?? [0];
  if (cmpVersion(v, from) < 0) return 'no';
  if (a.fixed) { const f = parseVersion(a.fixed); return f && cmpVersion(v, f) < 0 ? 'affected' : 'no'; }
  if (a.lastAffected) { const l = parseVersion(a.lastAffected); return !l ? 'no' : cmpVersion(v, l) <= 0 ? 'affected' : 'maybe'; }
  return 'no';
}
export const affects = (a: EngineAdvisory, kind: EngineKind, version: string) => judge(a, kind, version) === 'affected';

export const ENGINE_ADVISORY_LABEL = 'Inference engine version against published advisories';

/** Review 137: a version tag is a label the operator chose; Docker ignores it when a digest is given, and nothing binds
 *  it to the code. So this check never passes: an affected stated version is a warning, anything else is shown as
 *  skipped with what was and was not judged. It never fails either (whether the vulnerable feature is on is not
 *  visible in the attested data). */
export function engineAdvisoryCheck(engines: Engine[], by = 'your browser', table: readonly EngineAdvisory[] = ENGINE_ADVISORIES): Check {
  const base = { id: 'engine-advisory', label: ENGINE_ADVISORY_LABEL, by };
  if (!engines.length) return { ...base, status: 'skip', detail: 'the attested data does not name the inference engine' };
  const groups = new Map<string, { kind: EngineKind; v: string; affected: EngineAdvisory[]; maybe: EngineAdvisory[] }>();
  let unstated = 0, digestTags = 0;
  for (const e of engines) {
    const v = engineVersion(e);
    if (!v || e.digest) { unstated++; if (v) digestTags++; continue; }
    const key = `${e.kind} ${v}`;
    if (groups.has(key)) continue;
    groups.set(key, { kind: e.kind, v, affected: table.filter((a) => judge(a, e.kind, v) === 'affected'), maybe: table.filter((a) => judge(a, e.kind, v) === 'maybe') });
  }
  const id = (a: EngineAdvisory) => a.cve ?? a.id;
  const list = (xs: EngineAdvisory[]) => `${xs.slice(0, 4).map(id).join(', ')}${xs.length > 4 ? ` +${xs.length - 4}` : ''}`;
  const parts: string[] = [];
  for (const g of groups.values()) {
    if (g.affected.length) parts.push(`${g.kind} ${g.v}: ${list(g.affected)} (${g.affected[0].what}${g.affected.length > 1 ? ', and others' : ''})`);
    else parts.push(`${g.kind} ${g.v}: no tracked advisory with a fix applies${g.maybe.length ? `; ${list(g.maybe)} list${g.maybe.length === 1 ? 's' : ''} no fix, so newer versions are not cleared` : ''}`);
  }
  const unstatedNote = unstated ? `${unstated} engine${unstated === 1 ? '' : 's'} without a binding version${digestTags ? ` (${digestTags} tagged next to a digest, where the tag is not binding)` : ''} not judged` : '';
  const tail = `version tags are labels the operator chose, not verified; table read ${REVIEWED}`;
  if ([...groups.values()].some((g) => g.affected.length)) {
    return { ...base, status: 'warn', detail: [...parts, unstatedNote, `some need a feature to be on, which the attested data does not show; ${tail}`].filter(Boolean).join('; ') };
  }
  if (!groups.size) {
    const kinds = [...new Set(engines.map((e) => e.kind))];
    const n = table.filter((a) => kinds.includes(a.kind)).length;
    return { ...base, status: 'skip', detail: `the attested data names ${kinds.join(' and ')} but not ${engines.length === 1 ? 'its version' : 'their versions'}${digestTags ? ' (a tag next to a digest is not binding)' : ''}, so the ${n} published advisor${n === 1 ? 'y' : 'ies'} r0 tracks for ${kinds.length === 1 ? 'it' : 'them'} cannot be ruled out; table read ${REVIEWED}` };
  }
  return { ...base, status: 'skip', detail: [...parts, unstatedNote, tail].filter(Boolean).join('; ') };
}

/** Plain-text lines for `r0 advisories`. */
export function engineAdvisoryLines(table: readonly EngineAdvisory[] = ENGINE_ADVISORIES): string[] {
  const out = [`Inference engines (published advisories, read ${REVIEWED}; a warning when the attested data states an affected version):`];
  for (const a of table) out.push(`  ${a.kind} ${a.cve ?? a.id}: ${a.what}; ${a.fixed ? `affected ${a.introduced === '0' ? 'before' : `from ${a.introduced}, fixed in`} ${a.fixed}` : `affected ${a.introduced === '0' ? 'up to' : `from ${a.introduced} to`} ${a.lastAffected} and maybe later (no fix listed)`}; ${advisoryUrl(a)}`);
  return out;
}
