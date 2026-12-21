// Forks under ~/work/forks are linked from outside the repo, so their own bare imports (another fork, @noble/*)
// are resolved as if imported from packages/attest (same rule as the app's Vite config and scripts/bundle-node.mjs).
import { defineConfig } from 'vitest/config';
import path from 'node:path';

const from = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'packages/attest/src/index.ts');

export default defineConfig({
  plugins: [{
    name: 'r0-fork-deps',
    enforce: 'pre',
    async resolveId(this: any, source: string, importer?: string) {
      if (!importer || !/[\\/]forks[\\/]r0-/.test(importer) || source.startsWith('.') || source.startsWith('/')) return null;
      return this.resolve(source, from, { skipSelf: true });
    },
  }],
  // Test files make folders under os.tmpdir(); each run gets its own TMPDIR, removed at the end (tests/tmpdir.ts).
  test: { globalSetup: ['tests/tmpdir.ts'], maxWorkers: 4, server: { deps: { inline: [/[\\/]forks[\\/]r0-/] } } },
});
