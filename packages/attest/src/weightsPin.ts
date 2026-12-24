// U-identity-a: which weights does a NEAR model enclave serve under the requested name? (research/u-identity.md)
//
// The chain: the TDX quote -> the measured app compose (its compose-manager names the git repository it deploys from)
// -> the deploy log the compose-manager signs in its own quote with our nonce (commit, file, file SHA-256) -> the
// deployed compose file itself, fetched through r0's gateway and accepted only when its SHA-256 equals the signed one
// -> the Hugging Face repository and git revision that file serves under the exact requested name.
//
// What this does not prove: that the bytes downloaded inside the enclave match that revision (the download runs in the
// pinned container; nobody hashes the weight files), and that the engine loads what it is told. The sentence says so.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from './bytes.ts';
import { composeServices } from './composeAudit.ts';
import type { Check } from './types.ts';

export interface DeployedFile { commit: string; file: string; fileSha256: string; /** services this entry started (empty: all) */ services: string[]; at: number }
/** `sha256`: the hex SHA-256 the signed log gives for this file, so a fetcher may answer from a copy with that hash. */
export type FetchComposeFile = (repo: string, commit: string, file: string, sha256?: string) => Promise<Uint8Array>;
export type Weights = ({ kind: 'base'; repo: string; revision: string } | { kind: 'lora'; repo: string; revision?: string }) & { service: string };

