import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyMessage } from 'viem';
import { KeyLog } from '../src/keyLog.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { createApp } from '../src/app.ts';
import { CreditIssuer } from '../src/credits.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { checkKeyLog, type KeyLogUse } from '../../attest/src/keyLogCheck.ts';
import { verifyInclusion, verifyConsistency, entryLeaf, hexToBytes, type KeyLogEntry } from '../../attest/src/tlog.ts';
import { gatewayKeyFor } from '../../attest/src/client.ts';
import { serializeKeyConfig } from '../../attest/src/ohttp.ts';
import { bytesToHex, randomBytes } from '../../attest/src/bytes.ts';

const verifySig = (message: string, signature: string, address: string) => verifyMessage({ address: address as any, message, signature: signature as any });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-keylog-'));
const call = async (l: KeyLog, route: string, q: Record<string, string> = {}) => (await l.routes()[route]({ query: new URLSearchParams(q) } as any)) as any;

describe('public key log', () => {
  let book: ReceiptBook;
  beforeAll(() => { setLogSink(() => {}); book = new ReceiptBook(tmp(), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32))); });
  const signer = () => ({ address: book.signer, sign: (m: string) => book.signText(m) });

  it('is append-only, survives a restart, and serves a signed head that the client check accepts', async () => {
    const file = path.join(tmp(), 'keylog.json');
    const l = new KeyLog(file, signer());
    expect(l.add('ohttp-key', 'aa01')).toBe(true);
    expect(l.add('ohttp-key', 'aa01')).toBe(false); // duplicates are not logged twice
    l.add('receipt-signer', book.signer);
    const uses: KeyLogUse[] = [{ kind: 'ohttp-key', value: 'AA01', label: 'relay key', required: true }, { kind: 'receipt-signer', value: book.signer, label: 'receipt key', required: true }];
    const h1 = (await call(l, 'GET /keylog/head')).body;
    const e1 = (await call(l, 'GET /keylog/entries')).body.entries as KeyLogEntry[];
    const r1 = await checkKeyLog({ head: h1, entries: e1, expectSigner: book.signer, uses, verifySig });
    expect(r1.ok).toBe(true);
    expect(r1.check.status).toBe('pass');
    expect(r1.check.detail).toMatch(/log of 2 entries.*listed: relay key, receipt key/);

    const again = new KeyLog(file, signer());
    expect(again.size).toBe(2);
    again.add('app-build', 'cd'.repeat(32), 'commit abc');
    const h2 = (await call(again, 'GET /keylog/head')).body;
    const e2 = (await call(again, 'GET /keylog/entries')).body.entries;
    const r2 = await checkKeyLog({ head: h2, entries: e2, expectSigner: book.signer, uses, verifySig, previous: r1.accept });
    expect(r2.ok).toBe(true);

    // proofs served by the log verify with the standard algorithms
    const leaves = e2.map(entryLeaf);
    const pr = (await call(again, 'GET /keylog/proof', { index: '1', size: '3' })).body.proof.map(hexToBytes);
    expect(verifyInclusion(1, 3, leaves[1], pr, hexToBytes(h2.root))).toBe(true);
    const cp = (await call(again, 'GET /keylog/consistency', { first: '2', second: '3' })).body.proof.map(hexToBytes);
    expect(verifyConsistency(2, 3, hexToBytes(h1.root), hexToBytes(h2.root), cp)).toBe(true);
    expect((await call(again, 'GET /keylog/proof', { index: '5', size: '3' })).status).toBe(400);
    expect((await call(again, 'GET /keylog/consistency', { first: '0', second: '3' })).status).toBe(400);
    expect((await call(again, 'GET /keylog/entries', { start: 'x' })).status).toBe(400);
  });

  it('U-keytag: a logged key that is not the newest of its kind singles a device out (blind keys stop, relay keys warn)', async () => {
    let t = Date.parse('2026-12-22T00:00:00Z');
    const l = new KeyLog(path.join(tmp(), 'k.json'), signer(), () => t);
    const xwing = (id: string) => id + '647a' + 'aa'.repeat(8), x25519 = (id: string) => id + '0020' + 'bb'.repeat(8);
    l.add('ohttp-key', xwing('10')); l.add('ohttp-key', x25519('11')); l.add('credit-issuer-key', 'issuer-everyone');
    t += 3600_000; l.add('credit-issuer-key', 'issuer-just-for-you');           // logged, but handed to one device only
    t += 3600_000; l.add('ohttp-key', xwing('12'));                            // next day's relay key (X-Wing family only)
    const head = (await call(l, 'GET /keylog/head')).body, entries = (await call(l, 'GET /keylog/entries')).body.entries;
    const base = { head, entries, expectSigner: book.signer, verifySig };
    const blind = { level: 'fail', graceMs: 24 * 3600_000 } as const, relay = { level: 'warn', graceMs: 3600_000 } as const;
    const issuer = (v: string): KeyLogUse => ({ kind: 'credit-issuer-key', value: v, label: 'credit signing key', required: true, newest: blind });
    const relayUse = (v: string): KeyLogUse => ({ kind: 'ohttp-key', value: v, label: 'relay encryption key', required: true, newest: relay });
    // Everyone else still holds the first issuer key: within the 24 h grace that is fine, after it sending stops.
    expect((await checkKeyLog({ ...base, uses: [issuer('issuer-everyone')], now: t + 3600_000 })).check.status).toBe('pass');
    const late = await checkKeyLog({ ...base, uses: [issuer('issuer-everyone')], now: t + 26 * 3600_000 });
    expect(late.ok).toBe(false);
    expect(late.check.detail).toMatch(/older credit signing key.*newer one was logged/);
    // The newest key passes; so does a key whose newer sibling is of another family (X25519 next to a new X-Wing key).
    expect((await checkKeyLog({ ...base, uses: [issuer('issuer-just-for-you'), relayUse(x25519('11'))], now: t + 30 * 3600_000 })).check.status).toBe('pass');
    // An older relay key: fine in the 1 h grace, a warning after it (an open tab reloads its key on the next message).
    expect((await checkKeyLog({ ...base, uses: [relayUse(xwing('10'))], now: t + 30 * 60_000 })).check.status).toBe('pass');
    const old = await checkKeyLog({ ...base, uses: [relayUse(xwing('10'))], now: t + 3 * 3600_000 });
    expect(old.ok).toBe(true);
    expect(old.check.status).toBe('warn');
    expect(old.check.detail).toMatch(/older relay encryption key/);
    // A newer key dated in the future would stretch the grace forever: refused.
    t += 365 * 86400_000; l.add('credit-issuer-key', 'issuer-from-the-future');
    const h2 = (await call(l, 'GET /keylog/head')).body, e2 = (await call(l, 'GET /keylog/entries')).body.entries;
    const fut = await checkKeyLog({ ...base, head: h2, entries: e2, uses: [issuer('issuer-just-for-you')], now: Date.parse('2026-12-22T03:00:00Z') });
    expect(fut.ok).toBe(false);
    expect(fut.check.detail).toMatch(/in the future/);
    // Without `newest` (other key kinds) nothing changes.
    expect((await checkKeyLog({ ...base, uses: [{ ...issuer('issuer-everyone'), newest: undefined }], now: t })).check.status).toBe('pass');
  });

  it('the client check catches a key that is not logged, a rewritten or shrunk history, bad signatures and lying entries', async () => {
    const l = new KeyLog(path.join(tmp(), 'k.json'), signer());
    l.add('ohttp-key', '01'); l.add('credit-issuer-key', 'issuer-A');
    const head = (await call(l, 'GET /keylog/head')).body;
    const entries = (await call(l, 'GET /keylog/entries')).body.entries;
    const base = { head, entries, expectSigner: book.signer, verifySig };
    const use = (kind: any, value: string, required = true): KeyLogUse => ({ kind, value, label: value, required });

    // review 96c: malformed heads and entries fail the check, they do not throw
    for (const h of [{ ...head, signer: 7 }, { ...head, signature: null }, { ...head, at: {} }, { ...head, size: 2 ** 60 }, { ...head, root: 5 }, null, 'head']) {
      const x = await checkKeyLog({ ...base, head: h as any, uses: [] });
      expect(x.ok).toBe(false);
      expect(x.check.detail).toBe('malformed log head');
    }
    for (const e of [[...entries.slice(0, 1), { ...entries[1], value: 3 }], [null, entries[1]], 'entries']) {
      const x = await checkKeyLog({ ...base, entries: e as any, uses: [] });
      expect(x.check.status).toBe('fail');
      expect(x.check.detail).toMatch(/malformed log entries/);
    }
    // a per-user key that is not in the log
    const r = await checkKeyLog({ ...base, uses: [use('credit-issuer-key', 'issuer-B-just-for-you')] });
    expect(r.ok).toBe(false);
    expect(r.check.detail).toMatch(/not in the log: issuer-B-just-for-you/);
    // an app build that is not logged yet is a warning, not a stop
    const w = await checkKeyLog({ ...base, uses: [use('app-build', 'ee'.repeat(32), false)] });
    expect(w.check.status).toBe('warn');
    // history rewritten / shrunk since this device last looked
    expect((await checkKeyLog({ ...base, uses: [], previous: { size: 1, root: 'ab'.repeat(32) } })).check.detail).toMatch(/rewritten/);
    expect((await checkKeyLog({ ...base, uses: [], previous: { size: 5, root: head.root } })).check.detail).toMatch(/shrank/);
    // entries that do not hash to the signed root; a head signed by someone else; a forged signature
    expect((await checkKeyLog({ ...base, entries: [entries[1], entries[0]], uses: [] })).check.detail).toMatch(/do not match/);
    expect((await checkKeyLog({ ...base, expectSigner: '0x' + '11'.repeat(20), uses: [] })).ok).toBe(false);
    expect((await checkKeyLog({ ...base, head: { ...head, size: 2, at: '2030-01-01T00:00:00Z' }, uses: [] })).check.detail).toMatch(/bad signature/);
  });

  it('the keys a client derives from /config are exactly the logged values', async () => {
    const issuer = await CreditIssuer.create();
    const gk = await loadOrCreateGatewayKey();
    const l = new KeyLog(path.join(tmp(), 'g.json'), signer());
    for (const k of gatewayKeys(gk)) l.add('ohttp-key', bytesToHex(k.config));
    l.add('credit-issuer-key', issuer.publicKeyB64);
    l.add('receipt-signer', book.signer);
    l.add('receipt-pq-key', book.pqKeyId);
    const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 1, relayLimitPerMin: 10, maxBody: 1000,
      extraRoutes: l.routes(), publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
    const cfg = (await app.handle({ method: 'GET', path: '/config', query: new URLSearchParams(), headers: {}, body: new Uint8Array(), via: 'direct' } as any)).body as any;
    const uses: KeyLogUse[] = [
      { kind: 'ohttp-key', value: bytesToHex(serializeKeyConfig(gatewayKeyFor({ relayUrl: '', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs }))), label: 'relay key', required: true },
      { kind: 'ohttp-key', value: cfg.gatewayKeyConfig, label: 'classic relay key', required: true },
      { kind: 'credit-issuer-key', value: cfg.issuerKey, label: 'credit key', required: true },
      { kind: 'receipt-signer', value: cfg.receiptSigner, label: 'receipt key', required: true },
      { kind: 'receipt-pq-key', value: cfg.receiptPqKeyId, label: 'pq key', required: true },
    ];
    const r = await checkKeyLog({ head: (await call(l, 'GET /keylog/head')).body, entries: (await call(l, 'GET /keylog/entries')).body.entries, expectSigner: cfg.receiptSigner, uses, verifySig });
    expect(r.check).toMatchObject({ status: 'pass' });
  });
});

