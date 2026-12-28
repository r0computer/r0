// Inference software policy. A valid hardware quote proves *which* software runs in the enclave, not that it is safe:
// in Nov 2026 a remote-code-execution bug in an inference engine exposed an attested provider server. So the
// verifier names the engine it can see in the attested data (images in the measured compose file, services in the
// attested deploy log) and refuses builds on r0's list of known-vulnerable ones.
// Two sources of blocks: the list built into this code (reviewed with each release) and an emergency list the
// gateway serves. The served list can only ADD blocks, never remove one, so a hostile gateway can at worst hide models.
import type { Check } from './types.ts';

export type EngineKind = 'vLLM' | 'SGLang' | 'TGI' | 'llama.cpp' | 'TensorRT-LLM' | 'Ollama';

export interface Engine {
  kind: EngineKind;
  /** Where it was seen: an image in the measured compose file, or a service in the attested deploy log. */
  source: 'compose' | 'deploy-log';
  /** Image reference as written, digest included when pinned (repo@sha256:...). */
  image?: string;
  digest?: string;
  service?: string;
  commit?: string;
  fileSha256?: string;
}

export interface EngineBlock {
  /** Every field given must match. At least one of digest / commit / fileSha256 / image is required. */
  kind?: EngineKind;
  digest?: string;
  image?: string;
  commit?: string;
  fileSha256?: string;
  reason: string;
  since: string;
}

/** Built-in blocks. Empty while no vulnerable build has been identified by digest or deploy commit: the provider has
 *  not published which engine build was exploited in Nov 2026. Entries are added with the advisory as `reason`. */
export const BUILTIN_BLOCKS: readonly EngineBlock[] = [];

const IMAGE_RULES: [RegExp, EngineKind][] = [
  [/(^|\/)vllm[-\w]*(@|:|$)/i, 'vLLM'],
  [/(^|\/)sglang[-\w]*(@|:|$)|lmsysorg\/sglang/i, 'SGLang'],
  [/text-generation-inference/i, 'TGI'],
  [/llama[-.]?(cpp|server)/i, 'llama.cpp'],
  [/tensorrt|trt-?llm|tritonserver/i, 'TensorRT-LLM'],
  [/(^|\/)ollama(@|:|$)/i, 'Ollama'],
];
const SERVICE_RULES: [RegExp, EngineKind][] = [
  [/^model-sg-|(^|-)sglang(-|$)/i, 'SGLang'],
  [/^model-vllm-|(^|-)vllm(-|$)/i, 'vLLM'],
  [/(^|-)tgi(-|$)/i, 'TGI'],
  [/(^|-)llama-?(cpp|server)(-|$)/i, 'llama.cpp'],
  [/(^|-)(trt|trtllm|tensorrt)(-|$)/i, 'TensorRT-LLM'],
];

/** Image names that look like an engine but are helpers around it (proxies, sidecars). */
const NOT_ENGINE = /proxy|exporter|router|gateway|ingress/i;

export function kindOfImage(image: string): EngineKind | undefined {
  const name = image.split('@')[0];
  if (NOT_ENGINE.test(name)) return undefined;
  return IMAGE_RULES.find(([re]) => re.test(name))?.[1];
}

export function kindOfService(service: string): EngineKind | undefined {
  if (NOT_ENGINE.test(service) && !/^model-/.test(service)) return undefined;
  return SERVICE_RULES.find(([re]) => re.test(service))?.[1];
}

