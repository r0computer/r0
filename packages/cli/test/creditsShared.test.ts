// Found by the review of 2026-12-21.
import { beforeAll, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { x402Credits, TokenPool } from '../src/agent.ts';
import { API, key, paidGateway } from './paidGateway.ts';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures
let f: typeof fetch, fac: any, payHeaders: string[];
beforeAll(async () => { ({ f, fac, payHeaders } = await paidGateway()); });

describe('one credits file, several clients', () => {
  const dir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-two-')), 'credits.json');
  const settles = () => fac.calls.filter((x: any) => x[0] === 'settle').length;
  const source = (pool: TokenPool, g = f) => x402Credits({ api: API, fetchImpl: g, privateKey: key, pool });
  it('two clients on one file: nothing is lost, nothing is handed out twice', async () => {
    const file = dir(), a = new TokenPool(file, fs), b = new TokenPool(file, fs), n = settles();
    const [x, y] = await Promise.all([source(a).take(1), source(b).take(1)]);
    const packs = settles() - n; expect(packs).toBeGreaterThan(0);
    expect(a.left()).toBe(packs * 100 - 2); expect(b.left()).toBe(a.left());
    const all = [...x, ...y, ...a.take(60)!, ...b.take(30)!]; expect(new Set(all).size).toBe(all.length);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['credits.json']); // no lock or half-written file left
  });
  it('several processes take from one file without a token given twice', async () => {
    const file = dir(); new TokenPool(file, fs).add(Array.from({ length: 200 }, (_, i) => 't' + i));
    const js = path.join(path.dirname(file), 'p.mjs'); const { buildSync } = await import('esbuild');
    buildSync({ stdin: { contents: `import fs from 'node:fs'; import { TokenPool } from ${JSON.stringify(path.resolve('packages/cli/src/agent.ts'))}; const p = new TokenPool(${JSON.stringify(file)}, fs), o = []; for (let i = 0; i < 40; i++) o.push(...p.take(1)); console.log(JSON.stringify(o));`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, outfile: js, logLevel: 'error' });
    const { execFile } = await import('node:child_process');
    const outs = await Promise.all([1, 2, 3, 4].map(() => new Promise<string[]>((ok, no) => execFile('node', [js], (e, o) => (e ? no(e) : ok(JSON.parse(o)))))));
    const got = outs.flat(); expect(got).toHaveLength(160); expect(new Set(got).size).toBe(160); expect(new TokenPool(file, fs).left()).toBe(40);
  });
  it('a damaged file is left as it is', async () => {
    const file = dir(); fs.writeFileSync(file, '{"tokens":["a"'); const p = new TokenPool(file, fs);
    expect(() => p.add(['b'])).toThrow(/left as it is/); expect(fs.readFileSync(file, 'utf8')).toBe('{"tokens":["a"');
  });
  it('a purchase finished by two clients is booked once', async () => {
    const file = dir(), a = new TokenPool(file, fs), b = new TokenPool(file, fs), buy: any = { header: 'h', saved: [], pack: 'p100', credits: 2 };
    a.startBuy(buy); a.endBuy(buy, ['x', 'y']); a.take(2); b.endBuy(buy, ['x', 'y']); expect(b.left()).toBe(0);
  });
});