describe('key log cosignatures', () => {
  it('stores a valid witness cosignature per key and refuses forged, foreign, stale or older ones', async () => {
    setLogSink(() => {});
    const { cosign } = await import('../../attest/src/witness.ts');
    const { logRoot } = await import('../../attest/src/tlog.ts');
    let clock = 1_800_000_000_000;
    const file = path.join(tmp(), 'keylog.json');
    const l = new KeyLog(file, { address: '0x0', sign: async () => '0x' }, () => clock);
    l.add('ohttp-key', 'aa'); l.add('ohttp-key', 'bb');
    const k = bytesToHex(randomBytes(32));
    const root2 = logRoot(l.list());
    const post = async (x: unknown) => (await l.routes()['POST /keylog/cosign']({ body: new TextEncoder().encode(JSON.stringify(x)), query: new URLSearchParams() } as any)) as any;
    const t = clock / 1000;
    const good = cosign(k, 'w1', 2, root2, t);
    expect((await post(good)).status).toBe(200);
    expect((await post({ ...good, size: 1 })).body.error).toBe('bad signature');
    expect((await post(cosign(k, 'w1', 2, 'ab'.repeat(32), t + 1))).body.error).toBe('not a head of this log');
    expect((await post(cosign(k, 'w1', 3, root2, t + 1))).body.error).toBe('not a head of this log');
    expect((await post(cosign(k, 'w1', 2, root2, t - 3600))).body.error).toBe('time too far from now');
    expect((await post(cosign(k, 'w1', 1, logRoot(l.list().slice(0, 1)), t - 5))).body.error).toBe('older than the stored cosignature');
    expect((await post({ ...good, note: 'x' })).body.error).toBe('malformed cosignature');
    clock += 60_000;
    expect((await post(cosign(k, 'w1', 2, root2, t + 60))).status).toBe(200);
    expect((await post(cosign(bytesToHex(randomBytes(32)), 'w2', 1, logRoot(l.list().slice(0, 1)), t + 60))).status).toBe(200);
    const again = new KeyLog(file, { address: '0x0', sign: async () => '0x' }, () => clock);
    const list = (await again.routes()['GET /keylog/cosignatures']({ query: new URLSearchParams() } as any) as any).body.cosignatures;
    expect(list.map((c: any) => [c.witness, c.time])).toEqual([['w1', t + 60], ['w2', t + 60]]);
  });
});

