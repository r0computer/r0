// NIGHT-4k: the SDK's browser file (what Vite, webpack and other bundlers pick from the npm package) holds only the
// parts of viem it uses. Modules loaded with import() are kept whole by bundlers, so viem and x402 are never loaded
// that way in the SDK: payDeps.ts / sigDeps.ts hold named imports instead.
import { describe, it, expect } from 'vitest';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const src = path.join(__dirname, '../src');
const noNode = { name: 'no-node', setup(b: any) { b.onResolve({ filter: /^node:/ }, (a: any) => ({ path: a.path, namespace: 'no-node' })); b.onLoad({ filter: /.*/, namespace: 'no-node' }, () => ({ contents: 'module.exports = {}', loader: 'js' })); } };

describe('NIGHT-4k browser file size', () => {
  it('loads no viem or x402 module with import() in the SDK sources', () => {
    for (const f of fs.readdirSync(src).filter((f) => f.endsWith('.ts'))) {
      const bad = fs.readFileSync(path.join(src, f), 'utf8').replace(/^\s*\/\/.*$/gm, '').match(/import\(\s*'(viem|@x402)[^']*'\s*\)/g) ?? [];
      // r0.ts and demoAgent.ts only run in Node (the command line, the example agent).
      if (f === 'r0.ts' || f === 'demoAgent.ts') continue;
      expect(bad, f).toEqual([]);
    }
  });

  it('leaves out word lists, other chains and unused viem code', async () => {
    const r = await build({ metafile: true, write: false, entryPoints: [path.join(src, 'browser.ts')], outfile: '/tmp/r0-night4k.mjs', bundle: true, format: 'esm',
      platform: 'browser', target: 'es2022', minify: true, plugins: [noNode], logLevel: 'error', define: { __R0_BROWSER__: 'true' } }); // as scripts/bundle-node.mjs --browser
    const out = Object.values(r.metafile!.outputs).find((o) => o.entryPoint)!;
    const names = Object.keys(out.inputs).filter((k) => out.inputs[k].bytesInOutput > 0);
    expect(names.filter((k) => /bip39\/esm\/wordlists\/(?!english)/.test(k))).toEqual([]);
    expect(names.filter((k) => /viem\/_esm\/chains\/definitions\//.test(k)).map((k) => path.basename(k)).sort()).toEqual(['base.js', 'baseSepolia.js']);
    let viem = 0;
    for (const k of names) if (k.includes('node_modules/viem/')) viem += out.inputs[k].bytesInOutput;
    expect(viem).toBeLessThan(450_000); // 835 KB before
    expect(out.bytes).toBeLessThan(2_800_000); // 3.45 MB before
  }, 120_000);
});
