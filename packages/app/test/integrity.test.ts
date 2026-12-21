import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { compare, manifestRoot, type BuildManifest } from '../src/lib/integrity.ts';

const files = { '/index.html': 'aa'.repeat(32), '/assets/index-x.js': 'bb'.repeat(32), '/assets/pdf-y.js': 'cc'.repeat(32), '/sw.js': 'dd'.repeat(32) };

describe('Verify this app', () => {
  it('root hash equals sha256 of sha256sum-style lines (so `sha256sum` can recompute it)', async () => {
    const lines = Object.keys(files).sort().map((f) => `${(files as any)[f]}  ${f}\n`).join('');
    expect(await manifestRoot(files)).toBe(createHash('sha256').update(lines).digest('hex'));
  });
  it('passes when loaded files match and every chunk is pinned', async () => {
    const m: BuildManifest = { format: 'r0-build-manifest/v1', commit: 'abc', dirty: false, root: await manifestRoot(files), files };
    const c = await compare(m, { '/index.html': files['/index.html'], '/assets/index-x.js': files['/assets/index-x.js'] }, { '/assets/index-x.js': 'sha384-1', '/assets/pdf-y.js': 'sha384-2' });
    expect(c.map((x) => `${x.id}:${x.status}`)).toEqual(['root:pass', 'commit:pass', 'files:pass', 'sri:pass']);
  });
  it('fails on a changed file, an unlisted file, a wrong root or an unpinned chunk; warns on a dirty build', async () => {
    const m: BuildManifest = { format: 'r0-build-manifest/v1', commit: 'abc', dirty: true, root: 'ff'.repeat(32), files };
    const c = await compare(m, { '/index.html': '00'.repeat(32), '/assets/evil.js': '11'.repeat(32) }, { '/assets/index-x.js': 'sha384-1' });
    const st = Object.fromEntries(c.map((x) => [x.id, x]));
    expect(st.root.status).toBe('fail');
    expect(st.commit.status).toBe('warn');
    expect(st.files.status).toBe('fail');
    expect(st.files.detail).toMatch(/changed: \/index.html.*not in manifest: \/assets\/evil.js/);
    expect(st.sri.status).toBe('fail');
    expect(st.sri.detail).toBe('/assets/pdf-y.js');
  });
});
