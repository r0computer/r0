// NIGHT-54d (2026-12-29): the SDK and the r0 CLI moved to a server, CI job or container whose home cannot be written
// (a user without a home, a read-only file system) failed every call with Node's 'EACCES: permission denied, mkdir'.
// Now one plain error: which file, why, nothing was sent, and the option that names another file.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { creditsFileError, creditsDir, fileStore, CREDITS_FILE_CODE } from '../src/agent.ts';

const failing = (code: string) => ({ ...fs, mkdirSync: () => { throw Object.assign(new Error(`${code}: x`), { code }); } }) as unknown as typeof fs;
describe('NIGHT-54d: a credits file that cannot be written', () => {
  it('names the file, the reason and the options, and keeps the cause', () => {
    for (const [code, why] of [['EACCES', 'this program has no permission there'], ['EPERM', 'this program has no permission there'], ['EROFS', 'the file system is read-only'], ['ENOENT', 'its folder cannot be made there']]) {
      let e: any; try { creditsDir(failing(code), '/srv/app/.r0/sdk-credits.json'); } catch (x) { e = x; }
      expect(e.code).toBe(CREDITS_FILE_CODE);
      expect(e.cause.code).toBe(code);
      expect(e.message).toBe(`r0 cannot write the credits file /srv/app/.r0/sdk-credits.json (${why}), as often in containers and CI jobs. Nothing was sent. Name a credits file in a folder this program can write and that is kept between runs, such as a mounted volume (SDK: creditsFile; r0 CLI: --pool FILE; r0 code: --credits-file FILE). In the SDK, creditsFile: false keeps credits in memory only: unspent ones, also those claimed from a code, are lost when the program ends`);
    }
  });
  it('other errors pass unchanged; the lock and the save map theirs too', () => {
    const other = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    expect(creditsFileError(other, '/f')).toBe(other);
    const ro = { ...fs, existsSync: () => false, openSync: () => { throw Object.assign(new Error('EROFS'), { code: 'EROFS' }); }, writeFileSync: () => { throw Object.assign(new Error('EROFS'), { code: 'EROFS' }); }, rmSync: () => {} } as unknown as typeof fs;
    const st = fileStore('/ro/c.json', ro);
    expect(() => st.lock!(() => 1)).toThrow(/^r0 cannot write the credits file \/ro\/c\.json \(the file system is read-only\)/);
    expect(() => st.save('{}')).toThrow(/^r0 cannot write the credits file \/ro\/c\.json \(the file system is read-only\)/);
  });
});
