import { describe, it, expect } from 'vitest';
import { parseVersion, engineVersion, affects, engineAdvisoryCheck, engineAdvisoryLines, ENGINE_ADVISORIES } from '../src/engineAdvisories.ts';
import type { Engine } from '../src/enginePolicy.ts';

const img = (image: string, kind: Engine['kind'] = 'SGLang'): Engine => ({ kind, source: 'compose', image });

describe('engine advisories (item 134)', () => {
  it('parses versions, post releases included', () => {
    expect(parseVersion('v0.5.10.post1')).toEqual([0, 5, 10, 0, 1]);
    expect(parseVersion('0.10.1.1')).toEqual([0, 10, 1, 1, 0]);
    expect(parseVersion('latest')).toBeUndefined();
    expect(parseVersion('0.5.10rc1')).toBeUndefined();
  });
  it('reads the version from an image tag only', () => {
    expect(engineVersion(img('lmsysorg/sglang:v0.5.9-cu126'))).toBe('0.5.9');
    expect(engineVersion(img('registry:5000/vllm/vllm-openai:v0.11.0'))).toBe('0.11.0');
    expect(engineVersion(img('vllm/vllm-openai:v0.10.1.1@sha256:' + 'a'.repeat(64)))).toBe('0.10.1.1');
    expect(engineVersion(img('registry:5000/sglang'))).toBeUndefined();
    expect(engineVersion(img('lmsysorg/sglang:latest'))).toBeUndefined();
    expect(engineVersion(img('lmsysorg/sglang@sha256:' + 'b'.repeat(64)))).toBeUndefined();
    expect(engineVersion({ kind: 'SGLang', source: 'deploy-log', service: 'model-sg-x', commit: 'c'.repeat(40) })).toBeUndefined();
  });
  it('applies fixed and last-affected ranges', () => {
    const fixed = ENGINE_ADVISORIES.find((a) => a.cve === 'CVE-2026-3059')!;
    expect(affects(fixed, 'SGLang', '0.5.9')).toBe(true);
    expect(affects(fixed, 'SGLang', '0.5.10')).toBe(false);
    expect(affects(fixed, 'vLLM', '0.5.9')).toBe(false);
    const open = ENGINE_ADVISORIES.find((a) => a.cve === 'CVE-2026-7301')!;
    expect(affects(open, 'SGLang', '0.5.4')).toBe(false);
    expect(affects(open, 'SGLang', '0.5.12')).toBe(true);
    expect(affects(open, 'SGLang', '0.5.13')).toBe(false);
    const post = ENGINE_ADVISORIES.find((a) => a.cve === 'CVE-2025-9141')!;
    expect(affects(post, 'vLLM', '0.10.1')).toBe(true);
    expect(affects(post, 'vLLM', '0.10.1.1')).toBe(false);
  });
  it('warns on an affected stated version, skips honestly without one, never fails', () => {
    const w = engineAdvisoryCheck([img('lmsysorg/sglang:v0.5.9')]);
    expect(w.status).toBe('warn');
    expect(w.detail).toMatch(/CVE-2026-3059/);
    const s = engineAdvisoryCheck([{ kind: 'vLLM', source: 'deploy-log', service: 'model-vllm-a', commit: 'c'.repeat(40) }]);
    expect(s.status).toBe('skip');
    expect(s.detail).toMatch(/names vLLM but not its version/);
    const p = engineAdvisoryCheck([img('vllm/vllm-openai:v0.40.0', 'vLLM'), { kind: 'SGLang', source: 'deploy-log', service: 'model-sg-a' }]);
    expect(p.status).toBe('skip'); // review 137: never green on a label the operator chose
    expect(p.detail).toMatch(/vLLM 0.40.0: no tracked advisory with a fix applies/);
    expect(p.detail).toMatch(/1 engine without a binding version not judged/);
    expect(p.detail).toMatch(/labels the operator chose, not verified/);
    expect(engineAdvisoryCheck([]).status).toBe('skip');
  });
  it('review 137: a tag next to a digest is not binding, no-fix rows do not clear newer versions, hits stay with their engine', () => {
    const d = engineAdvisoryCheck([{ kind: 'SGLang', source: 'compose', image: 'lmsysorg/sglang:v0.99.0@sha256:' + 'a'.repeat(64), digest: 'sha256:' + 'a'.repeat(64) }]);
    expect(d.status).toBe('skip');
    expect(d.detail).toMatch(/tag next to a digest is not binding/);
    const n = engineAdvisoryCheck([img('lmsysorg/sglang:v0.5.13')]);
    expect(n.status).toBe('skip');
    expect(n.detail).toMatch(/CVE-2026-7304.*no fix, so newer versions are not cleared/);
    const two = engineAdvisoryCheck([img('lmsysorg/sglang:v0.5.12'), img('vllm/vllm-openai:v0.31.0', 'vLLM')]);
    expect(two.status).toBe('warn');
    expect(two.detail).toMatch(/SGLang 0.5.12: [^;]*CVE-2026-7304/);
    expect(two.detail).toMatch(/vLLM 0.31.0: CVE-2026-115912/);
    expect(two.detail).not.toMatch(/SGLang 0.5.12: [^;]*CVE-2026-115912/);
  });
  it('lists every row for the terminal', () => {
    const lines = engineAdvisoryLines();
    expect(lines.length).toBe(ENGINE_ADVISORIES.length + 1);
    expect(lines.join('\n')).toMatch(/no fix listed/);
  });
});