/** Engines named in a docker compose file (YAML text; only `image:` lines are read). */
export function enginesInCompose(compose: string): Engine[] {
  const out: Engine[] = [];
  const seen = new Set<string>();
  for (const m of compose.matchAll(/^[^\S\r\n\u2028\u2029]*image:\s*["']?([^\s"'#]+)/gm)) {
    const image = m[1];
    if (image.includes('${') || seen.has(image)) continue;
    const kind = kindOfImage(image);
    if (!kind) continue;
    seen.add(image);
    const d = image.match(/@(sha256:[0-9a-f]{64})$/i);
    out.push({ kind, source: 'compose', image, digest: d?.[1].toLowerCase() });
  }
  return out;
}

/** Engines started by the most recent deploy of each service in an attested deploy log. */
export function enginesInDeployLog(actions: { action?: string; commit?: string; file_sha256?: string; services?: string[] }[]): Engine[] {
  const latest = new Map<string, Engine>();
  for (const a of actions) {
    if (a.action && a.action !== 'compose_up') continue;
    for (const s of a.services ?? []) {
      const kind = kindOfService(s);
      if (kind) latest.set(s, { kind, source: 'deploy-log', service: s, commit: a.commit, fileSha256: a.file_sha256 });
    }
  }
  return [...latest.values()];
}

const lc = (s?: string) => s?.toLowerCase();
export function blockMatches(b: EngineBlock, e: Engine): boolean {
  if (!b.digest && !b.commit && !b.fileSha256 && !b.image) return false;
  if (b.kind && b.kind !== e.kind) return false;
  if (b.digest && lc(b.digest) !== lc(e.digest)) return false;
  if (b.image && b.image !== e.image) return false;
  if (b.commit && lc(b.commit) !== lc(e.commit)) return false;
  if (b.fileSha256 && lc(b.fileSha256) !== lc(e.fileSha256)) return false;
  return true;
}

/** Validates a served block list; anything malformed is dropped (never turns into an allow). */
export function parseBlocks(v: unknown): EngineBlock[] {
  const arr = Array.isArray(v) ? v : Array.isArray((v as any)?.blocks) ? (v as any).blocks : [];
  const hex = (x: unknown, n: number) => typeof x === 'string' && new RegExp(`^(sha256:)?[0-9a-fA-F]{${n}}$`).test(x);
  const out: EngineBlock[] = [];
  for (const b of arr.slice(0, 500)) {
    if (!b || typeof b !== 'object' || typeof b.reason !== 'string' || typeof b.since !== 'string') continue;
    const blk: EngineBlock = { reason: b.reason.slice(0, 200), since: b.since.slice(0, 30) };
    if (b.digest !== undefined) { if (!hex(b.digest, 64)) continue; blk.digest = b.digest.startsWith('sha256:') ? b.digest : 'sha256:' + b.digest; }
    if (b.commit !== undefined) { if (!hex(b.commit, 40)) continue; blk.commit = b.commit; }
    if (b.fileSha256 !== undefined) { if (!hex(b.fileSha256, 64)) continue; blk.fileSha256 = b.fileSha256; }
    if (b.image !== undefined) { if (typeof b.image !== 'string' || b.image.length > 300) continue; blk.image = b.image; }
    if (b.kind !== undefined) { if (!['vLLM', 'SGLang', 'TGI', 'llama.cpp', 'TensorRT-LLM', 'Ollama'].includes(b.kind)) continue; blk.kind = b.kind; }
    if (!blk.digest && !blk.commit && !blk.fileSha256 && !blk.image) continue;
    out.push(blk);
  }
  return out;
}

/** Canonical text of a block (fixed field order): the value of its key log entry. */
export function blockValue(b: EngineBlock): string {
  const o: Record<string, string> = {};
  for (const k of ['kind', 'digest', 'image', 'commit', 'fileSha256', 'reason', 'since'] as const) if (b[k] !== undefined) o[k] = b[k] as string;
  return JSON.stringify(o);
}

/** Blocks still in force according to r0's public key log: every engine-block entry without a later engine-unblock of
 *  the same value. Removing a block therefore leaves a permanent, visible unblock entry. */
export function loggedBlocks(entries: { kind: string; value: string }[]): EngineBlock[] {
  const active = new Map<string, number>();
  entries.forEach((e, i) => {
    if (e.kind === 'engine-block') active.set(e.value, i);
    else if (e.kind === 'engine-unblock') active.delete(e.value);
  });
  const out: EngineBlock[] = [];
  for (const v of active.keys()) { try { const b = parseBlocks([JSON.parse(v)]); if (b.length) out.push(b[0]); } catch { /* malformed entry: ignored */ } }
  return out;
}

/** A block list plus a note on where it came from (shown in the engine check). */
export type BlockList = EngineBlock[] & { note?: string };

/** Combines r0's served list with the blocks in its public key log (when the log was checked). Both apply: a block r0
 *  left out of its list but never unblocked in the log still counts, and the check says so. */
export function mergeBlocks(served: EngineBlock[] | undefined, logged: EngineBlock[] | undefined, kept = false): BlockList | undefined {
  if (!logged) {
    if (!served) return undefined;
    const out: BlockList = [...served];
    out.note = "r0's public key log could not be checked, so blocks logged there were not added";
    return out;
  }
  const seen = new Set<string>(), out: BlockList = [];
  for (const b of [...(served ?? []), ...logged]) { const v = blockValue(b); if (!seen.has(v)) { seen.add(v); out.push(b); } }
  const sv = new Set((served ?? []).map(blockValue)), lv = new Set(logged.map(blockValue));
  const missing = [...lv].filter((v) => !sv.has(v)).length, extra = [...sv].filter((v) => !lv.has(v)).length;
  const notes: string[] = [];
  if (!served) notes.push(`r0's list could not be loaded; ${logged.length} block${logged.length === 1 ? '' : 's'} from its public key log applied`);
  else if (missing) notes.push(`r0's list left out ${missing} block${missing === 1 ? '' : 's'} its public key log still has; applied anyway`);
  if (extra) notes.push(`${extra} block${extra === 1 ? '' : 's'} not yet in the key log`);
  if (!notes.length) notes.push(`block list matches r0's public key log (${logged.length})`);
  if (kept) notes.push('log as last checked on this device (it could not be loaded now)');
  out.note = notes.join('; ');
  return out;
}

export function describeEngine(e: Engine): string {
  if (e.digest) return `${e.kind} ${e.digest.slice(0, 19)}…`;
  if (e.commit) return `${e.kind} (${e.service}, deploy ${e.commit.slice(0, 10)})`;
  return `${e.kind} (${e.image ?? e.service}, not pinned by digest)`;
}

export const ENGINE_LABEL = "Inference software is not on r0's list of known-vulnerable builds";

const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
/** NIGHT-1ai: the engine that serves this model on a machine that runs several (NEAR AI places many model servers in
 *  one enclave). Service names abbreviate the model id (Qwen/Qwen3.6-35B-A3B-FP8 -> model-sg-qwen36-35b-a3b-fp8-tp1-r1),
 *  so the longest start of the model's name found in a service name wins; it must be at least 6 characters and longer
 *  than any other service's match, else no engine is named (the check never guesses between two). */
export function engineForModel(engines: Engine[], model: string | undefined): Engine | undefined {
  const want = squash(model?.split('/').pop() ?? '');
  if (want.length < 6) return undefined;
  const score = (e: Engine) => { const s = squash(e.service ?? ''); let n = want.length; while (n > 0 && !s.includes(want.slice(0, n))) n--; return n; };
  const best = new Map<string, number>(); // per described engine (one engine can appear in the compose and the deploy log)
  for (const e of engines) { const k = describeEngine(e); best.set(k, Math.max(best.get(k) ?? 0, score(e))); }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < 6 || (ranked[1] && ranked[1][1] >= ranked[0][1])) return undefined;
  return engines.find((e) => describeEngine(e) === ranked[0][0]);
}

/** The policy check. Blocked => fail (the model is hidden). Nothing identifiable => skip, said plainly.
 *  With the model's id, the engine that serves it is named first and the others are counted (NIGHT-1ai). */
export function engineCheck(engines: Engine[], served: EngineBlock[] | undefined, by = 'your device', model?: string): Check {
  const blocks = [...BUILTIN_BLOCKS, ...(served ?? [])];
  const hits = engines.flatMap((e) => blocks.filter((b) => blockMatches(b, e)).map((b) => ({ e, b })));
  if (hits.length) {
    const { e, b } = hits[0];
    return { id: 'engine', label: ENGINE_LABEL, status: 'fail', detail: `${describeEngine(e)} is blocked: ${b.reason} (since ${b.since})`, by };
  }
  if (!engines.length) return { id: 'engine', label: ENGINE_LABEL, status: 'skip', detail: 'the attested data does not name the inference engine', by };
  const note = (served as BlockList | undefined)?.note;
  const listNote = note ? `; ${note}` : served === undefined ? "; r0's emergency list could not be loaded, built-in list used" : '';
  const kinds = [...new Set(engines.map(describeEngine))];
  const mine = engineForModel(engines, model);
  if (mine) {
    const others = kinds.length - 1;
    return { id: 'engine', label: ENGINE_LABEL, status: 'pass', detail: `${describeEngine(mine)} for this model${others ? `, next to ${others} other model server${others === 1 ? '' : 's'} on the same machine` : ''}${listNote}`, by };
  }
  return { id: 'engine', label: ENGINE_LABEL, status: 'pass', detail: `${kinds.slice(0, 3).join(', ')}${kinds.length > 3 ? ` +${kinds.length - 3}` : ''}${listNote}`, by };
}

export const OPERATOR_LABEL = 'Who operates the machine';
/** Hardware attestation does not cover someone with physical access to the server (memory-bus interposers can forge
 *  quotes). No provider r0 uses attests its operator or data centre yet, so this is stated, not checked. Prose goes in
 *  the label: details are shown as code. */
export function operatorCheck(provider: string, by = 'your device'): Check {
  return { id: 'operator', label: `${OPERATOR_LABEL}: ${provider}. Its data centre is not attested, and hardware reports do not cover physical attacks on the server.`, status: 'skip', by };
}