describe('key log cosignature flood', () => {
  it('a flood of throwaway witnesses cannot push out a pinned witness', async () => {
    setLogSink(() => {});
    const { cosign, witnessPublicKey } = await import('../../attest/src/witness.ts');
    const { logRoot } = await import('../../attest/src/tlog.ts');
    let clock = 1_800_000_000_000;
    const pinned = bytesToHex(randomBytes(32));
    const l = new KeyLog(path.join(tmp(), 'keylog.json'), { address: '0x0', sign: async () => '0x' }, () => clock, [witnessPublicKey(pinned)]);
    l.add('ohttp-key', 'aa');
    const root = logRoot(l.list());
    expect(l.addCosig(cosign(pinned, 'pinned', 1, root, clock / 1000))).toBeUndefined();
    for (let i = 0; i < 120; i++) { clock += 1000; expect(l.addCosig(cosign(bytesToHex(randomBytes(32)), 'spam' + i, 1, root, clock / 1000))).toBeUndefined(); }
    const list = l.cosignatures();
    expect(list.some((c) => c.v === 1 && c.witness === 'pinned')).toBe(true);
    expect(list.filter((c) => c.v === 1 && c.witness.startsWith('spam'))).toHaveLength(100);
  });
});

describe('key log: blocks toggle', () => {
  it('logs a block again after its unblock, never the same state twice, and other kinds only once', async () => {
    setLogSink(() => {});
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-kl-tg-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
    const l = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-kl-tg-')), 'k.json'), { address: book.signer, sign: (m: string) => book.signText(m) });
    expect(l.add('engine-unblock', 'v')).toBe(false); // nothing to unblock
    expect(l.add('engine-block', 'v')).toBe(true);
    expect(l.add('engine-block', 'v')).toBe(false);
    expect(l.add('engine-unblock', 'v')).toBe(true);
    expect(l.add('engine-unblock', 'v')).toBe(false);
    expect(l.add('engine-block', 'v')).toBe(true);
    expect(l.add('ohttp-key', 'k')).toBe(true);
    expect(l.add('ohttp-key', 'k')).toBe(false);
    expect(l.list().map((e) => e.kind)).toEqual(['engine-block', 'engine-unblock', 'engine-block', 'ohttp-key']);
  });
});

