// NIGHT-53d: values as developers type or paste them (a key read without .trim(), quotes from a .env file, a hash with
// a space after it, a code pasted with 'R0_CODE=' in front). Each case failed on the old code.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { R0 } from '../src/client.ts';
import { main } from '../src/r0.ts';
import { keyProblem, pastedHash, pastedKey } from '../src/pasted.ts';
import { normalCreditCode } from '../../attest/src/codeCall.ts';
import { normalCode } from '../../gateway/src/creditCodes.ts';
import { normalCode as normalInvite } from '../../gateway/src/shieldedTickets.ts';

const HEX = 'ab'.repeat(32);
const down = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch;
const run = async (...a: string[]) => { const out: string[] = []; const code = await main([...a, '--api', 'http://127.0.0.1:9'], (s) => out.push(s), down); return { code, text: out.join('\n') }; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'n53d-'));

describe('NIGHT-53d pasted values', () => {
  it('the SDK takes a key with a line end, spaces or quotes around it', () => {
    for (const k of [HEX + '\n', `0x${HEX}\r\n`, `  0x${HEX} `, `"0x${HEX}"`, `'${HEX}'`]) expect(() => new R0({ privateKey: k, creditsFile: false })).not.toThrow();
  });
  it('a wrong key says what is wrong and never shows it', () => {
    const cases: [string, RegExp][] = [[`PRIVATE_KEY=0x${HEX}`, /NAME=value/], [HEX.slice(2), /62 hex characters, not 64/], [`0x${HEX.slice(0, 32)} ${HEX.slice(32)}`, /space inside/], ['', /empty/], ['abandon '.repeat(12), /recovery phrase/], ['0x' + 'zz'.repeat(32), /not hex/]];
    for (const [k, why] of cases) {
      let m = '';
      try { new R0({ privateKey: k || ' ', creditsFile: false }); } catch (e: any) { m = e.message; }
      expect(m).toMatch(why);
      expect(m).not.toContain(HEX.slice(4, 20));
    }
    expect(keyProblem(`${HEX}\n${HEX}`)).toMatch(/more than one line/);
  });
  it('a Shielded invite in quotes is taken', () => {
    expect(() => new R0({ free: true, shieldedInvite: '"r0i-abcd-efgh"' })).not.toThrow();
  });
  it('credit codes and invites: quotes, R0_CODE= and words in front give the same code', () => {
    const c = 'r0c-ABCD-EFGH-IJKL-MNOP-QRST-UVWXYZ';
    for (const v of [c, `"${c}"`, `'${c}'\n`, `R0_CODE=${c}`, `R0_CODE="${c}"`, `Your code: ${c.toLowerCase()}`, ' ' + c.slice(4)]) {
      expect(normalCreditCode(v)).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      expect(normalCode(v)).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    }
    for (const v of ['r0i-abcd-efgh', '"r0i-ABCD-EFGH"', 'R0_SHIELDED_INVITE=r0i-abcd-efgh', ' r0i-abcd efgh ']) expect(normalInvite(v)).toBe('ABCDEFGH');
  });
  it('a hash with a space after it, 0X or capitals', () => {
    expect(pastedHash(` 0X${HEX.toUpperCase()}\n`)).toBe('0x' + HEX);
    expect(pastedHash('0x' + HEX.slice(1))).toBeUndefined();
    expect(pastedKey('`x`')).toBe('x');
  });
  it('r0 verify-notary takes a pasted hash and says plainly when it is neither a hash nor a file', async () => {
    const a = await run('verify-notary', `0X${HEX.toUpperCase()} `);
    expect(a.text).not.toMatch(/ENOENT|no such file/);
    const b = await run('verify-notary', '0x' + HEX.slice(2));
    expect(b.code).toBe(2); expect(b.text).toMatch(/is not a hash: 0x and 64 hex characters \(62 after 0x here\)/);
    const c = await run('verify-notary', 'note-missing.json');
    expect(c.code).toBe(2); expect(c.text).toMatch(/there is no file note-missing\.json \(looked from /);
  });
  it('a file named on the command line that is not there is said plainly', async () => {
    const r = await run('verify', 'receipt-missing.json');
    expect(r.text).toMatch(/^error: there is no file receipt-missing\.json \(looked from /m);
    expect(r.text).not.toMatch(/ENOENT/);
  });
  it('--key-file: quotes around the key are fine; a .env line is named', async () => {
    const d = tmp(), q = path.join(d, 'q.key'), e = path.join(d, 'e.key');
    fs.writeFileSync(q, `"0x${HEX}"\r\n`, { mode: 0o600 }); fs.writeFileSync(e, `PRIVATE_KEY=0x${HEX}\n`, { mode: 0o600 });
    const a = await run('buy', 'check', 'some/model', '--key-file', q);
    expect(a.text).not.toMatch(/must hold/);
    const b = await run('buy', 'check', 'some/model', '--key-file', e);
    expect(b.code).toBe(2); expect(b.text).toMatch(/must hold only a hex private key .*NAME=value line/); expect(b.text).not.toContain(HEX.slice(4, 20));
  });
});
