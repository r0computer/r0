// X1: the Proof Explorer (proof.r0.computer). Plain TypeScript and SVG, no framework; the only
// third-party code is the hash library of the receipt checker.
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
// @ts-ignore plain ESM helper shared with the app's build
import { collectLicences } from '../../scripts/licenses.mjs';

const here = import.meta.dirname, app = path.join(here, '../app/public');

export default defineConfig({
  root: here,
  publicDir: false,
  build: { target: 'es2022', sourcemap: false, outDir: process.env.R0_PROOF_OUT || 'dist', emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0, rollupOptions: { input: [path.join(here, 'index.html'), path.join(here, 'check/index.html')] } },
  plugins: [{
    name: 'r0-proof-licences', apply: 'build',
    generateBundle(_o, bundle) {
      const ids = new Set<string>();
      for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const id of Object.keys(c.modules)) ids.add(id);
      const l = collectLicences([...ids], path.join(here, '../..'), 'Third-party software in proof.r0.computer');
      if (l.bad.length) this.error('licence check failed: ' + l.bad.join(', '));
      this.emitFile({ type: 'asset', fileName: 'third-party-licenses.txt', source: l.text });
    },
  }, {
    // Same fonts and icon as the app (one copy in the repository).
    name: 'r0-proof-static', apply: 'build',
    writeBundle(o) {
      fs.mkdirSync(path.join(o.dir!, 'fonts'), { recursive: true });
      for (const f of ['plex-sans-400', 'plex-sans-500', 'plex-sans-600', 'plex-mono-400', 'plex-mono-500']) fs.copyFileSync(path.join(app, 'fonts', f + '.woff2'), path.join(o.dir!, 'fonts', f + '.woff2'));
      for (const f of fs.readdirSync(path.join(app, 'fonts')).filter((x) => !x.endsWith('.woff2'))) fs.copyFileSync(path.join(app, 'fonts', f), path.join(o.dir!, 'fonts', f));
      fs.copyFileSync(path.join(app, 'icons/icon.svg'), path.join(o.dir!, 'favicon.svg'));
    },
  }],
});
