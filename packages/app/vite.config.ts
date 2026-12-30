import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
// @ts-ignore plain ESM helper shared with scripts/bundle-node.mjs
import { collectLicences } from '../../scripts/licenses.mjs';

// third-party-licenses.txt: licence of every package whose code is in the bundle (plus the voice runtime and model,
// which keep their own LICENSE files under /voice/). Refuses licences outside MIT / Apache / BSD / ISC / MPL.
function licences() {
  return {
    name: 'r0-licences',
    apply: 'build' as const,
    generateBundle(this: any, _o: any, bundle: Record<string, any>) {
      const ids = new Set<string>();
      for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const id of Object.keys(c.modules)) ids.add(id);
      const root = path.resolve(import.meta.dirname, '../..');
      let l: any;
      try { l = collectLicences([...ids], root, 'Third-party software in the r0 web app'); } catch (e: any) { console.error('licences:', e.stack); throw e; }
      if (l.bad.length) this.error('licence check failed: ' + l.bad.join(', '));
      // U-scanpdf: the decoders shipped with the PDF reader have licence files of their own
      const wasm = path.join(root, 'node_modules/pdfjs-dist/wasm');
      const own = ['LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG'].map((n) => `${'='.repeat(78)}\npdfjs-dist/wasm/${n}\n${'='.repeat(78)}\n${fs.readFileSync(path.join(wasm, n), 'utf8').trim()}\n`);
      this.emitFile({ type: 'asset', fileName: 'third-party-licenses.txt', source: l.text + '\n' + own.join('\n') });
    },
  };
}

// Writes asset-manifest.json (for the offline service worker) and stamps the SW cache name.
function swManifest() {
  return {
    name: 'r0-sw-manifest',
    apply: 'build' as const,
    writeBundle(opts: any, bundle: Record<string, any>) {
      // TRACK-zk: the proof engine (about 4 MB) loads only on the track page, so it stays out of the precache.
      const track = (f: string) => { const c = bundle[f]; return /(acvm_js_bg|noirc_abi_wasm_bg|main\.worker|thread\.worker)/.test(f) || (c?.type === 'chunk' && Object.keys(c.modules).some((id) => /[\\/]@(aztec[\\/]bb\.js|noir-lang)[\\/]/.test(id))); };
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'sw.js' && !track(f)).map((f) => '/' + f);
      // Self-hosted fonts are copied from public/, not emitted by the bundler; cache them for the offline shell too.
      const fontDir = path.join(opts.dir, 'fonts');
      if (fs.existsSync(fontDir)) files.push(...fs.readdirSync(fontDir).filter((f) => f.endsWith('.woff2')).map((f) => '/fonts/' + f));
      fs.writeFileSync(path.join(opts.dir, 'asset-manifest.json'), JSON.stringify(files));
      const sw = path.join(opts.dir, 'sw.js');
      // Cache name from the content of the files it caches (not the clock), so the same source builds byte-identical.
      const h = crypto.createHash('sha256');
      for (const f of [...files].sort()) h.update(f).update(fs.readFileSync(path.join(opts.dir, f.slice(1))));
      fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace('__BUILD__', h.digest('hex').slice(0, 12)));
    },
  };
}

// Voice input assets: r0's WebAssembly runtime and speech model packages (@r0computer/onnxruntime-web and
// @r0computer/whisper-tiny-en), copied as static files under /voice/. They are not in the offline precache (about
// 55 MB); the app downloads them only when the user turns voice on, checks each file's SHA-256 and keeps them in its
// own cache.
function voiceAssets() {
  const here = path.dirname(new URL(import.meta.url).pathname);
  // Package folders as npm installed them (workspaces hoist them to the repo root).
  const pkg = (name: string) => [path.join(here, 'node_modules', name), path.join(here, '../../node_modules', name)].find((d) => fs.existsSync(path.join(d, 'package.json')))
    ?? (() => { throw new Error(`${name} is not installed (npm install)`); })();
  const ort = '@r0computer/onnxruntime-web', whisper = '@r0computer/whisper-tiny-en';
  const files: [string, string, string][] = [
    [ort, 'dist/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.js'], // .js: see build note below
    [ort, 'dist/ort-wasm-simd-threaded.wasm', 'ort/ort-wasm-simd-threaded.wasm'],
    [ort, 'LICENSE', 'ort/LICENSE'],
    [ort, 'ThirdPartyNotices.txt', 'ort/ThirdPartyNotices.txt'],
    [whisper, 'encoder_model_quantized.onnx', 'whisper-tiny-en/encoder_model_quantized.onnx'],
    [whisper, 'decoder_model_quantized.onnx', 'whisper-tiny-en/decoder_model_quantized.onnx'],
    [whisper, 'vocab.json', 'whisper-tiny-en/vocab.json'],
    [whisper, 'LICENSE', 'whisper-tiny-en/LICENSE'],
  ];
  return {
    name: 'r0-voice-assets',
    apply: 'build' as const,
    writeBundle(opts: any) {
      if (process.env.R0_NO_VOICE === '1') return;
      for (const [name, from, to] of files) {
        const dst = path.join(opts.dir, 'voice', to);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.join(pkg(name), from), dst);
      }
    },
  };
}

