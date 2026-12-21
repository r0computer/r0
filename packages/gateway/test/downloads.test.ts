import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { logDownloads, downloadHashes } from '../src/downloads.ts';

describe('downloads in the key log (item 99)', () => {
  it('logs the SHA-256 of the command line and relay files next to the gateway bundle, once', () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'r0dist-'));
    fs.mkdirSync(path.join(dist, 'cli')); fs.writeFileSync(path.join(dist, 'cli', 'r0.mjs'), 'cli');
    expect(downloadHashes(dist)).toEqual([{ name: 'r0.mjs', what: 'command line', sha256: createHash('sha256').update('cli').digest('hex') }]);
    fs.mkdirSync(path.join(dist, 'relay')); fs.writeFileSync(path.join(dist, 'relay', 'r0-relay.mjs'), 'relay');
    const seen = new Set<string>(), added: string[] = [];
    const add = (_k: 'download', v: string, n?: string) => (seen.has(v) ? false : (seen.add(v), added.push(`${v.slice(0, 8)} ${n}`), true));
    expect(logDownloads(dist, add)).toBe(2);
    expect(logDownloads(dist, add)).toBe(0);
    expect(added[1]).toMatch(/r0-relay\.mjs \(relay\)$/);
    // review 105a: the note names the source commit (and ignores anything that is not one)
    fs.writeFileSync(path.join(dist, 'cli', 'r0.mjs'), 'cli 2');
    expect(logDownloads(dist, add, 'abcdef0123456789abcdef0123456789abcdef01')).toBe(1);
    expect(added[2]).toMatch(/r0\.mjs \(command line, commit abcdef012345\)$/);
    fs.writeFileSync(path.join(dist, 'cli', 'r0.mjs'), 'cli 3');
    expect(logDownloads(dist, add, 'not a commit; rm -rf')).toBe(1);
    expect(added[3]).toMatch(/r0\.mjs \(command line\)$/);
    fs.writeFileSync(path.join(dist, 'cli', 'r0.mjs'), 'cli 4');
    expect(logDownloads(dist, add, 'abcdef0123456789', true)).toBe(1);
    expect(added[4]).toMatch(/commit abcdef012345 with uncommitted changes\)$/);
    // the npm package's Node file, so an installed copy can be checked as well
    fs.mkdirSync(path.join(dist, 'sdk')); fs.writeFileSync(path.join(dist, 'sdk', 'node.mjs'), 'sdk');
    expect(logDownloads(dist, add)).toBe(1);
    expect(added[5]).toMatch(/ node\.mjs \(npm package @r0computer\/sdk, client for Node\.js\)$/);
  });
});
