// Bundles a Node entry point. npm packages stay external (loaded from node_modules at run time), except r0's own
// @r0computer/* packages, which are bundled in.
// Usage: node scripts/bundle-node.mjs <entry.ts> <out.mjs> [--all]
// --browser: one minified file for web pages; Node modules are left out (the code that uses them does not run there).
// --all: bundle npm packages too, for files people download and run alone (the command line).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
const [entry, outfile] = process.argv.slice(2);
const browser = process.argv.includes('--browser');
const all = browser || process.argv.includes('--all');
const root = new URL('..', import.meta.url).pathname;
// r0's own packages (@r0computer/*) are bundled in, so the gateway runs without them in its node_modules; their bare
// imports of other npm packages (e.g. @noble/curves) stay external like every other npm import.
const forks = {
  name: 'r0-packages',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (a) => {
      if (a.path.startsWith('@r0computer/')) return undefined;
      if (!all) return { path: a.path, external: true };
      return undefined;
    });
  },
};
const noNode = { name: 'no-node', setup(b) { b.onResolve({ filter: /^node:/ }, (a) => ({ path: a.path, namespace: 'no-node' })); b.onLoad({ filter: /.*/, namespace: 'no-node' }, () => ({ contents: 'module.exports = {}', loader: 'js' })); } };
const res = await build({ metafile: all, entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', plugins: [...(browser ? [noNode] : []), forks],
  // REVIEW-B: __R0_BROWSER__ drops Node-only extras from the web file (Shielded's word lists, about 400 KB)
  ...(browser ? { platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof', define: { __R0_BROWSER__: 'true' } } : all ? { banner: { js: "import { createRequire as __r0cr } from 'node:module'; const require = __r0cr(import.meta.url);" } } : {}) });

// --all ships third-party code inside one file: write every bundled package's licence next to it
// (<out>.LICENSES.txt), and refuse licences outside MIT / Apache-2.0 / BSD / ISC / MPL-2.0.
if (all) {
  const { collectLicences } = await import('./licenses.mjs');
  const l = collectLicences(Object.keys(res.metafile.inputs), root, `Third-party software bundled in ${path.basename(outfile)}`);
  if (l.bad.length) { console.error('licence check failed:\n  ' + l.bad.join('\n  ')); process.exit(1); }
  if (l.noFile.length) console.warn('note: no LICENSE file in ' + l.noFile.join(', ') + ' (licence from package.json/README)');
  fs.writeFileSync(outfile + '.LICENSES.txt', l.text);
}