// TRACK-zk: the prover's WebAssembly, taken out of the pinned npm package (where it is inlined as a data: URL) and
// served as /track/bb/barretenberg.gzbin; its SHA-256 is pinned in src/lib/trackPins.ts. The circuit, keys and
// lists live in public/track/. None of it is in the offline precache: only the track page loads it.
function trackAssets() {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const src = ['node_modules', '../../node_modules'].map((d) => path.join(here, d, '@aztec/bb.js/dest/browser/barretenberg_wasm/fetch_code/browser/barretenberg.js')).find((f) => fs.existsSync(f));
  return {
    name: 'r0-track-assets',
    apply: 'build' as const,
    writeBundle(opts: any) {
      if (!src) throw new Error('@aztec/bb.js is not installed (npm install)');
      const js = fs.readFileSync(src, 'utf8');
      const m = /"data:application\/gzip;base64,([A-Za-z0-9+/=]+)"/.exec(js);
      if (!m) throw new Error('track: the prover WebAssembly was not found in its package');
      const dst = path.join(opts.dir, 'track/bb/barretenberg.gzbin');
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, Buffer.from(m[1], 'base64'));
    },
  };
}

const sri = (b: string | Uint8Array) => 'sha384-' + crypto.createHash('sha384').update(b).digest('base64');

// Subresource integrity: integrity="sha384-..." on the entry script and stylesheet, plus an import map that pins the
// hash of every JavaScript chunk, so lazily loaded chunks (PDF reader, voice, second-provider verifier) are checked by
// the browser too. Computed from the files as written to disk (the bundler still rewrites chunks late). The import
// map is inline, so its own hash goes into the CSP script-src.
function addIntegrity(dir: string) {
  const file = path.join(dir, 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const disk = (f: string) => { const p = path.join(dir, f); return fs.existsSync(p) ? fs.readFileSync(p) : undefined; };
  html = html.replace(/<(script|link)([^>]*?)(src|href)="\/([^"]+)"([^>]*)>/g, (m, tag, a, attr, f, b) => {
    const c = /\.(js|css)$/.test(f) && !/integrity=/.test(m) ? disk(f) : undefined;
    if (!c) return m;
    return `<${tag}${a}${attr}="/${f}"${b.replace(/\s*\/$/, '')} integrity="${sri(c)}"${/crossorigin/.test(m) ? '' : ' crossorigin'}>`;
  });
  const map: Record<string, string> = {};
  for (const f of fs.readdirSync(path.join(dir, 'assets')).sort()) if (f.endsWith('.js')) map['/assets/' + f] = sri(fs.readFileSync(path.join(dir, 'assets', f)));
  const im = JSON.stringify({ integrity: map });
  const imHash = "'sha256-" + crypto.createHash('sha256').update(im).digest('base64') + "'";
  html = html.replace("script-src 'self'", `script-src 'self' ${imHash}`);
  // After the CSP meta (which must govern it) and well after <meta charset> (first 1024 bytes).
  html = html.replace('<link rel="manifest"', `<script type="importmap">${im}</script>\n  <link rel="manifest"`);
  fs.writeFileSync(file, html);
}

