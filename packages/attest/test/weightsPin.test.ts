// U-identity-a: which weights a NEAR enclave serves under the requested name. Fixtures are hand-written in the shapes
// seen in the provider's real files on 2026-12-22 (research/u-identity.md): vLLM with a Hugging Face snapshot path and a
// downloader, SGLang through a YAML anchor, a repository as the first word of the command, the list form, and LoRA
// adapters under another name.
import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../src/bytes.ts';
import { weightsIn, composeRepoOf, deployedFiles, checkWeights } from '../src/weightsPin.ts';

const R1 = 'a'.repeat(40), R2 = 'b'.repeat(40), R3 = 'c'.repeat(40);
const VLLM = `services:
  model-downloader:
    image: uv@sha256:${'1'.repeat(64)}
    command: >
      sh -c "hf download org-a/Model-One --revision ${R1} &&
      hf download someone/Model-One-heretic-lora --revision ${R2}"
  engine:
    image: vllm@sha256:${'2'.repeat(64)}
    command: >
      /root/.cache/huggingface/hub/models--org-a--Model-One/snapshots/${R1}
      --served-model-name org-a/Model-One
      --enable-lora
      --lora-modules '{"name":"org-a/Model-One-abliterated","path":"/root/.cache/huggingface/hub/models--someone--Model-One-heretic-lora/snapshots/${R2}"}'
`;
const SGLANG = `x-common: &common
  image: sglang@sha256:${'3'.repeat(64)}
  command: >
      sglang serve
      --model-path org-b/Model-Two-FP8
      --revision ${R3}
      --served-model-name org-b/Model-Two
services:
  engine-two:
    <<: *common
    container_name: engine-two
`;
const POSITIONAL = `services:
  vl:
    command: >
        org-c/Model-VL-FP8
        --revision ${R1}
        --served-model-name org-c/Model-VL
`;
const LIST = `services:
  big:
    command:
      - /root/.cache/huggingface/hub/models--org-d--Big-NVFP4/snapshots/${R2}
      - --served-model-name
      - org-d/big
      - --lora-modules
      - org-d/big-abliterated=/root/.cache/huggingface/hub/models--org-d--Big-LoRA/snapshots/${R3}
  dl:
    command: hf download org-d/Big-NVFP4 --revision ${R2}
`;

describe('U-identity-a: weights named in a compose file', () => {
  it('vLLM: the snapshot the engine serves under the exact name, also downloaded at that revision', () => {
    expect(weightsIn(VLLM, 'org-a/Model-One')).toEqual({ kind: 'base', repo: 'org-a/Model-One', revision: R1, service: 'engine' });
    expect(weightsIn(VLLM, 'org-a/Model-One-abliterated')).toEqual({ kind: 'lora', repo: 'someone/Model-One-heretic-lora', revision: R2, service: 'engine' });
    expect(weightsIn(VLLM, 'org-a/Model')).toBeUndefined(); // a prefix of the name is not the name
    expect(weightsIn(VLLM.replace(`hf download org-a/Model-One --revision ${R1}`, 'true'), 'org-a/Model-One')).toBeUndefined(); // no matching download
  });
  it('SGLang through a YAML anchor, a positional repository, and the list form', () => {
    expect(weightsIn(SGLANG, 'org-b/Model-Two')).toEqual({ kind: 'base', repo: 'org-b/Model-Two-FP8', revision: R3, service: 'engine-two' });
    expect(weightsIn(POSITIONAL, 'org-c/Model-VL')).toEqual({ kind: 'base', repo: 'org-c/Model-VL-FP8', revision: R1, service: 'vl' });
    expect(weightsIn(LIST, 'org-d/big')).toEqual({ kind: 'base', repo: 'org-d/Big-NVFP4', revision: R2, service: 'big' });
    expect(weightsIn(LIST, 'org-d/big-abliterated')).toEqual({ kind: 'lora', repo: 'org-d/Big-LoRA', revision: R3, service: 'big' });
  });
  it('the deploy repository comes from the measured compose', () => {
    expect(composeRepoOf('    environment:\n      - GITHUB_REPO=https://github.com/acme/compose-files\n')).toBe('acme/compose-files');
    expect(composeRepoOf('      - GITHUB_REPO=https://evil.example/acme/x\n')).toBeUndefined();
  });
});

