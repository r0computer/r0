import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngineBlocks } from '../src/engineBlocks.ts';
import { loggedBlocks, blockValue } from '../../attest/src/enginePolicy.ts';

describe('engine block list file', () => {
  it('serves only valid blocks, re-reads on change, and serves an empty list when the file is missing or broken', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-blocks-'));
    const f = path.join(dir, 'engine-blocks.json');
    const b = new EngineBlocks(f);
    expect(b.get()).toEqual([]);
    fs.writeFileSync(f, JSON.stringify([{ commit: 'ab'.repeat(20), reason: 'RCE advisory', since: '2026-11-09' }, { reason: 'no target', since: 'x' }]));
    expect(b.get()).toEqual([{ commit: 'ab'.repeat(20), reason: 'RCE advisory', since: '2026-11-09' }]);
    const res: any = await b.routes()['GET /policy/blocks']({} as any);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ v: 1, blocks: [{ commit: 'ab'.repeat(20), reason: 'RCE advisory', since: '2026-11-09' }] });
    fs.writeFileSync(f, '{broken');
    fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
    expect(b.get()).toEqual([]);
  });
  it('logs every block, keeps a block deleted from the file in force, and logs only explicit unblocks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-blocks-log-'));
    const f = path.join(dir, 'engine-blocks.json');
    const entries: { kind: string; value: string; note?: string }[] = [];
    const log = { add: (kind: any, value: string, note?: string) => { const last = entries.filter((e) => e.value === value).at(-1); if (last ? last.kind === kind : kind === 'engine-unblock') return false; entries.push({ kind, value, note }); return true; }, list: () => entries.slice() };
    const b = new EngineBlocks(f);
    b.logTo(log); // no file: nothing
    expect(entries).toEqual([]);
    const a = { commit: 'ab'.repeat(20), reason: 'RCE advisory', since: '2026-11-09' }, c = { digest: 'sha256:' + 'cd'.repeat(32), reason: 'second', since: '2026-12-01' };
    fs.writeFileSync(f, JSON.stringify([a, c]));
    b.logTo(log); b.logTo(log);
    expect(entries.map((e) => e.kind)).toEqual(['engine-block', 'engine-block']);
    // deleted from the file without an unblock: the log still has it in force
    fs.writeFileSync(f, JSON.stringify([c]));
    b.logTo(log);
    expect(loggedBlocks(entries).map(blockValue)).toEqual([a, c].map(blockValue));
    // a broken file logs nothing
    fs.writeFileSync(f, '{broken');
    b.logTo(log);
    expect(entries).toHaveLength(2);
    // explicit unblock
    fs.writeFileSync(f, JSON.stringify({ blocks: [c], unblocked: [a] }));
    b.logTo(log);
    expect(entries.map((e) => e.kind)).toEqual(['engine-block', 'engine-block', 'engine-unblock']);
    expect(loggedBlocks(entries).map(blockValue)).toEqual([blockValue(c)]);
    expect(b.get().map(blockValue)).toEqual([blockValue(c)]);
    // listed under both: stays unblocked (no flip-flop); taken out of "unblocked": logged as blocked again
    fs.writeFileSync(f, JSON.stringify({ blocks: [a, c], unblocked: [a] }));
    b.logTo(log); b.logTo(log);
    expect(entries.map((e) => e.kind)).toEqual(['engine-block', 'engine-block', 'engine-unblock']);
    expect(b.get().map(blockValue)).toEqual([blockValue(c)]);
    fs.writeFileSync(f, JSON.stringify({ blocks: [a, c], unblocked: [] }));
    b.logTo(log);
    expect(entries.map((e) => e.kind)).toEqual(['engine-block', 'engine-block', 'engine-unblock', 'engine-block']);
    expect(loggedBlocks(entries).map(blockValue).sort()).toEqual([a, c].map(blockValue).sort());
  });
});
