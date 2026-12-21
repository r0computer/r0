// X3-home: the home page of api.r0.computer. The web server hands out only index.html and /assets/, so the fonts and the
// icon go there too. No third-party code besides the fonts, whose licence is copied beside them.
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname, app = path.join(here, '../app/public');

export default defineConfig({
  root: here,
  publicDir: false,
  build: { target: 'es2022', sourcemap: false, outDir: process.env.R0_APIHOME_OUT || 'dist', emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
  plugins: [{
    name: 'r0-apihome-static', apply: 'build',
    generateBundle(_o, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === 'chunk') for (const id of Object.keys(f.modules)) if (id.includes('node_modules')) this.error('third-party code in the API home page: ' + id);
        if (f.type === 'asset' && f.fileName.endsWith('.css')) f.source = String(f.source).replaceAll('url(/fonts/', 'url(/assets/fonts/');
      }
    },
    writeBundle(o) {
      const to = path.join(o.dir!, 'assets/fonts');
      fs.mkdirSync(to, { recursive: true });
      for (const f of ['plex-sans-400.woff2', 'plex-sans-500.woff2', 'plex-mono-400.woff2', ...fs.readdirSync(path.join(app, 'fonts')).filter((x) => !x.endsWith('.woff2'))]) fs.copyFileSync(path.join(app, 'fonts', f), path.join(to, f));
      fs.copyFileSync(path.join(app, 'icons/icon.svg'), path.join(o.dir!, 'assets/favicon.svg'));
    },
  }],
});