describe('U-identity-a: the check', () => {
  const h = (t: string) => bytesToHex(sha256(new TextEncoder().encode(t)));
  const C1 = '1'.repeat(40), C2 = '2'.repeat(40);
  const up = (commit: string, text: string, services: string[] = []) => ({ action: 'compose_up', commit, file: 'prod/m.yaml', file_sha256: h(text), services });
  const files = (m: Record<string, string>) => async (_r: string, c: string) => { if (!(c in m)) throw new Error('404'); return new TextEncoder().encode(m[c]); };

  it('SA-firstload: the fetcher is given the signed SHA-256 of each file, so a device copy can be matched to it', async () => {
    const asked: [string, string | undefined][] = [];
    const fetchFile = async (_r: string, c: string, _f: string, sha?: string) => { asked.push([c, sha]); return new TextEncoder().encode(VLLM); };
    await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, VLLM), up(C2, VLLM, ['proxy'])], fetchFile });
    expect(asked.sort()).toEqual([[C1, h(VLLM)], [C2, h(VLLM)]]);
  });

  it('boot compose first; else every logged version must agree; a LoRA is a warning; never a failure', async () => {
    expect((await checkWeights('org-d/big', { boot: LIST })).status).toBe('pass');
    const ok = await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, VLLM), up(C2, VLLM, ['proxy'])], fetchFile: files({ [C1]: VLLM, [C2]: VLLM }) });
    expect(ok.status).toBe('pass');
    expect(ok.detail).toMatch(/^org-a\/Model-One at revision aaaaaaa, served as org-a\/Model-One by engine in acme\/x@22222222:prod\/m\.yaml \(and 1 earlier logged version, all the same\)/);
    expect(ok.detail).toMatch(/weight files themselves are not hashed/);
    const other = VLLM.replaceAll(R1, R3);
    const differ = await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, other), up(C2, VLLM)], fetchFile: files({ [C1]: other, [C2]: VLLM }) });
    expect(differ.status).toBe('skip');
    expect(differ.detail).toMatch(/name different weights/);
    const lora = await checkWeights('org-a/Model-One-abliterated', { repo: 'acme/x', actions: [up(C1, VLLM)], fetchFile: files({ [C1]: VLLM }) });
    expect(lora.status).toBe('warn');
  });

  it('a file whose hash is not the signed one is not read; a file taken down no longer counts', async () => {
    const forged = await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, VLLM)], fetchFile: files({ [C1]: VLLM + '\n# changed' }) });
    expect(forged.status).toBe('skip');
    expect(forged.detail).toMatch(/does not match the hash the enclave signed/);
    const down = await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, VLLM), { action: 'compose_down', file: 'prod/m.yaml', services: ['engine'] }], fetchFile: files({ [C1]: VLLM }) });
    expect(down.status).toBe('skip');
    expect((await checkWeights('org-a/Model-One', {})).detail).toMatch(/^Named by the operator, not proven/);
  });

  it('U-speed: the logged versions are fetched at the same time, and a failed one is skipped as before', async () => {
    const C3 = '3'.repeat(40);
    let open = 0, most = 0;
    const slow = (m: Record<string, string>) => async (r: string, c: string, f: string) => {
      open++; most = Math.max(most, open);
      await new Promise((ok) => setTimeout(ok, 30));
      open--; return files(m)(r, c);
    };
    const ok = await checkWeights('org-a/Model-One', { repo: 'acme/x', actions: [up(C1, VLLM), up(C2, VLLM, ['proxy']), up(C3, VLLM)], fetchFile: slow({ [C1]: VLLM, [C3]: VLLM }) });
    expect(most).toBe(3);
    expect(ok.status).toBe('pass');
    expect(ok.detail).toContain('and 1 earlier logged version, all the same');
  });

  it('only well-formed log entries are read (no path tricks)', () => {
    expect(deployedFiles([{ action: 'compose_up', commit: C1, file: '../etc/passwd', file_sha256: 'f'.repeat(64) }, { action: 'compose_up', commit: 'abc', file: 'a.yaml', file_sha256: 'f'.repeat(64) }])).toEqual([]);
  });
});