/** "owner/repo" of the deploy repository named in the measured compose (compose-manager's GITHUB_REPO), or undefined. */
export function composeRepoOf(dockerCompose: string): string | undefined {
  const m = dockerCompose.match(/GITHUB_REPO=https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\s*$/m);
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** compose_up entries of the attested log, newest first (one per commit and file), at most `max`. */
export function deployedFiles(actions: unknown[], max = 8): DeployedFile[] {
  const out: DeployedFile[] = [], seen = new Set<string>();
  const list = actions as any[];
  for (let i = list.length - 1; i >= 0 && out.length < max; i--) {
    const a = list[i];
    if (a?.action !== 'compose_up') continue;
    const commit = String(a.commit ?? a.tag ?? ''), file = String(a.file ?? ''), fileSha256 = String(a.file_sha256 ?? '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{64}$/.test(fileSha256) || !/^[A-Za-z0-9_./-]{1,200}$/.test(file) || file.includes('..')) continue;
    const services = Array.isArray(a.services) ? a.services.filter((x: unknown) => typeof x === 'string') : [];
    const k = commit + ':' + file + ':' + services.join(',');
    if (seen.has(k)) continue;
    seen.add(k); out.push({ commit, file, fileSha256, services, at: i });
  }
  return out;
}

/** True when a later entry of the log stopped this service (compose_down naming it, or the whole file). */
export function stoppedAfter(actions: unknown[], at: number, file: string, service: string): boolean {
  return (actions as any[]).slice(at + 1).some((a) => a?.action === 'compose_down' && a.file === file && (!Array.isArray(a.services) || !a.services.length || a.services.includes(service)));
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Top-level anchors ("x-name: &anchor") and their text, so "<<: *anchor" in a service can be followed. */
function anchorsOf(yaml: string): Map<string, string> {
  const m = new Map<string, string>(), lines = yaml.replace(/\r\n?/g, '\n').split('\n');
  let cur: string | undefined, buf: string[] = [];
  const flush = () => { if (cur) m.set(cur, buf.join('\n')); cur = undefined; buf = []; };
  for (const l of lines) {
    if (/^\S/.test(l)) { flush(); const a = l.match(/^[^:#]+:\s*&([A-Za-z0-9_.-]+)\s*$/); if (a) cur = a[1]; continue; }
    if (cur) buf.push(l);
  }
  flush();
  return m;
}
/** A service's text with its merged anchors (depth 4). */
function expanded(body: string, anchors: Map<string, string>, depth = 0): string {
  if (depth > 4) return body;
  const more = [...body.matchAll(/<<:\s*\*([A-Za-z0-9_.-]+)/g)].map((x) => anchors.get(x[1]) ?? '').map((t) => expanded(t, anchors, depth + 1));
  return [body, ...more].join('\n');
}

/** What a compose file serves under `name`, and in which service: base weights from Hugging Face (repository +
 *  revision: a vLLM snapshot path also named by an `hf download ... --revision` line, or `--model-path/--model <repo>`
 *  with `--revision <rev>`), a LoRA, or undefined when the file does not say. */
export function weightsIn(yaml: string, name: string): Weights | undefined {
  const anchors = anchorsOf(yaml);
  for (const s of composeServices(yaml)) {
    const body = expanded(s.body, anchors), service = s.name;
    const lora = body.match(new RegExp(`"name"\\s*:\\s*"${esc(name)}"\\s*,\\s*"path"\\s*:\\s*"[^"]*models--([A-Za-z0-9_.-]+?)--([A-Za-z0-9_.-]+)(?:/snapshots/([0-9a-f]{40}))?`));
    if (lora) return { kind: 'lora', repo: `${lora[1]}/${lora[2]}`, ...(lora[3] ? { revision: lora[3] } : {}), service };
    const lora2 = body.match(new RegExp(`(?:^|[\\s'"])${esc(name)}=[^\\s'"]*models--([A-Za-z0-9_.-]+?)--([A-Za-z0-9_.-]+)(?:/snapshots/([0-9a-f]{40}))?`, 'm'));
    if (lora2) return { kind: 'lora', repo: `${lora2[1]}/${lora2[2]}`, ...(lora2[3] ? { revision: lora2[3] } : {}), service };
    // "--served-model-name NAME", "--served-model-name=NAME", or the list form "- --served-model-name" / "- NAME"
    if (!new RegExp(`--served-model-name["']?(?:[ =]+|\\s*\\n\\s*-\\s*)["']?${esc(name)}["']?(?=\\s|$)`, 'm').test(body)) continue;
    // "<org/repo> --revision <rev>" (positional, or after --model / --model-path); a revision elsewhere with --model-path
    const adj = body.match(/(?:^|[\s'"])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)["']?\s+(?:-\s+)?--revision[ =]+["']?([0-9a-f]{40})(?![0-9a-f])/m);
    if (adj && !adj[1].startsWith('/')) return { kind: 'base', repo: adj[1], revision: adj[2], service };
    const mp = body.match(/--model(?:-path)?[ =]+["']?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)["']?(?=\s)/), rv = body.match(/--revision[ =]+["']?([0-9a-f]{40})(?![0-9a-f])/);
    if (mp && rv) return { kind: 'base', repo: mp[1], revision: rv[1], service };
    const snaps = [...body.matchAll(/\/models--([A-Za-z0-9_.-]+?)--([A-Za-z0-9_.-]+)\/snapshots\/([0-9a-f]{40})(?![0-9a-f])/g)];
    // the first weights path of the command, not one inside a LoRA value ('"path": "...' or 'name=...')
    const first = snaps.find((x) => { const before = body.slice(0, x.index); return !/"path"\s*:\s*"[^"]*$/.test(before) && !/=[^\s'"=]*$/.test(before); });
    if (!first) return undefined;
    const repo = `${first[1]}/${first[2]}`, revision = first[3];
    const dl = new RegExp(`hf download\\s+${esc(repo)}\\s+--revision\\s+${revision}(?![0-9a-f])`);
    return dl.test(yaml) ? { kind: 'base', repo, revision, service } : undefined;
  }
  return undefined;
}

/** The "weights" check. Never "fail": a file r0 cannot read does not make the enclave worse; it only leaves the model
 *  named by the operator. A LoRA under the requested name is a warning.
 *  `boot`: the docker compose measured at boot (enclaves without a deploy manager serve from it directly).
 *  `log`: the attested deploy log (actions), the deploy repository from the measured compose, and a fetcher. */
export async function checkWeights(model: string, src: { boot?: string; repo?: string; actions?: unknown[]; fetchFile?: FetchComposeFile }, by = 'your device'): Promise<Check & { weights?: Weights }> {
  const label = 'Model weights named in measured or signed configuration';
  const note = (detail: string): Check => ({ id: 'weights', label, by, status: 'skip', detail: `Named by the operator, not proven: ${detail}` });
  const found = (w: Weights, where: string): Check & { weights: Weights } => w.kind === 'lora'
    ? { id: 'weights', label, by, status: 'warn', weights: w, detail: `${model} is served as an adapter (LoRA) ${w.repo}${w.revision ? ` at revision ${w.revision.slice(0, 7)}` : ''} on top of another model, in ${where}` }
    : { id: 'weights', label, by, status: 'pass', weights: w, detail: `${w.repo} at revision ${w.revision.slice(0, 7)}, served as ${model} by ${w.service} in ${where}. Downloaded inside the enclave from Hugging Face; the weight files themselves are not hashed by this check` };
  if (src.boot) { const w = weightsIn(src.boot, model); if (w) return found(w, 'the compose file measured at boot'); }
  const actions = src.actions ?? [];
  if (!src.repo || !src.fetchFile || !actions.length) return note(src.boot ? `the compose file measured at boot does not name the weights served as ${model}` : 'no deployed compose file to read');
  // A compose_up lists only the containers it (re)created, so the version that started the serving engine is not
  // always named. Every logged version of the file that serves this name must name the same weights; then whichever
  // of them started the engine, the weights are those. A file taken down later no longer counts.
  let mismatch = 0, read = 0;
  const seenW: { w: Weights; f: DeployedFile }[] = [];
  // U-speed: all versions are fetched at once (one after another took about 0.8 s on a phone), then read in log order.
  const files = deployedFiles(actions);
  const got = await Promise.allSettled(files.map((f) => src.fetchFile!(src.repo!, f.commit, f.file, f.fileSha256)));
  for (const [i, f] of files.entries()) {
    const g = got[i];
    if (g.status !== 'fulfilled') continue;
    const bytes = g.value;
    if (bytesToHex(sha256(bytes)) !== f.fileSha256) { mismatch++; continue; }
    read++;
    const w = weightsIn(new TextDecoder().decode(bytes), model);
    if (w && !stoppedAfter(actions, f.at, f.file, w.service)) seenW.push({ w, f });
  }
  if (seenW.length) {
    const key = (w: Weights) => `${w.kind}:${w.repo}:${w.revision ?? ''}`;
    if (new Set(seenW.map((x) => key(x.w))).size > 1) return note(`versions of the deployed file in the signed log name different weights for ${model} (${[...new Set(seenW.map((x) => `${x.w.repo}@${(x.w.revision ?? '').slice(0, 7)}`))].join(', ')}); which one runs is not clear`);
    const { w, f } = seenW[0];
    return found(w, `${src.repo}@${f.commit.slice(0, 8)}:${f.file}${seenW.length > 1 ? ` (and ${seenW.length - 1} earlier logged version${seenW.length > 2 ? 's' : ''}, all the same)` : ''}, whose SHA-256 the enclave signed in its deploy log`);
  }
  if (mismatch && !read) return note(`the deployed file r0's server returned does not match the hash the enclave signed`);
  if (!read) return note('the deployed compose file could not be read');
  return note(`the deployed compose files do not name the weights served as ${model}`);
}