// Test stack only (vite preview): serve hashed assets the way production does (no 'no-cache' revalidation, strong
// cache). WebKit checks import-map integrity against the empty body of a 304 answer to a revalidation and refuses the
// chunk; production never sends 'no-cache' for assets, so this keeps that preview-only failure out of the tests.
function previewAssetCache() {
  return {
    name: 'r0-preview-asset-cache',
    configurePreviewServer(server: any) {
      const dir = path.resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((req: any, res: any, next: any) => {
        const m = /^\/assets\/([\w.-]+\.(js|css))$/.exec((req.url ?? '').split('?')[0]);
        const f = m && path.join(dir, 'assets', m[1]);
        if (!f || !fs.existsSync(f)) return next();
        const body = fs.readFileSync(f);
        res.writeHead(200, { 'Content-Type': m[2] === 'css' ? 'text/css' : 'text/javascript', 'Content-Length': body.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
        res.end(req.method === 'HEAD' ? undefined : body);
      });
    },
  };
}

// Build manifest: SHA-256 of every file the app serves, the source commit and one root hash over the list.
// The "Verify this app" screen re-hashes what this browser loaded and compares; deploy publishes the root hash.
function buildManifest() {
  let dir = '', root = '';
  return {
    name: 'r0-build-manifest',
    apply: 'build' as const,
    configResolved(c: any) { root = c.root; dir = c.build.outDir.startsWith('/') ? c.build.outDir : path.join(c.root, c.build.outDir); },
    closeBundle() {
      addIntegrity(dir); // first: index.html changes, then everything is hashed
      const files: Record<string, string> = {};
      const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const rel = '/' + path.relative(dir, p); if (rel !== '/build-manifest.json') files[rel] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } } };
      walk(dir);
      const sorted = Object.keys(files).sort();
      const lines = sorted.map((f) => `${files[f]}  ${f}\n`).join('');
      let commit = process.env.R0_COMMIT ?? '';
      let dirty = false;
      try { commit ||= execSync('git rev-parse HEAD', { cwd: root }).toString().trim(); dirty = execSync('git status --porcelain', { cwd: root }).toString().trim() !== ''; } catch { /* not a git checkout */ }
      const manifest = { format: 'r0-build-manifest/v1', commit, dirty, root: crypto.createHash('sha256').update(lines).digest('hex'), files: Object.fromEntries(sorted.map((f) => [f, files[f]])) };
      fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
    },
  };
}

// Mobile (Capacitor) build: assets are bundled, API is remote, so allow its origin in the CSP.
// PHALA-relay: a build that offers the enclave relay allows exactly that one origin more (VITE_R0_ENCLAVE_RELAY).
export function cspOrigins(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const k of ['VITE_R0_API', 'VITE_R0_ENCLAVE_RELAY']) {
    const v = env[k];
    if (!v) continue;
    const u = new URL(v);
    if (k === 'VITE_R0_ENCLAVE_RELAY' && (u.origin !== v.replace(/\/+$/, '') || (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)))) throw new Error('VITE_R0_ENCLAVE_RELAY must be a bare https origin');
    // PHALA-relay2: Phala's gateway opens the connection; a relay address of r0's own could see addresses
    if (k === 'VITE_R0_ENCLAVE_RELAY' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.phala\.network$/.test(u.hostname)) throw new Error('VITE_R0_ENCLAVE_RELAY must be a Phala gateway address under phala.network');
    out.push(u.origin);
    // REVIEW-D: the relay check compares r0's answers from Base with this public node (only in builds with the relay)
    if (k === 'VITE_R0_ENCLAVE_RELAY') out.push('https://mainnet.base.org');
  }
  return out;
}
function apiCsp() {
  const extra = cspOrigins(process.env);
  return {
    name: 'r0-api-csp',
    transformIndexHtml(html: string) {
      if (!extra.length) return html;
      return html.replace("connect-src 'self'", `connect-src 'self' ${extra.join(' ')}`);
    },
  };
}

export default defineConfig({
  // APP-look preview: a second build under a path of its own (R0_PREVIEW_BASE=/_x/); the normal build is at /
  base: process.env.R0_PREVIEW_BASE || '/',
  plugins: [preact(), licences(), swManifest(), apiCsp(), voiceAssets(), trackAssets(), buildManifest(), previewAssetCache()],
  build: {
    target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 2000, outDir: process.env.R0_OUT_DIR || 'dist', emptyOutDir: true,
    // The production web server sends .mjs as application/octet-stream, which browsers refuse for module scripts
    // and workers (this broke the PDF reader). Emit every script asset as .js; deploy.sh refuses any .mjs.
    rollupOptions: { output: { assetFileNames: (a: any) => (/\.mjs$/.test(a.names?.[0] ?? a.name ?? '') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]') } },
  },
  // U-tokenworker: the token worker is an ES module from the same build (assets/tokenWorker-[hash].js)
  worker: { format: 'es' },
  define: { global: 'globalThis' },
  resolve: {
    alias: [
      { find: 'buffer', replacement: 'buffer/' },
      // TRACK-zk: see src/shims/
      { find: /^pako$/, replacement: path.join(import.meta.dirname, 'src/shims/pako.ts') },
      { find: /^\.\/barretenberg(-threads)?\.js$/, replacement: path.join(import.meta.dirname, 'src/shims/bbInlineWasm.ts') },
    ],
  },
  server: { proxy: { '/api': { target: process.env.R0_GW ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') } } },
  preview: { proxy: { '/api': { target: process.env.R0_GW ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') } } },
});
