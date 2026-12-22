// U-poolissuer (found 2026-12-22 in X-live45): one credits file, credits from two r0 servers. Each server is sent only
// the credits its own key signed; before, the oldest credits went first and every request failed with "invalid token".
import { beforeAll, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { x402Credits, TokenPool, plainError, notOurs } from '../src/agent.ts';
import { R0 } from '../src/client.ts';
import { tokenKeyId, issuerKeyId } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { API, key, paidGateway } from './paidGateway.ts';

vi.setConfig({ testTimeout: 30_000 }); // packs are 100 blind signatures each
let a: Awaited<ReturnType<typeof paidGateway>>, b: Awaited<ReturnType<typeof paidGateway>>;
beforeAll(async () => { [a, b] = await Promise.all([paidGateway(), paidGateway()]); });
const ask = [{ role: 'user' as const, content: 'hi' }];
const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0pool-iss-')), 'credits.json');
const idOf = async (g: typeof a) => issuerKeyId(((await (await g.f(API + '/config')).json()) as any).issuerKey);

describe('credits of several r0 servers in one file', () => {
  it('a token names the key that signed it', async () => {
    const pool = new TokenPool(); await x402Credits({ api: API, fetchImpl: a.f, privateKey: key, pool }).take(1);
    const id = await idOf(a);
    expect(pool.left(id)).toBe(pool.left()); expect(pool.left(await idOf(b))).toBe(0);
    expect(tokenKeyId('not a token')).toBeUndefined();
  });
  it('older credits of another server are skipped, kept, and named when none of this server\'s are left', async () => {
    const at = file();
    await x402Credits({ api: API, fetchImpl: b.f, privateKey: key, pool: new TokenPool(at, fs) }).take(1); // b's credits first in the file
    const fromB = new TokenPool(at, fs).left();
    // a client of server a with saved credits only: nothing of a's is there yet
    const e: any = await new R0({ credits: true, creditsFile: at, api: API, fetchImpl: a.f }).chat.completions.create({ messages: ask }).catch((x) => x);
    expect(e.message).toMatch(new RegExp(`0 are left for this r0 server \\(${fromB} more in the credits file belong to another r0 server`));
    // a's own credits after b's: requests to a work and spend only a's
    await x402Credits({ api: API, fetchImpl: a.f, privateKey: key, pool: new TokenPool(at, fs) }).take(1);
    const ids = { a: await idOf(a), b: await idOf(b) }, before = new TokenPool(at, fs).left(ids.a);
    const res = await new R0({ credits: true, creditsFile: at, api: API, fetchImpl: a.f }).chat.completions.create({ messages: ask });
    expect(res.choices[0].message.content).toBeTruthy();
    const p = new TokenPool(at, fs); expect(p.left(ids.a)).toBe(before - 1); expect(p.left(ids.b)).toBe(fromB);
    // and b's credits still work at b
    await new R0({ credits: true, creditsFile: at, api: API, fetchImpl: b.f }).chat.completions.create({ messages: ask });
    expect(new TokenPool(at, fs).left(ids.b)).toBe(fromB - 1);
  });
  it('a credit the server still refuses is set aside with a plain sentence, not sent again', async () => {
    const at = file(), pool = new TokenPool(at, fs);
    await x402Credits({ api: API, fetchImpl: a.f, privateKey: key, pool }).take(1);
    const [good] = pool.take(1, await idOf(a))!, raw = b64urlDecode(good); raw[raw.length - 1] ^= 1; // same key id, bad signature
    const bad = b64url(raw), keep = pool.left();
    fs.writeFileSync(at, JSON.stringify({ tokens: [bad, ...JSON.parse(fs.readFileSync(at, 'utf8')).tokens] }));
    const e: any = await new R0({ credits: true, creditsFile: at, api: API, fetchImpl: a.f }).chat.completions.create({ messages: ask }).catch((x) => x);
    expect(e.message).toMatch(/not signed by this r0 server's key.*Nothing was charged.*"refused"/);
    const j = JSON.parse(fs.readFileSync(at, 'utf8'));
    expect(j.refused).toEqual([bad]); expect(j.tokens).toHaveLength(keep); expect(j.doubt).toBeUndefined();
    await new R0({ credits: true, creditsFile: at, api: API, fetchImpl: a.f }).chat.completions.create({ messages: ask }); // next one works
  });
  it('only the gateway\'s refusals of the signature count as "not ours"', () => {
    expect(notOurs({ status: 402, message: 'invalid token' })).toBe(true);
    expect(notOurs({ status: 402, message: 'token already spent' })).toBe(false);
    expect(notOurs({ status: 400, message: 'invalid token' })).toBe(false);
    expect(plainError({ status: 402, message: 'invalid token' })).toMatch(/another r0 server/);
  });
});
