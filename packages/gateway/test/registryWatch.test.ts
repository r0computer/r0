// REG-amd: the registry watcher uses the shared full check it is given, and says why a model was not recorded.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { RegistryWatch } from '../src/registryWatch.ts';

const model = (id: string, provider = 'near-ai') => ({ id, name: id, provider, credits: 1, context: 1, maxOutput: 1 });
afterEach(() => vi.restoreAllMocks());

describe('registry watcher', () => {
  it('checks every NEAR model with the given verifier; records only a full pass', async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: any) => { lines.push(String(s)); return true; }) as any);
    const body = new TextEncoder().encode('{}');
    const upstream: any = { name: 'near-ai', mode: 'live', models: () => [model('a/intel'), model('b/amd'), model('chutes/x', 'chutes')], report: async () => ({ status: 200, body, contentType: 'application/json' }) };
    const seen: string[] = [];
    const verify: any = async (b: Uint8Array, nonce: string, id: string) => {
      expect(b).toBe(body); expect(nonce).toMatch(/^[0-9a-f]{64}$/); seen.push(id);
      return { state: id === 'a/intel' ? 'verified' : 'degraded', verifiedAt: 'now', identity: { provider: 'near-ai', measurement: 'aa', quoteHash: 'bb' }, checks: [] };
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-reg-'));
    const w = new RegistryWatch(upstream, () => ({ writable: false, info: {} }) as any, path.join(dir, 'r.json'), verify);
    await w.runOnce();
    const file = path.join(dir, 'r.json'), before = fs.readFileSync(file, 'utf8');
    fs.linkSync(file, path.join(dir, 'old')); // replaced, never written over: half a file would stop the next start
    seen.length = 0; w.entries[0].quoteHash = 'cc'; await w.runOnce();
    expect(fs.readFileSync(path.join(dir, 'old'), 'utf8')).toBe(before);
    expect(fs.readFileSync(file, 'utf8')).toContain('"cc"');
    fs.rmSync(dir, { recursive: true });
    vi.restoreAllMocks();
    expect(seen).toEqual(['a/intel', 'b/amd']);
    expect(w.entries.map((e) => e.model)).toEqual(['a/intel']);
    expect(lines.join('\n')).toMatch(/registry_skip.*b\/amd.*degraded/);
  });
});
