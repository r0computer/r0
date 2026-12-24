// Builds r0 code into one file. Release: @r0computer/sdk stays an npm dependency. --dev: the SDK built in this repo
// (dist/sdk/node.mjs) is bundled in, for live tests before the package is published.
// Usage: node packages/code/build.mjs <out.mjs> [--dev]
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const out = process.argv[2] ?? 'dist/code/r0-code.mjs';
const dev = process.argv.includes('--dev');
const here = path.dirname(fileURLToPath(import.meta.url)); // also on Windows
await build({ entryPoints: [path.join(here, 'src/main.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  banner: { js: '#!/usr/bin/env node' },
  ...(dev ? { alias: { '@r0computer/sdk': path.resolve(here, '../../dist/sdk/node.mjs') }, external: [] } : { external: ['@r0computer/sdk'] }) });
