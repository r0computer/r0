import { describe, it, expect } from 'vitest';
import { judgeBuild } from '../src/lib/pin.ts';
import { manifestRoot } from '../src/lib/integrity.ts';
import type { KeyLogEntry } from '../../attest/src/tlog.ts';

const files = { '/index.html': 'a'.repeat(64), '/assets/index-x.js': 'b'.repeat(64), '/sw.js': 'c'.repeat(64) };
const entry = (value: string): KeyLogEntry => ({ v: 1, kind: 'app-build', value, at: '2026-12-19T00:00:00Z' });
const cached = { '/': files['/index.html'], '/index.html': files['/index.html'], '/assets/index-x.js': files['/assets/index-x.js'] };
const OLD = 'e'.repeat(64);

describe('app pinning: judging a waiting build', () => {
  it('offers a build whose cached files match its manifest and whose root is logged after the current one', async () => {
    const root = await manifestRoot(files);
    const m = { format: 'r0-build-manifest/v1', commit: 'abc', dirty: false, root, files };
    const w = await judgeBuild(m, cached, { ok: true, entries: [entry(OLD), entry(root)] }, OLD);
    expect(w).toMatchObject({ ok: true, filesOk: true, inLog: true, files: 3, root });
    expect(w.detail).toMatch(/3 files match its manifest; its root is in r0's public key log, after the build you have/);
  });
  it('keeps the current build when the root is not logged, older, the same, the log is unchecked or a witness disagrees', async () => {
    const root = await manifestRoot(files);
    const m = { format: 'r0-build-manifest/v1', commit: 'abc', dirty: false, root, files };
    expect(await judgeBuild(m, cached, { ok: true, entries: [entry(OLD)] }, OLD)).toMatchObject({ ok: false, inLog: false, detail: "its root is not in r0's public key log" });
    expect((await judgeBuild(m, cached, { ok: true, entries: [entry(root), entry(OLD)] }, OLD)).detail).toMatch(/logged before the build you have/);
    expect((await judgeBuild(m, cached, { ok: true, entries: [entry(root)] }, root)).detail).toMatch(/the build you already have/);
    expect((await judgeBuild(m, cached, { ok: false, entries: [entry(root)] }, OLD)).detail).toMatch(/could not be checked/);
    expect((await judgeBuild(m, cached, { ok: true, entries: [entry(OLD), entry(root)], witnessFail: true }, OLD)).ok).toBe(false);
  });
  it('checks the start page itself, and refuses extra, changed or query-string entries', async () => {
    const root = await manifestRoot(files);
    const m = { format: 'r0-build-manifest/v1', commit: 'abc', dirty: false, root, files };
    const log = { ok: true, entries: [entry(OLD), entry(root)] };
    // "/" (what navigations get) differs from the logged index.html, even though /index.html matches
    const evilStart = await judgeBuild(m, { ...cached, '/': 'd'.repeat(64) }, log, OLD);
    expect(evilStart).toMatchObject({ ok: false, filesOk: false });
    expect(evilStart.detail).toMatch(/^\/ differs from its manifest/);
    expect((await judgeBuild(m, { '/index.html': files['/index.html'] }, log, OLD)).detail).toMatch(/start page is missing/);
    expect((await judgeBuild(m, { ...cached, '/extra.js': 'e'.repeat(64) }, log, OLD)).detail).toMatch(/\/extra.js is not in its manifest/);
    expect((await judgeBuild(m, { ...cached, '/assets/index-x.js?v=2': 'b'.repeat(64) }, log, OLD)).detail).toMatch(/is not a plain file/);
    expect((await judgeBuild(m, { ...cached, constructor: 'x' }, log, OLD)).detail).toMatch(/constructor is not in its manifest/);
    expect((await judgeBuild({ ...m, files: { ...files, '/sw.js': 'f'.repeat(64) } }, cached, log, OLD)).detail).toMatch(/does not add up/);
    expect((await judgeBuild(undefined, cached, log)).ok).toBe(false);
  });
});
