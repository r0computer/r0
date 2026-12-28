import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';
import { blockValue, loggedBlocks, mergeBlocks } from '../src/enginePolicy.ts';
import { enginesInCompose, enginesInDeployLog, engineCheck, engineForModel, parseBlocks, kindOfImage, kindOfService, BUILTIN_BLOCKS, type EngineBlock, type Engine } from '../src/enginePolicy.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const fetchCollateral = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
const base = { nonce: NONCE, model: 'Qwen/Qwen3.8-27B', fetchCollateral, now: col.recordedAt };
const check = (r: any, id: string) => r.checks.find((c: any) => c.id === id);

// The model-server compose of a second recorded NEAR report (DeepSeek, 2026-12-19), engine images only.
const raw = new URL('../../../fixtures-raw/near-att-deepseek-ai_DeepSeek-V4.1-Flash-1214.json', import.meta.url);

describe('inference software policy', () => {
  it('names the engine from the attested deploy log of a real NEAR report and passes with no blocks', async () => {
    const r = await verifyNearReport(report, { ...base, engineBlocks: [] });
    const c = check(r, 'engine');
    expect(c.status).toBe('pass');
    expect(c.detail).toMatch(/SGLang \(model-sg-/);
    expect(r.identity!.engines!.every((e) => e.source === 'deploy-log' && /^[0-9a-f]{40}$/.test(e.commit!))).toBe(true);
    expect(check(r, 'operator')).toMatchObject({ status: 'skip' });
    expect(check(r, 'operator').label).toMatch(/^Who operates the machine: NEAR AI\. .*physical attacks/);
    expect(r.checks.filter((x: any) => x.status === 'fail')).toEqual([]);
  });

  it('a block on the deployed commit fails the check, so the model is hidden', async () => {
    const e = (await verifyNearReport(report, { ...base, engineBlocks: [] })).identity!.engines![0];
    const blocks: EngineBlock[] = [{ commit: e.commit, kind: 'SGLang', reason: 'remote code execution, advisory X', since: '2026-11-09' }];
    const r = await verifyNearReport(report, { ...base, engineBlocks: blocks });
    expect(check(r, 'engine')).toMatchObject({ status: 'fail' });
    expect(check(r, 'engine').detail).toMatch(/blocked: remote code execution, advisory X \(since 2026-11-09\)/);
    expect(r.state).toBe('failed');
    // a block for another engine kind or another commit does not match
    const other = await verifyNearReport(report, { ...base, engineBlocks: [{ commit: e.commit, kind: 'vLLM', reason: 'x', since: 'y' }, { commit: 'ab'.repeat(20), reason: 'x', since: 'y' }] });
    expect(check(other, 'engine').status).toBe('pass');
  });

  it('says when the emergency list could not be loaded', async () => {
    const r = await verifyNearReport(report, base);
    expect(check(r, 'engine').detail).toMatch(/emergency list could not be loaded/);
  });

  it('engines are taken only from attested data: a tampered deploy log names nothing', async () => {
    const t = JSON.parse(JSON.stringify(report));
    t.model_attestations[0].compose_manager_attestation.actions.push({ action: 'compose_up', commit: 'cd'.repeat(20), services: ['model-vllm-evil'] });
    const r = await verifyNearReport(t, { ...base, engineBlocks: [] });
    expect(check(r, 'code').status).toBe('fail');
    expect(r.identity?.engines ?? []).not.toContainEqual(expect.objectContaining({ service: 'model-vllm-evil' }));
  });

  it.skipIf(!fs.existsSync(raw))('reads pinned engine images from a real measured compose file', () => {
    const d = JSON.parse(fs.readFileSync(raw, 'utf8'));
    const compose = JSON.parse(d.model_attestations[0].info.tcb_info.app_compose).docker_compose_file as string;
    const es = enginesInCompose(compose);
    expect(es.length).toBeGreaterThan(0);
    expect(es.every((e) => e.kind === 'vLLM')).toBe(true);
    expect(es.some((e) => e.digest && /^sha256:[0-9a-f]{64}$/.test(e.digest))).toBe(true);
    expect(es.find((e) => /proxy/.test(e.image!))).toBeUndefined(); // the proxy sidecar is not the engine
    const blocked = engineCheck(es, [{ digest: es.find((e) => e.digest)!.digest!, reason: 'test', since: '2026-12-19' }]);
    expect(blocked.status).toBe('fail');
  });

  it('classifies images and services, and ignores helpers', () => {
    expect(kindOfImage('docker.io/nearaidev/vllm@sha256:' + '0'.repeat(64))).toBe('vLLM');
    expect(kindOfImage('lmsysorg/sglang:v0.5.2')).toBe('SGLang');
    expect(kindOfImage('nearaidev/vllm-proxy-rs@sha256:' + '0'.repeat(64))).toBeUndefined();
    expect(kindOfImage('ghcr.io/r0computer/r0-llama-server@sha256:' + '0'.repeat(64))).toBe('llama.cpp');
    expect(kindOfImage('someone/llm-ui')).toBeUndefined();
    expect(kindOfService('model-sg-flux2-klein-4b-tp1')).toBe('SGLang');
    expect(kindOfService('proxy-glm53')).toBeUndefined();
    expect(enginesInCompose('services:\n  a:\n    image: ${ENGINE_IMAGE}\n  b:\n    image: "lmsysorg/sglang:v0.5"\n')).toEqual([{ kind: 'SGLang', source: 'compose', image: 'lmsysorg/sglang:v0.5', digest: undefined }]);
    // later deploys of the same service replace earlier ones; other actions are ignored
    const log = enginesInDeployLog([
      { action: 'compose_up', commit: 'a'.repeat(40), services: ['model-sg-x'] },
      { action: 'compose_down', commit: 'c'.repeat(40), services: ['model-sg-x'] },
      { action: 'compose_up', commit: 'b'.repeat(40), services: ['model-sg-x', 'proxy-x'] },
    ]);
    expect(log).toEqual([{ kind: 'SGLang', source: 'deploy-log', service: 'model-sg-x', commit: 'b'.repeat(40), fileSha256: undefined }]);
  });

  it('a served list can only add valid blocks; malformed entries are dropped, never turned into an allow', () => {
    const p = parseBlocks({ blocks: [
      { digest: 'ab'.repeat(32), reason: 'r', since: 's' },
      { commit: 'not-hex', reason: 'r', since: 's' },
      { kind: 'vLLM', reason: 'kind alone is too broad', since: 's' },
      { allow: true, digest: 'cd'.repeat(32) },
      { fileSha256: 'ef'.repeat(32), kind: 'Nope', reason: 'r', since: 's' },
      'junk', null,
    ] });
    expect(p).toEqual([{ digest: 'sha256:' + 'ab'.repeat(32), reason: 'r', since: 's' }]);
    expect(parseBlocks('x')).toEqual([]);
    expect(parseBlocks(Array.from({ length: 900 }, () => ({ digest: 'ab'.repeat(32), reason: 'r', since: 's' })))).toHaveLength(500);
    expect(engineCheck([], [])).toMatchObject({ status: 'skip' });
    expect(BUILTIN_BLOCKS.length).toBe(0);
  });
  it('blocks in the public key log stay in force until a logged unblock, even if the served list drops them', () => {
    const a: EngineBlock = { reason: 'RCE advisory', since: '2026-11-09', commit: 'ab'.repeat(20), kind: 'vLLM' };
    const b: EngineBlock = { digest: 'sha256:' + 'cd'.repeat(32), reason: 'second', since: '2026-12-01' };
    expect(blockValue(a)).toBe(JSON.stringify({ kind: 'vLLM', commit: 'ab'.repeat(20), reason: 'RCE advisory', since: '2026-11-09' }));
    const e = (kind: string, x: EngineBlock | string) => ({ kind, value: typeof x === 'string' ? x : blockValue(x) });
    expect(loggedBlocks([e('engine-block', a), e('engine-block', b), e('ohttp-key', 'ff')])).toEqual([a, b]);
    expect(loggedBlocks([e('engine-block', a), e('engine-block', b), e('engine-unblock', a)])).toEqual([b]);
    expect(loggedBlocks([e('engine-block', '{not json'), e('engine-block', JSON.stringify({ reason: 'no target', since: 'x' }))])).toEqual([]);
    // served list drops `a` without an unblock: still applied, and the check says so
    const m = mergeBlocks([b], [a, b])!;
    expect(m.map(blockValue).sort()).toEqual([a, b].map(blockValue).sort());
    expect(m.note).toMatch(/left out 1 block its public key log still has; applied anyway/);
    const eng: Engine = { kind: 'vLLM', source: 'deploy-log', service: 'vllm', commit: 'ab'.repeat(20) };
    const c = engineCheck([eng], m);
    expect(c.status).toBe('fail');
    expect(engineCheck([{ ...eng, commit: 'ee'.repeat(20) }], mergeBlocks([a, b], [a, b])).detail).toMatch(/block list matches r0's public key log \(2\)/);
    expect(mergeBlocks(undefined, [a])!.note).toMatch(/could not be loaded; 1 block from its public key log applied/);
    expect(mergeBlocks([a, b], [a])!.note).toMatch(/1 block not yet in the key log/);
    const unchecked = mergeBlocks([a], undefined)!;
    expect([...unchecked]).toEqual([a]);
    expect(unchecked.note).toMatch(/key log could not be checked/);
    expect(mergeBlocks(undefined, undefined)).toBeUndefined();
    expect(mergeBlocks([b], [a], true)!.note).toMatch(/as last checked on this device/);
  });

  // NIGHT-1ai: the service list of NEAR AI's shared machine on 2026-12-28 (one enclave, eleven model servers).
  const shared: Engine[] = ['model-vllm-whisper-large-v3-tp1', 'model-vllm-qwen3vl-30b-a3b-fp8-tp1', 'model-vllm-qwen3-reranker-0', 'model-vllm-qwen3-embedding-0',
    'model-vllm-glm53-a-prefill0', 'model-vllm-glm53-a-decode0', 'model-sg-qwen38-27b-fp8-tp1-coloc', 'model-sg-qwen36-35b-a3b-fp8-tp1-r1',
    'model-sg-glm53-w4afp8-tp2-r2', 'model-sg-glm53-w4afp8-tp2-r1', 'model-sg-flux2-klein-4b-tp1']
    .map((service) => ({ kind: service.includes('-sg-') ? 'SGLang' : 'vLLM', source: 'deploy-log', service, commit: 'cfe77767eb'.padEnd(40, '0') } as Engine));
  it('NIGHT-1ai: names the engine that serves the model on a shared machine, and never guesses', () => {
    expect(engineForModel(shared, 'Qwen/Qwen3.6-35B-A3B-FP8')?.service).toBe('model-sg-qwen36-35b-a3b-fp8-tp1-r1');
    expect(engineForModel(shared, 'Qwen/Qwen3.8-27B')?.service).toBe('model-sg-qwen38-27b-fp8-tp1-coloc');
    expect(engineForModel(shared, 'Qwen/Qwen3-VL-30B-A3B-Instruct')?.service).toBe('model-vllm-qwen3vl-30b-a3b-fp8-tp1');
    expect(engineForModel([{ kind: 'vLLM', source: 'deploy-log', service: 'model-vllm-kimi-k3' } as Engine], 'moonshotai/kimi-k3.1-pro')?.service).toBe('model-vllm-kimi-k3');
    expect(engineForModel(shared, 'deepseek-ai/DeepSeek-V4.1-Flash-1214')).toBeUndefined(); // dsv41: no clear match, nothing named
    expect(engineForModel(shared.filter((e) => /glm53-w4/.test(e.service!)), 'zai-org/GLM-5.3-FP8')).toBeUndefined(); // two equal matches
    expect(engineForModel(shared, undefined)).toBeUndefined();
    const c = engineCheck(shared, [], 'x', 'Qwen/Qwen3.6-35B-A3B-FP8');
    expect(c.status).toBe('pass');
    expect(c.detail).toBe('SGLang (model-sg-qwen36-35b-a3b-fp8-tp1-r1, deploy cfe77767eb) for this model, next to 10 other model servers on the same machine');
    expect(engineCheck(shared.slice(7, 8), [], 'x', 'Qwen/Qwen3.6-35B-A3B-FP8').detail).toBe('SGLang (model-sg-qwen36-35b-a3b-fp8-tp1-r1, deploy cfe77767eb) for this model');
    expect(engineCheck(shared, [], 'x').detail).toMatch(/ \+8$/); // no model: the list as before
    // a block still fails whichever engine serves the model
    expect(engineCheck(shared, [{ commit: 'cfe77767eb'.padEnd(40, '0'), reason: 't', since: '2026-12-28' }], 'x', 'Qwen/Qwen3.6-35B-A3B-FP8').status).toBe('fail');
  });
});