describe('standard cosignatures at the gateway (item 68)', () => {
  it('stored only when r0 publishes checkpoints, verified against that checkpoint, one per witness key', async () => {
    const { stdCosign } = await import('../../attest/src/witness.ts');
    const { ed25519 } = await import('@noble/curves/ed25519.js');
    const os = await import('node:os'); const fsm = await import('node:fs'); const pth = await import('node:path');
    const file = pth.join(fsm.mkdtempSync(pth.join(os.tmpdir(), 'r0kl-std-')), 'kl.json');
    let clock = 1_800_000_000_000;
    const l = new KeyLog(file, { address: '0x0', sign: async () => '0x' }, () => clock);
    l.add('ohttp-key', 'aa'); l.add('ohttp-key', 'bb');
    const root = (await l.head()).root;
    const sk = bytesToHex(randomBytes(32));
    const c1 = stdCosign(sk, 'witness.example/w1', 'test.example/log', 2, root, clock / 1000);
    expect(l.addCosig(c1)).toBe('malformed cosignature'); // no checkpoint key yet
    l.checkpointSigner = { origin: 'test.example/log', secret: ed25519.utils.randomSecretKey() };
    expect(l.addCosig(c1)).toBeUndefined();
    expect(l.addCosig(stdCosign(sk, 'witness.example/w1', 'other.example/log', 2, root, clock / 1000 + 1))).toBe('bad signature');
    clock += 5000;
    expect(l.addCosig(stdCosign(sk, 'witness.example/w1', 'test.example/log', 2, root, clock / 1000))).toBeUndefined();
    expect(l.cosignatures().filter((c) => c.v === 2)).toHaveLength(1);
    const again = new KeyLog(file, { address: '0x0', sign: async () => '0x' }, () => clock);
    expect(again.cosignatures().filter((c) => c.v === 2)).toHaveLength(1); // survives a restart
  });
});
