import { ed25519 } from '@noble/curves/ed25519.js';
import { encodeVkey, SIG_ED25519, signNote, checkpointText } from '../../attest/src/note.ts';
import { checkpointCheck } from '../../attest/src/checkpointCheck.ts';
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, parseArgs, verifyAppBuild } from '../src/r0.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { randomBytes } from '../../attest/src/bytes.ts';
import { StatusWatch } from '../../gateway/src/statusWatch.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { ohttpJson } from '../../attest/src/client.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../../attest/src/bytes.ts';
import { checkedFrom } from '../../attest/src/receipt.ts';
import { makeBundle } from '../../attest/src/proofBundle.ts';
import { makeChatProof } from '../../attest/src/chatProof.ts';
import { makeShare, withReply, encodeShare } from '../../attest/src/share.ts';
import { chat as sdkChat } from '../src/sdk.ts';
import { replayEvidence } from '../../attest/src/evidence.ts';
import { earFromVerification, signEar, earPublicKey, verifyEar } from '../../attest/src/ear.ts';

const API = 'http://gw/api';
let keylog: KeyLog;
let earSecret = '';
let f: typeof fetch, cfg: any, receiptFile = '', tamperedFile = '';
let appDeps: any;
let bookRef: any;
const run = async (...a: string[]) => { const out: string[] = []; const code = await main([...a, '--api', API], (s) => out.push(s), f); return { code, text: out.join('\n') }; };

beforeAll(async () => {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  bookRef = book;
  const up = await MockUpstream.create(0);
  earSecret = bytesToHex(randomBytes(32));
  const watch = new StatusWatch(up, path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-st-')), 'status.json'), { ear: { publicKey: earPublicKey(earSecret), sign: (v, iat) => signEar(earFromVerification(v, { build: 'test', iat, ttlS: 3600 }), earSecret) } });
  await watch.runOnce();
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  keylog.add('ear-key', earPublicKey(earSecret));
  keylog.checkpointSigner = { origin: 'test.r0.example/keylog', secret: cpSecret };
  keylog.add('checkpoint-key', cpKey);
  appDeps = { upstream: up, issuer, gatewayKey: gk, freeCreditsPerDay: 200, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...watch.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId, earKey: earPublicKey(earSecret), checkpointKey: cpKey }) };
  const app = createApp(appDeps as any);
  f = inProcessFetch(app.handle, 'cli-user');
  cfg = await (await f(API + '/config')).json();
  const core = {
    v: 1, kind: 'r0-answer-receipt', provider: 'r0-demo', model: cfg.models[0].id, measurement: 'm', quoteHash: '', e2eeKey: 'ab',
    verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:05Z', chatId: '', contentHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64), demo: true,
  };
  const r = await ohttpJson({ relayUrl: API + '/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f }, 'POST', '/receipts', core);
  expect(r.status).toBe(200);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-'));
  receiptFile = path.join(dir, 'receipt.json');
  fs.writeFileSync(receiptFile, JSON.stringify({ core, receiptHash: r.data.receiptHash, r0: r.data.r0, r0pq: r.data.r0pq }));
  tamperedFile = path.join(dir, 'tampered.json');
  fs.writeFileSync(tamperedFile, JSON.stringify({ core: { ...core, model: 'other' }, receiptHash: r.data.receiptHash, r0: r.data.r0, r0pq: r.data.r0pq }));
});

const cpSecret = ed25519.utils.randomSecretKey();
const cpKey = encodeVkey('test.r0.example/keylog', SIG_ED25519, ed25519.getPublicKey(cpSecret));

describe('r0 command line', () => {
  it('parses flags', () => {
    expect(parseArgs(['verify-enclave', '--model', 'x', '--direct', '--json'])).toEqual({ cmd: 'verify-enclave', pos: [], flags: { model: 'x', direct: true, json: true } });
  });

  it('verify: a real receipt passes the r0 and post-quantum signatures, checked on this computer', async () => {
    const { text } = await run('verify', receiptFile, '--json');
    const res = JSON.parse(text);
    const st = (id: string) => res.checks.find((c: any) => c.id === id)?.status;
    expect(st('hash')).toBe('pass');
    expect(st('r0sig')).toBe('pass');
    expect(st('r0pq')).toBe('pass');
    expect(res.checks.every((c: any) => !/browser/.test(c.by))).toBe(true);
    expect(JSON.stringify(res)).toMatch(/this computer/);
  });

  it('verify: a tampered receipt fails with exit code 1', async () => {
    const { code, text } = await run('verify', tamperedFile);
    expect(code).toBe(1);
    expect(text).toMatch(/\[FAIL\]/);
    expect(text).toMatch(/Receipt failed a check/);
  });

  it('NIGHT-4an: r0 serve and r0 endpoint stop on an option they do not read (--host was ignored and it still listened on 127.0.0.1)', async () => {
    const h = await run('serve', '--host', '0.0.0.0', '--free');
    expect(h.code).toBe(2);
    expect(h.text).toBe('r0 serve has no --host: it listens on 127.0.0.1 only, because anyone who can reach it can spend your credits. In Docker, run it in the same container as the program that calls it (which then uses http://127.0.0.1:8790/v1), or on Linux with docker run --network host. Nothing was started.');
    const b = await run('endpoint', '--bind', '0.0.0.0:9000');
    expect(b.code).toBe(2); expect(b.text).toMatch(/^r0 endpoint has no --bind: it listens on 127\.0\.0\.1 only/);
    const t = await run('serve', '--recipts', 'r.jsonl', '--free');
    expect(t.code).toBe(2); expect(t.text).toMatch(/^--recipts is not an option of r0 serve: did you mean --receipts\? Nothing was started\. Its options: --port, --key-file, --pool, --free, --token-file, --receipts, --strict \(r0 help lists all\)\.$/);
    const u = await run('serve', '--verbose', '--free');
    expect(u.text).toMatch(/^--verbose is not an option of r0 serve\. Nothing was started\./);
  });

  it('NIGHT-4al: verify reads the receipts file r0 serve --receipts and r0 endpoint write (one {at, model, receipt} per line), a single such line, and lines of bare receipts', async () => {
    const good = JSON.parse(fs.readFileSync(receiptFile, 'utf8')), bad = JSON.parse(fs.readFileSync(tamperedFile, 'utf8'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-jsonl-'));
    const line = (r: any) => JSON.stringify({ at: '2026-12-28T17:30:00.000Z', model: r.core.model, receipt: r });
    const one = path.join(dir, 'one.json'); fs.writeFileSync(one, line(good) + '\n');
    const a = await run('verify', one);
    expect(a.code).toBe(0); expect(a.text).toMatch(/Receipt is valid/);
    const all = path.join(dir, 'receipts.jsonl'); fs.writeFileSync(all, [line(good), line(bad), JSON.stringify(good)].join('\n') + '\n');
    const b = await run('verify', all);
    expect(b.code).toBe(1);
    expect(b.text).toMatch(/receipt 1:[^]*receipt 2:[^]*\[FAIL\][^]*receipt 3:/);
    expect(b.text).toMatch(/1 of 3 receipts failed a check/);
    const j = JSON.parse((await run('verify', all, '--json')).text);
    expect(j.receipts.map((x: any) => x.ok)).toEqual([true, false, true]);
    const ok2 = path.join(dir, 'ok.jsonl'); fs.writeFileSync(ok2, [line(good), line(good)].join('\n'));
    expect((await run('verify', ok2)).text).toMatch(/All 2 receipts are valid/);
  });

  it('verify-share (U-verifyshare): a shared answer with the enclave reply passes from a file and a link; changed text fails, nothing printed', async () => {
    const wire: Uint8Array[] = []; let key: any;
    const r: any = await sdkChat({ api: API, fetchImpl: f, question: 'share me', tap: { wire: (c) => wire.push(c.slice()), key: (k) => { key = k; } } });
    expect(r.sent && r.receipt?.core.enclaveSig).toBeTruthy();
    const all = new Uint8Array(wire.reduce((a, c) => a + c.length, 0)); let o = 0; for (const c of wire) { all.set(c, o); o += c.length; }
    const share = await withReply(makeShare(r.receipt, 'qa'), all, key);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-share-'));
    const file = path.join(dir, 'share.json'); fs.writeFileSync(file, JSON.stringify(share));
    const res = JSON.parse((await run('verify-share', file, '--json')).text);
    expect(res.fromEnclave).toBe(true);
    expect(res.checks.find((c: any) => c.id === 'reply').status).toBe('pass');
    expect(['verified', 'demo']).toContain(res.verdict);
    expect(res.opened.question).toBe('share me');
    // r0 verify takes the same file; a link works too
    expect((await run('verify', file)).text).toMatch(/opened here from the enclave's signed reply/);
    const link = 'https://app.r0.computer/' + await encodeShare(makeShare(r.receipt, 'answer'));
    const viaLink = JSON.parse((await run('verify-share', link, '--json')).text);
    expect(viaLink.fromEnclave).toBe(false);
    expect(viaLink.opened.answer).toBe(r.answer);
    // changed text: Not verified, no text printed
    const bad = JSON.parse(JSON.stringify(share)); bad.open.at(-1).c = 'made up';
    const badFile = path.join(dir, 'bad.json'); fs.writeFileSync(badFile, JSON.stringify(bad));
    const out = await run('verify-share', badFile);
    expect(out.code).toBe(1);
    expect(out.text).toMatch(/^Not verified/);
    expect(out.text).not.toMatch(/made up/);
  });

  it('verify-enclave goes through OHTTP and checks the attestation here (demo)', async () => {
    const { code, text } = await run('verify-enclave', '--model', cfg.models[0].id);
    expect(code).toBe(0);
    expect(text).toMatch(/through the r0 relay/);
    expect(text).toMatch(/\[ ok \]/);
    expect(text).not.toMatch(/your browser/);
  });

  it('NIGHT-4ah: verify-enclave <id> checks that model; an id r0 does not list names the closest, nothing is checked', async () => {
    const id = cfg.models[cfg.models.length - 1].id;
    const named = await run('verify-enclave', id);
    expect(named.code).toBe(0);
    expect(named.text.split('\n')[0]).toContain(id);
    const wrong = await run('verify-enclave', id.toUpperCase() + 'X');
    expect(wrong.code).toBe(1);
    expect(wrong.text).toContain(`model not offered: ${id.toUpperCase()}X; closest: ${id}`);
    expect(wrong.text).not.toMatch(/\[ ok \]|Verified/);
    const two = await run('verify-enclave', id, '--model', id);
    expect(two.code).toBe(1);
    expect(two.text).toMatch(/give one model/);
  });

  it('verify-enclave --strict: any warning or a demo enclave exits 1 (item 93)', async () => {
    const { code, text } = await run('verify-enclave', '--model', cfg.models[0].id, '--strict');
    expect(code).toBe(1);
    expect(text).toMatch(/Strict mode: not every check passed \(this is a simulated \(demo\) enclave\)\./);
    expect(parseArgs(['verify-enclave', '--strict', '--json'])).toEqual({ cmd: 'verify-enclave', pos: [], flags: { strict: true, json: true } });
  });

  it('verify-enclave --save-evidence keeps the evidence, and verify-evidence redoes the check from it', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ev-')), 'ev.json');
    const { code, text } = await run('verify-enclave', '--model', cfg.models[0].id, '--save-evidence', file);
    expect(code).toBe(0);
    expect(text).toMatch(/evidence saved to .*ev\.json; redo this check later with: r0 verify-evidence/);
    const e = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(e).toMatchObject({ kind: 'r0-attestation-evidence', v: 1, format: 'mock', model: cfg.models[0].id });
    const again = await run('verify-evidence', file);
    expect(again.code).toBe(0);
    expect(JSON.parse((await run('verify-enclave', '--model', cfg.models[0].id, '--json')).text).evidence).toBeUndefined();
  });

  it('models and status', async () => {
    expect((await run('models')).text).toMatch(new RegExp(cfg.models[0].id.replace('/', '\\/')));
    const s = await run('status');
    expect(s.code).toBe(0);
    expect(s.text).toMatch(/^mode /);
  });

  it('unknown command prints usage with exit code 2', async () => {
    const r = await run('nope');
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/usage:/);
  });

  it('verify-app: matching files pass, a changed file or a wrong pinned root fails', async () => {
    const files: Record<string, string> = { '/index.html': '<!doctype html>', '/assets/a.js': 'export const a=1' };
    const h = (s: string) => bytesToHex(sha256(new TextEncoder().encode(s)));
    const manifest = { format: 1, commit: 'abc', dirty: false, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, h(v)])), root: '' };
    manifest.root = h(Object.keys(manifest.files).sort().map((k) => `${manifest.files[k]}  ${k}\n`).join(''));
    const served = { ...files };
    const fake = (async (u: any) => {
      const p = new URL(String(u)).pathname;
      if (p === '/build-manifest.json') return new Response(JSON.stringify(manifest));
      const body = served[p === '/' ? '/index.html' : p];
      return body === undefined ? new Response('', { status: 404 }) : new Response(body);
    }) as typeof fetch;
    const ok = await verifyAppBuild({ origin: 'https://x', root: manifest.root, fetchImpl: fake });
    expect(ok.checks.every((c) => c.status === 'pass')).toBe(true);
    expect((await verifyAppBuild({ origin: 'https://x', root: 'f'.repeat(64), fetchImpl: fake })).checks.find((c) => c.id === 'pinned')!.status).toBe('fail');
    served['/assets/a.js'] = 'export const a=2';
    const bad = await verifyAppBuild({ origin: 'https://x', fetchImpl: fake });
    expect(bad.checks.find((c) => c.id === 'files')!.status).toBe('fail');
    expect(bad.checks.find((c) => c.id === 'files')!.detail).toBe('/assets/a.js');
    // NIGHT-4c: the printed commit is r0's own numbering; the output says how to find the public commit
    served['/assets/a.js'] = 'export const a=1';
    const lines: string[] = [];
    expect(await main(['verify-app', '--origin', 'https://x'], (l) => lines.push(l), fake)).toBe(0);
    expect(lines.join('\n')).toContain("commit abc (r0's own numbering)");
    expect(lines.join('\n')).toContain(`whose message names root ${manifest.root.slice(0, 16)}… (git log --grep=${manifest.root.slice(0, 16)})`);
  });

  it('keylog: every key the config hands out is logged; a saved head catches a rewritten log', async () => {
    const state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ks-')), 'head.json');
    const a = await run('keylog', '--state', state);
    expect(a.code).toBe(0);
    expect(a.text).toMatch(/\[ ok \] Keys r0 gave this device are in r0's public key log/);
    expect(a.text).toMatch(/credit-issuer-key/);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).size).toBe(keylog.size);
    keylog.add('app-build', 'ab'.repeat(32), 'commit test');
    expect((await run('keylog', '--state', state, '--root', 'ab'.repeat(32))).code).toBe(0);
    fs.writeFileSync(state, JSON.stringify({ size: 2, root: 'cd'.repeat(32) }));
    const bad = await run('keylog', '--state', state);
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/history was rewritten/);
    expect((await run('keylog', '--root', 'ef'.repeat(32))).code).toBe(1);
  });

  it('verify: the checks recorded before sending are signed in, and the key log they saw is part of today\'s log', async () => {
    const o = { relayUrl: API + '/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    const h = await keylog.head();
    const base = {
      v: 1, kind: 'r0-answer-receipt', provider: 'r0-demo', model: cfg.models[0].id, measurement: 'm', quoteHash: '', e2eeKey: 'ab',
      verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:05Z', chatId: '', contentHash: 'b'.repeat(64), requestHash: 'e'.repeat(64), responseHash: 'f'.repeat(64), demo: false,
    };
    const checked = checkedFrom('verified', [{ id: 'report', status: 'pass' }, { id: 'keylog', status: 'pass' }, { id: 'operator', status: 'skip' }], { size: h.size, root: h.root }, 'vLLM sha256:abcd…');
    expect(checked).toBeTruthy();
    // malformed or smuggling records are refused by r0
    for (const bad of [{ ...checked, note: 'hi' }, { ...checked, checks: 'Report:pass' }, { ...checked, checks: 'report:pass,' }, { ...checked, keyLog: { size: 1, root: 'zz' } }, { ...checked, engine: 'x\ny' }, { ...checked, state: 'failed' }])
      expect((await ohttpJson(o, 'POST', '/receipts', { ...base, checked: bad })).status).toBe(400);
    const write = async (core: any) => {
      const r = await ohttpJson(o, 'POST', '/receipts', core);
      expect(r.status).toBe(200);
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ck-')), 'r.json');
      fs.writeFileSync(file, JSON.stringify({ core, receiptHash: r.data.receiptHash, r0: r.data.r0, r0pq: r.data.r0pq }));
      return file;
    };
    const good = await write({ ...base, checked });
    keylog.add('app-build', '12'.repeat(32), 'later build');
    const res = JSON.parse((await run('verify', good, '--json')).text);
    const st = (id: string) => res.checks.find((c: any) => c.id === id);
    expect(st('checked').status).toBe('pass');
    expect(st('checked').detail).toMatch(/verified; 2 pass, 1 skip; key log of \d+ entries.*software vLLM/);
    expect(st('checkedlog').status).toBe('pass');
    expect(st('checkedlog').detail).toMatch(/consistency proof checked/);
    // a receipt that claims a log state r0's log never had
    const forged = await write({ ...base, checked: { ...checked!, keyLog: { size: h.size, root: 'ee'.repeat(32) } } });
    const fr = JSON.parse((await run('verify', forged, '--json')).text);
    expect(fr.checks.find((c: any) => c.id === 'checkedlog').status).toBe('fail');
    // older receipts without the record still verify
    expect(JSON.parse((await run('verify', receiptFile, '--json')).text).checks.find((c: any) => c.id === 'checked').status).toBe('skip');
  });

  it('keylog --compare: prints a head code, says same for it and refuses a code r0 did not sign', async () => {
    const r = await run('keylog');
    const code = r.text.match(/head code \(to compare with others\): (r0head1:\S+)/)![1];
    const same = await run('keylog', '--compare', code);
    expect(same.code).toBe(0);
    expect(same.text).toMatch(/compare: same: both have \d+ entries/);
    const bad = await run('keylog', '--compare', code.replace(/:0x[0-9a-f]{4}/i, ':0x0000'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/compare: invalid/);
  });

  it('witness: cosigns a log that only grew, the cosignature is checked by keylog --witness, a rewritten log is not cosigned', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-w-'));
    const key = path.join(dir, 'w.key'), state = path.join(dir, 'w.json');
    const a = await run('witness', '--key', key, '--state', state, '--name', 'test-witness');
    expect(a.code).toBe(0);
    expect(fs.statSync(key).mode & 0o777).toBe(0o600);
    // r0 publishes checkpoints here, so the witness cosigns in the standard format and prints its standard key
    const vkey = a.text.match(/witness key \(pin this\): (test-witness\+[0-9a-f]{8}\+\S+)/)![1];
    expect(a.text).toMatch(new RegExp(`cosigned size ${keylog.size}, root [0-9a-f]{64} \\(standard checkpoint cosignature\\)`));
    expect(keylog.cosignatures().some((c) => c.v === 2 && c.vkey === vkey)).toBe(true);
    const k = await run('keylog', '--witness', vkey);
    expect(k.code).toBe(0);
    expect(k.text).toMatch(/\[ ok \] Independent witnesses saw the same key log\n\s+1 of 1 witnesses/);
    // a second, never-run witness: warning, not failure
    const other = 'ab'.repeat(32);
    const w = await run('keylog', '--witness', `${vkey},other:${other}`);
    expect(w.text).toMatch(/\[ ok \]|\[warn\]/);
    expect((await run('keylog', '--witness', `other:${other}`)).text).toMatch(/\[warn\] Independent witnesses.*\n.*0 of 1/);
    // the witness refuses to sign when its saved head says the log was rewritten
    fs.writeFileSync(state, JSON.stringify({ size: 1, root: 'cd'.repeat(32) }));
    const bad = await run('witness', '--key', key, '--state', state, '--name', 'test-witness');
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/NOT cosigned/);
    expect((await run('witness', '--key', key)).code).toBe(2);
  });

  it('witness: the head is saved before the cosignature is sent, even when r0 answers an error (review 96a)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0w-'));
    const key = path.join(dir, 'k'), st1 = path.join(dir, 's1'), st2 = path.join(dir, 's2');
    let relay = 0;
    const counting = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) relay++; return f(u, i); }) as typeof fetch;
    const go = (st: string, ff: typeof fetch) => { const out: string[] = []; return main(['witness', '--key', key, '--state', st, '--name', 'w2', '--api', API], (x) => out.push(x), ff).then((code) => ({ code, text: out.join('\n') })); };
    expect((await go(st1, counting)).code).toBe(0);
    const n = relay; // the last relay request of a round is the cosignature
    let k = 0;
    const failLast = (async (u: any, i?: any) => { if (String(u).endsWith('/relay') && ++k === n) return new Response('no', { status: 502 }); return f(u, i); }) as typeof fetch;
    const r = await go(st2, failLast);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error/);
    expect(JSON.parse(fs.readFileSync(st2, 'utf8'))).toEqual(JSON.parse(fs.readFileSync(st1, 'utf8'))); // saved anyway
  });

  it('verify-evidence: redoes a recorded real attestation offline; a changed file fails', async () => {
    const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`../../attest/test/fixtures/${n}`, import.meta.url), 'utf8'));
    const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json'), nras = fx('nras-qwen.json');
    const e = { v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce,
      capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral, nras: { response: nras.nras, jwks: nras.jwks } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ev-'));
    fs.writeFileSync(path.join(dir, 'ev.json'), JSON.stringify(e));
    const ok = await run('verify-evidence', path.join(dir, 'ev.json'));
    expect(ok.code).toBe(0);
    expect(ok.text).toMatch(/Qwen\/Qwen3.8-27B via near-ai: (verified|degraded) \(judged as at the time of the answer, offline\)/);
    expect(ok.text).not.toMatch(/\[FAIL\]/);
    const j = JSON.parse((await run('verify-evidence', path.join(dir, 'ev.json'), '--json')).text);
    expect(j.checks.every((c: any) => !/browser/.test(c.by))).toBe(true);
    expect(j.checks.find((c: any) => c.id === 'gpu')?.status ?? 'pass').toBe('pass');
    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ ...e, nonce: 'ab'.repeat(32) }));
    const bad = await run('verify-evidence', path.join(dir, 'bad.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] Quote was generated just now/);
    expect((await run('verify-evidence')).code).toBe(2);
  });

  it('X402-notary: verify-notary looks a hash up in r0\'s batch list; a note with a wrong signature fails', async () => {
    const { makeNotaryNote, signNotaryNote } = await import('../../attest/src/notary.ts');
    const h = '0x' + 'ab'.repeat(32);
    const p = await run('verify-notary', h);
    expect(p.code).toBe(1);
    expect(p.text).toMatch(/\[warn\] Not in a batch on the chain yet|\[FAIL\] Could not check/);
    expect(p.text).toMatch(/does not show who made the work/);
    const s = signNotaryNote(makeNotaryNote(h, { receivedAt: new Date(), batchDue: new Date(), proofBase: 'x', chainId: 8453 }), '66'.repeat(32));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-not-'));
    fs.writeFileSync(path.join(dir, 'n.json'), JSON.stringify({ ...s, note: { ...s.note, receivedAt: '2020-01-01T00:00:00.000Z' } }));
    const bad = await run('verify-notary', path.join(dir, 'n.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] Note signed by the key/);
    expect((await run('verify-notary')).code).toBe(2);
  });

  it('X402-report: a report written through the SDK against the gateway passes verify-report; a changed fact fails', async () => {
    const { sdkWriter, writeReport, RunCounter } = await import('../../gateway/src/reportSale.ts');
    const { prepareToken } = await import('../../attest/src/credits.ts');
    const { chat } = await import('../src/sdk.ts');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-rep-'));
    const facts = { address: '0x' + 'ab'.repeat(20), chainId: 8453, block: 30_000_000, readAt: '2026-12-25T15:00:00.000Z', subject: 'contract' as const,
      facts: [{ label: 'Code size', value: '5 bytes', source: 'test node' }], flags: [] };
    const tokens = async (n: number) => {
      const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(appDeps.issuer.publicKeyBytes)));
      const resps = await appDeps.issuer.issue(pend.map((p: any) => p.request));
      return Promise.all(pend.map((p: any, i: number) => p.finalize(resps[i])));
    };
    const w = sdkWriter({ api: API, tokens, models: [cfg.models[0].id], chat: ((p: any) => chat({ ...p, fetchImpl: f, strict: false /* the demo enclave is not 'verified' in full */ })) as any });
    const out: any = await writeReport(facts, w, new RunCounter(path.join(dir, 'runs.json')));
    if (!out.ok) throw new Error(out.error);
    expect(out.body.receipt.content.messages[1].content).toMatch(/Code size: 5 bytes/);
    fs.writeFileSync(path.join(dir, 'r.json'), JSON.stringify(out.body));
    const ok = await run('verify-report', path.join(dir, 'r.json'));
    expect(ok.text).toMatch(/\[ ok \] The facts, the rules and the text are exactly what the receipt covers/);
    expect(ok.text).toMatch(/does not prove the report is right/);
    expect(ok.code).toBe(0);
    const t = structuredClone(out.body); t.report.facts.facts[0].value = '50 bytes';
    fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify(t));
    const bad = await run('verify-report', path.join(dir, 't.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] The facts.*\n.*differ from what the receipt says/);
    expect((await run('verify-report')).code).toBe(2);
  });

  it('X402-check: verify-check repeats a paid machine check offline; a changed outcome or another key fails', async () => {
    const { runMachineCheck } = await import('../../gateway/src/machineCheck.ts');
    const { sha256: h } = await import('@noble/hashes/sha2.js');
    const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`../../attest/test/fixtures/${n}`, import.meta.url), 'utf8'));
    const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json'), nras = fx('nras-qwen.json');
    const nonce = report.model_attestations[0].request_nonce;
    const s = await runMachineCheck({ mode: 'evidence', model: 'Qwen/Qwen3.8-27B', nonce, report }, {
      upstream: { models: () => [], report: async () => ({ status: 500, contentType: '', body: new Uint8Array() }) }, engineBlocks: () => [],
      amdKds: async () => { throw new Error('none'); }, fetchCollateral: async (q) => col.collateral[bytesToHex(h(q))],
      fetchImpl: (async (u: string) => new Response(JSON.stringify(/jwks/.test(u) ? nras.jwks : nras.nras))) as any,
      nowS: () => col.recordedAt, build: 'test', secret: () => '33'.repeat(32),
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-chk-'));
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify(s));
    const ok = await run('verify-check', path.join(dir, 'c.json'), '--key', s.signature.key);
    expect(ok.code).toBe(0);
    expect(ok.text).toMatch(/Qwen\/Qwen3.8-27B via near-ai, checked by r0's server at .*: (verified|degraded) \(\d+ passed, \d+ warnings, \d+ not checked, 0 failed\)/);
    expect(ok.text).toMatch(/\[ ok \] Every check repeated here, offline.*same outcomes/);
    expect(ok.text).toMatch(/^OK: /m);
    const noPin = await run('verify-check', path.join(dir, 'c.json'));
    expect(noPin.code).toBe(0);
    expect(noPin.text).toMatch(/find it in r0's key log \(kind check-key\)/);
    expect((await run('verify-check', path.join(dir, 'c.json'), '--key', 'ab'.repeat(32))).code).toBe(1);
    const t = JSON.parse(JSON.stringify(s)); t.check.checks[0].outcome = t.check.checks[0].outcome === 'failed' ? 'passed' : 'failed';
    fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify(t));
    const bad = await run('verify-check', path.join(dir, 't.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] Signed by the key/);
    expect(bad.text).toMatch(/NOT OK/);
    expect((await run('verify-check')).code).toBe(2);
  });

  it('ear: r0\'s signed results check out against the key in /config and the key log; verify-enclave --ear prints or signs one', async () => {
    const r = await run('ear');
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/\[warn\] r0-demo\/demo\/llama-sim: warning/);
    expect(r.text).toMatch(/hardware 2/);
    expect((await run('keylog')).text).toMatch(/\[ ok \] Keys r0 gave this device.*\n.*attestation result key/);
    const e = await run('verify-enclave', '--ear');
    expect(JSON.parse(e.text)).toMatchObject({ eat_profile: 'tag:ietf.org,2026:rats/ear#04', ear_status: 'warning', ear_verifier_id: { developer: 'this computer' } });
    const kf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ear-')), 'ear.key');
    const s = await run('verify-enclave', '--ear', '--ear-key', kf);
    const [jwt, note] = s.text.split('\n');
    const pk = note.match(/public key ([0-9a-f]{64})/)![1];
    expect(verifyEar(jwt, pk).submods).toHaveProperty(['r0-demo/demo/llama-sim']);
  });

  it('verify: a full proof file checks the receipt, redoes the attestation offline, and that both belong together', async () => {
    const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`../../attest/test/fixtures/${n}`, import.meta.url), 'utf8'));
    const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json');
    const e = { v: 1 as const, kind: 'r0-attestation-evidence' as const, format: 'near' as const, provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce, capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral };
    const id = (await replayEvidence(e)).identity!;
    const core = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: id.quoteHash ?? '', e2eeKey: id.e2eeKey, verifiedAt: e.capturedAt, answeredAt: e.capturedAt, chatId: '', contentHash: 'c'.repeat(64), requestHash: 'e'.repeat(64), responseHash: 'f'.repeat(64), demo: false };
    const o = { relayUrl: API + '/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    const s = await ohttpJson(o, 'POST', '/receipts', core);
    expect(s.status).toBe(200);
    const receipt = { core, receiptHash: s.data.receiptHash, r0: s.data.r0, r0pq: s.data.r0pq };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-proof-'));
    fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify(makeBundle(receipt as any, e)));
    const ok = await run('verify', path.join(dir, 'p.json'));
    expect(ok.code).toBe(0);
    expect(ok.text).toMatch(/\[ ok \] The evidence is the check this receipt was made from/);
    expect(ok.text).toMatch(/\[ ok \] Hardware quote is signed by Intel/);
    expect(ok.text).toMatch(/\[ ok \] Signed by the r0 receipt key/);
    expect(ok.text).toMatch(/Proof is valid\./);
    // evidence from another check (here: claimed for another model) does not fit this receipt
    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(makeBundle(receipt as any, { ...e, model: 'other/model' })));
    const bad = await run('verify', path.join(dir, 'bad.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] The evidence is the check this receipt was made from\n.*model Qwen\/Qwen3.8-27B vs other\/model/);
  });

  it('verify: a chat audit file checks every answer; one bad answer fails the file', async () => {
    const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`../../attest/test/fixtures/${n}`, import.meta.url), 'utf8'));
    const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json');
    const e = { v: 1 as const, kind: 'r0-attestation-evidence' as const, format: 'near' as const, provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce, capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral };
    const id = (await replayEvidence(e)).identity!;
    const o = { relayUrl: API + '/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    const sign = async (core: any) => { const s = await ohttpJson(o, 'POST', '/receipts', core); expect(s.status).toBe(200); return { core, receiptHash: s.data.receiptHash, r0: s.data.r0, r0pq: s.data.r0pq }; };
    const base = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: id.quoteHash ?? '', e2eeKey: id.e2eeKey, verifiedAt: e.capturedAt, chatId: '', contentHash: 'd'.repeat(64), requestHash: 'e'.repeat(64), responseHash: 'f'.repeat(64), demo: false };
    const a1 = await sign({ ...base, answeredAt: '2026-12-19T10:01:00Z' });
    const a2 = await sign({ ...base, answeredAt: '2026-12-19T10:02:00Z' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-audit-'));
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(makeChatProof([{ receipt: a1 as any, evidence: e }, { receipt: a2 as any, evidence: e }])));
    const ok = await run('verify', path.join(dir, 'a.json'));
    expect(ok.code).toBe(0);
    expect(ok.text).toMatch(/\[ ok \] answer 1: Qwen\/Qwen3.8-27B/);
    expect(ok.text).toMatch(/All 2 answers pass, 2 with warnings/); // the receipts are not anchored yet: a warning
    const cp = makeChatProof([{ receipt: a1 as any, evidence: e }, { receipt: { ...a2, core: { ...a2.core, model: 'x/y' } } as any, evidence: e }]);
    fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(cp));
    const bad = await run('verify', path.join(dir, 'b.json'));
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/\[FAIL\] answer 2: x\/y/);
    expect(bad.text).toMatch(/1 of 2 answers failed a check\./);
  });
});

describe('r0 chat (item 62)', () => {
  it('item 147: a fresh tag per question, and none with --no-cache-salt', async () => {
    // the simulated model reports the tag it received ("cache test")
    const tag = (t: string) => /started with this chat's cache tag ([0-9a-f]{24})/.exec(t)?.[1];
    const a = await run('chat', 'cache test');
    const b = await run('chat', 'cache test');
    expect(tag(a.text)).toMatch(/^[0-9a-f]{24}$/);
    expect(tag(b.text)).not.toBe(tag(a.text));
    expect((await run('chat', '--no-cache-salt', 'cache test')).text).toMatch(/The request did not start with a cache tag\./);
  });
  it('SALT-echo: an answer that repeats the tag line is printed without it; the receipt keeps the raw answer and verifies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-echo-'));
    const rf = path.join(dir, 'receipt.json');
    const r = await run('chat', '--receipt', rf, 'echo tag test');
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/This is \*\*demo mode\*\*/);
    expect(r.text).not.toMatch(/\[chat tag/);
    const rec = JSON.parse(fs.readFileSync(rf, 'utf8'));
    expect(rec.content.answer).toMatch(/^\[chat tag [0-9a-f]{24}: random, not part of the conversation\]\n\nThis is/);
    expect((await run('verify', rf)).code).toBe(0);
  });
  it('checks the enclave and key log, sends end to end encrypted, prints the answer, saves a receipt r0 verify accepts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-chat-'));
    const rf = path.join(dir, 'receipt.json'), st = path.join(dir, 'state.json');
    const r = await run('chat', '--receipt', rf, '--state', st, 'hello from the command line');
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/^demo\/[\w-]+ \(r0 demo\)|^demo\//);
    expect(r.text).toMatch(/key log checked/);
    expect(r.text).toMatch(/receipt saved to .*receipt\.json/);
    const rec = JSON.parse(fs.readFileSync(rf, 'utf8'));
    // item 147 / review 149: the receipt holds exactly the question, not the prompt-cache tag
    expect(rec.content.messages).toEqual([{ role: 'user', content: 'hello from the command line' }]);
    expect(rec.core.checked).toBeTruthy();
    expect(JSON.parse(fs.readFileSync(st, 'utf8')).size).toBeGreaterThan(0);
    const v = await run('verify', rf);
    expect(v.code).toBe(0);
    expect(v.text).toMatch(/Receipt is valid/);
    expect(v.text).toMatch(/The conversation in this file matches the receipt/);
  });

  it('chat --strict sends nothing to a demo enclave and says why (item 93)', async () => {
    const t = await run('chat', '--strict', 'do not send this');
    expect(t.code).toBe(1);
    expect(t.text).toMatch(/^Strict mode: not every check passed \(this is a simulated \(demo\) enclave\), so nothing was sent\./);
    expect(t.text).not.toMatch(/Answer|receipt saved/);
    const j = JSON.parse((await run('chat', '--strict', '--json', 'do not send this')).text);
    expect(j).toMatchObject({ sent: false, refused: 'strict: this is a simulated (demo) enclave' });
    expect(j.answer).toBeUndefined();
  });

  it('--json, and refuses a model that is not offered', async () => {
    const j = await run('chat', '--json', 'one more');
    expect(j.code).toBe(0);
    const o = JSON.parse(j.text);
    expect(o.sent).toBe(true);
    expect(o.answer.length).toBeGreaterThan(0);
    expect(o.relay.requestBytes).toBeGreaterThan(1000);
    const bad = await run('chat', '--model', 'openai/gpt-4o', 'hi');
    expect(bad.code).toBe(1);
    expect(bad.text).toMatch(/not offered/);
    expect((await run('chat')).code).toBe(2);
  });

  it('sends nothing when the key log does not match what this computer saw before', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-chat-'));
    const st = path.join(dir, 'state.json');
    fs.writeFileSync(st, JSON.stringify({ size: 1, root: 'ab'.repeat(32) }));
    const r = await run('chat', '--state', st, 'should not be sent');
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/a check failed, so nothing was sent/);
  });
});

describe('r0 chat file handling (review 65b)', () => {
  it('an existing receipt file becomes readable by its owner only; a broken state file sends nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-chat-'));
    const rf = path.join(dir, 'old.json');
    fs.writeFileSync(rf, '{}', { mode: 0o644 });
    const r = await run('chat', '--receipt', rf, 'hello again');
    expect(r.code).toBe(0);
    expect(fs.statSync(rf).mode & 0o777).toBe(0o600);
    const st = path.join(dir, 'state.json');
    fs.writeFileSync(st, '{"size": 3, "ro');
    const b = await run('chat', '--state', st, 'not sent');
    expect(b.code).toBe(2);
    expect(b.text).toMatch(/not a saved key log head .*nothing was sent/);
  });
});

describe('standard checkpoint (item 67)', () => {
  it('r0 keylog verifies the checkpoint against the log', async () => {
    const r = await run('keylog');
    expect(r.code).toBe(0);
    expect(r.text).toMatch(new RegExp(`\\[ ok \\] r0's standard checkpoint matches its key log[\\s\\S]*test\\.r0\\.example/keylog, ${keylog.size} entries`));
    const note = keylog.checkpoint()!;
    expect(note.split('\n').slice(0, 2)).toEqual(['test.r0.example/keylog', String(keylog.size)]);
  });
  it('a forged, unlogged, wrong-origin or wrong-root checkpoint fails; a newer one without a consistency proof fails (review 69a)', () => {
    const entries = keylog.list();
    const ok = checkpointCheck({ note: keylog.checkpoint()!, vkey: cpKey, entries, by: 't' });
    expect(ok.status).toBe('pass');
    const other = ed25519.utils.randomSecretKey();
    const forged = signNote(checkpointText('test.r0.example/keylog', entries.length, new Uint8Array(32)), 'test.r0.example/keylog', other);
    expect(checkpointCheck({ note: forged, vkey: cpKey, entries, by: 't' }).status).toBe('fail');
    const wrongRoot = signNote(checkpointText('test.r0.example/keylog', entries.length, new Uint8Array(32)), 'test.r0.example/keylog', cpSecret);
    expect(checkpointCheck({ note: wrongRoot, vkey: cpKey, entries, by: 't' }).detail).toMatch(/differs from the verified log/);
    expect(checkpointCheck({ note: keylog.checkpoint()!, vkey: cpKey, entries: entries.filter((e) => e.kind !== 'checkpoint-key'), by: 't' }).detail).toMatch(/not in the key log/);
    const newer = signNote(checkpointText('test.r0.example/keylog', entries.length + 5, new Uint8Array(32)), 'test.r0.example/keylog', cpSecret);
    expect(checkpointCheck({ note: newer, vkey: cpKey, entries, by: 't' }).status).toBe('fail');
  });
});

describe('r0 chat reasoning (item 71)', () => {
  it('hides reasoning by default and says so; --reasoning prints it; a reasoning-only answer is explained; --json carries it', async () => {
    const a = await run('chat', 'think first #reasoning');
    expect(a.code).toBe(0);
    expect(a.text).toMatch(/\(the model also reasoned, 17 words; add --reasoning to see it\)/);
    expect(a.text).not.toMatch(/The user asks a short question/);
    const b = await run('chat', '--reasoning', 'think first #reasoning');
    expect(b.text).toMatch(/Reasoning:\nThe user asks a short question\. I will think about it step by step before I answer\.\n\nAnswer:\n/);
    const c = await run('chat', 'only think #reasoning-only');
    expect(c.text).toMatch(/\(the model used its output on reasoning and gave no answer; add --reasoning to see it\)/);
    const j = JSON.parse((await run('chat', '--json', 'x #reasoning')).text);
    expect(j.reasoning).toMatch(/^The user asks/);
    expect(JSON.parse((await run('chat', '--json', 'plain')).text).reasoning).toBeUndefined();
  });
});

describe('rotated relay keys are checked before the retry (item 75)', () => {
  const KEY_PROBLEM = () => new Response(JSON.stringify({ type: 'https://iana.org/assignments/http-problem-types#ohttp-key', title: 'unknown key' }), { status: 400, headers: { 'content-type': 'application/problem+json' } });
  /** A fetch that, once credits were claimed (just before the message goes out), rejects the next relay request as an
   *  unknown key and from then on answers with `after` (the same gateway, or one holding a key of its own). */
  function rotating(after: typeof fetch) {
    let armed = false, rejected = 0, configs = 0, relayedAfter = 0;
    const g = (async (u: any, init?: any) => {
      const url = String(u);
      if (url.endsWith('/credits/free')) armed = true;
      if (armed && url.endsWith('/relay') && !rejected) { rejected++; return KEY_PROBLEM(); }
      if (rejected) { if (url.endsWith('/config')) configs++; if (url.endsWith('/relay')) relayedAfter++; return after(u, init); }
      return f(u, init);
    }) as typeof fetch;
    return { g, stats: () => ({ rejected, configs, relayedAfter }) };
  }
  it('a new key that is in the public key log: checked, then the message is retried and answered', async () => {
    const { chat } = await import('../src/sdk.ts');
    const r = rotating(f);
    const res = await chat({ api: API, fetchImpl: r.g, question: 'hello after rotation' });
    expect(res.sent).toBe(true);
    expect(r.stats().rejected).toBe(1);
    expect(r.stats().configs).toBeGreaterThanOrEqual(1);
  });
  it('a new key that is not in the log: nothing is sent, and the reason says so', async () => {
    const { chat } = await import('../src/sdk.ts');
    const gk2 = await loadOrCreateGatewayKey();
    let reached = 0;
    const app2 = createApp({ ...appDeps, gatewayKey: gk2 } as any);
    const f2 = inProcessFetch(app2.handle, 'cli-user');
    const spy = (async (u: any, init?: any) => { if (String(u).endsWith('/relay')) reached++; return f2(u, init); }) as typeof fetch;
    const r = rotating(spy);
    await expect(chat({ api: API, fetchImpl: r.g, question: 'must not be sent' })).rejects.toThrow(/new relay key that failed the public key log check/);
    // Only the key log check went to the new key's gateway: head, entries, checkpoint (never the message itself).
    expect(r.stats().rejected).toBe(1);
    expect(reached).toBeGreaterThan(0);
  });
  it('a gateway that keeps rejecting keys cannot make the check loop', async () => {
    const { chat } = await import('../src/sdk.ts');
    const always = (async (u: any, init?: any) => (String(u).endsWith('/relay') ? KEY_PROBLEM() : f(u, init))) as typeof fetch;
    const r = rotating(always);
    await expect(chat({ api: API, fetchImpl: r.g, question: 'x' })).rejects.toThrow(/could not be checked against its public key log/);
  });
});

describe('receipts cover the reasoning (item 76)', () => {
  it('a reasoning answer\'s receipt verifies with its reasoning; changed or removed reasoning fails; an answer without reasoning has no such check', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-rs-'));
    const file = path.join(dir, 'r.json');
    expect((await run('chat', '--receipt', file, 'think first #reasoning')).code).toBe(0);
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(rec.core.reasoningHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.content.reasoning).toMatch(/^The user asks/);
    const st = async (f2: string) => { const r = await run('verify', f2, '--json'); return { code: r.code, s: Object.fromEntries(JSON.parse(r.text).checks.map((c: any) => [c.id, c.status])) }; };
    const ok = await st(file);
    expect(ok.s.reasoning).toBe('pass');
    expect(ok.s.content).toBe('pass');
    const changed = path.join(dir, 'changed.json');
    fs.writeFileSync(changed, JSON.stringify({ ...rec, content: { ...rec.content, reasoning: rec.content.reasoning + ' (edited)' } }));
    const c = await st(changed);
    expect(c.s.reasoning).toBe('fail'); expect(c.code).toBe(1);
    const removed = path.join(dir, 'removed.json');
    fs.writeFileSync(removed, JSON.stringify({ ...rec, content: { messages: rec.content.messages, answer: rec.content.answer } }));
    expect((await st(removed)).s.reasoning).toBe('fail');
    const plainFile = path.join(dir, 'plain.json');
    await run('chat', '--receipt', plainFile, 'no reasoning here');
    const plain = JSON.parse(fs.readFileSync(plainFile, 'utf8'));
    expect(plain.core.reasoningHash).toBeUndefined();
    expect((await st(plainFile)).s.reasoning).toBeUndefined();
  });
});

describe('r0 chat - (item 80)', () => {
  const runIn = async (input: string, ...a: string[]) => { const out: string[] = []; const code = await main([...a, '--api', API], (s) => out.push(s), f, async () => input); return { code, text: out.join('\n') }; };
  it('reads the question from standard input; the receipt holds exactly that question', async () => {
    expect(parseArgs(['chat', '-']).pos).toEqual(['-']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-in-'));
    const file = path.join(dir, 'r.json');
    const r = await runIn('a question that should not be in shell history\n', 'chat', '--receipt', file, '-');
    expect(r.code).toBe(0);
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(rec.content.messages).toEqual([{ role: 'user', content: 'a question that should not be in shell history' }]);
  });
  it('empty standard input sends nothing (exit 2); a literal "-" among other words is just text', async () => {
    const e = await runIn('  \n', 'chat', '-');
    expect(e.code).toBe(2);
    expect(e.text).toMatch(/standard input was empty; nothing was sent/);
    let read = false;
    const out: string[] = [];
    const code = await main(['chat', '--json', 'a', '-', 'b', '--api', API], (s) => out.push(s), f, async () => { read = true; return 'x'; });
    expect(code).toBe(0);
    expect(read).toBe(false);
  });
});

describe('review 80a: the rotation check keeps the saved head and the signer', () => {
  const KEY_PROBLEM = () => new Response(JSON.stringify({ type: 'https://iana.org/assignments/http-problem-types#ohttp-key', title: 'unknown key' }), { status: 400, headers: { 'content-type': 'application/problem+json' } });
  const rotateTo = (after: typeof fetch) => {
    let armed = false, rejected = false;
    return (async (u: any, init?: any) => {
      const url = String(u);
      if (url.endsWith('/credits/free')) armed = true;
      if (armed && url.endsWith('/relay') && !rejected) { rejected = true; return KEY_PROBLEM(); }
      return rejected ? after(u, init) : f(u, init);
    }) as typeof fetch;
  };
  it('a rewritten log (same signer, logs the new key) fails against the head this computer saved', async () => {
    const { chat } = await import('../src/sdk.ts');
    const first = await chat({ api: API, fetchImpl: f, question: 'first' });
    expect(first.sent).toBe(true);
    const seen = first.keyLog.accept;
    expect(seen).toBeTruthy();
    // A second log, signed by the same receipt key, that lists another gateway key: history differs from `seen`.
    const gk2 = await loadOrCreateGatewayKey();
    const kl2 = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-kl2-')), 'keylog.json'), { address: bookRef.signer, sign: (m: string) => bookRef.signText(m) });
    for (const k of gatewayKeys(gk2)) kl2.add('ohttp-key', bytesToHex(k.config));
    kl2.add('credit-issuer-key', cfg.issuerKey); kl2.add('receipt-signer', cfg.receiptSigner); kl2.add('receipt-pq-key', cfg.receiptPqKeyId); kl2.add('ear-key', cfg.earKey);
    kl2.checkpointSigner = keylog.checkpointSigner; kl2.add('checkpoint-key', cfg.checkpointKey);
    const app2 = createApp({ ...appDeps, gatewayKey: gk2, extraRoutes: { ...appDeps.extraRoutes, ...kl2.routes() } } as any);
    const f2 = inProcessFetch(app2.handle, 'cli-user');
    await expect(chat({ api: API, fetchImpl: rotateTo(f2), question: 'must not be sent', keyLogSeen: seen })).rejects.toThrow(/failed the public key log check/);
  });
  it('a new configuration that also names a new log signer is refused before any check', async () => {
    const { chat } = await import('../src/sdk.ts');
    const swapped = (async (u: any, init?: any) => {
      if (!String(u).endsWith('/config')) return f(u, init);
      const j = await (await f(u, init)).json();
      return new Response(JSON.stringify({ ...j, receiptSigner: '0x' + '22'.repeat(20) }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await expect(chat({ api: API, fetchImpl: rotateTo(swapped), question: 'x' })).rejects.toThrow(/together with other new keys \(receiptSigner\)/);
  });
});

describe('r0 keys (item 89)', () => {
  it('prints the relay keys with lifetimes and checks them against /config and the key log', async () => {
    const { KeyRing } = await import('../../gateway/src/keyRing.ts');
    const t = Date.now();
    const ring = await KeyRing.open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ring-')), 'k.json'), { now: () => t, onNew: (k) => keylog.add('ohttp-key', bytesToHex(k.config)) });
    const app = createApp({ ...appDeps, keyRing: ring } as any);
    const g = inProcessFetch(app.handle, 'cli-keys');
    const out: string[] = [];
    const code = await main(['keys', '--api', API], (s) => out.push(s), g);
    const text = out.join('\n');
    expect(code).toBe(0);
    expect(text).toMatch(/relay key \d+ \(X25519 \+ ML-KEM-768\): valid from .* UTC until .* UTC, 25 h left/);
    expect(text).toMatch(/relay key \d+ \(X25519\): valid from/);
    for (const l of ['standard binary format', "matches the keys in r0's configuration", 'agree with the readable ones', 'inside its lifetime now', "in r0's public key log"]) expect(text).toContain(l);
    expect(text).not.toMatch(/FAIL|✗/i);
    // A gateway whose binary list disagrees with /config fails the command.
    const lying = (async (u: any, i?: any) => {
      const r = await g(u, i);
      if (!String(u).endsWith('/ohttp-keys-ext')) return r;
      const b = new Uint8Array(await r.arrayBuffer()); b[b.length - 1] ^= 1;
      return new Response(b, { status: 200, headers: { 'content-type': 'application/ohttp-keys-ext-00' } });
    }) as typeof fetch;
    const out2: string[] = [];
    expect(await main(['keys', '--api', API, '--json'], (s) => out2.push(s), lying)).toBe(1);
    const j = JSON.parse(out2.join('\n'));
    expect(j.checks.find((c: any) => c.id === 'keys-ext-config').status).toBe('fail');
    expect(j.retried).toBe(true); // a lasting difference fails after one retry
    // review 97g: a rotation between the two requests (only the first key list differs) passes on the retry
    let lists = 0;
    const rotating = (async (u: any, i?: any) => (String(u).endsWith('/ohttp-keys-ext') && lists++ === 0 ? lying(u, i) : g(u, i))) as typeof fetch;
    const out3: string[] = [];
    expect(await main(['keys', '--api', API, '--json'], (s) => out3.push(s), rotating)).toBe(0);
    expect(JSON.parse(out3.join('\n')).retried).toBe(true);
  });
});

describe('r0 sync-delete (item 100)', () => {
  it('deletes the synced copy with only the code, read from standard input or a file, never from argv', async () => {
    const { SyncStore, ERASE_HOLD_MS } = await import('../../gateway/src/syncStore.ts');
    const { newSyncCode, syncKeys } = await import('../../attest/src/sync.ts');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-sync-'));
    let t = Date.now();
    const store = new SyncStore(dir, () => t);
    const app = createApp({ ...appDeps, extraRoutes: { ...appDeps.extraRoutes, ...store.routes() } } as any);
    const g = inProcessFetch(app.handle, 'cli-sync');
    const code = newSyncCode(), k = syncKeys(code);
    const o = { relayUrl: API + '/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: g };
    expect((await ohttpJson(o, 'POST', '/sync/push', { id: k.id, auth: k.auth, records: [{ k: '0'.repeat(32), v: 'a.b' }] })).status).toBe(200);
    expect(fs.readdirSync(dir).filter((x) => x.endsWith('.json')).length).toBe(1);
    const out: string[] = [];
    expect(await main(['sync-delete', code, '--api', API], (s) => out.push(s), g)).toBe(2); // the code on the command line is refused
    expect(out.join('\n')).toMatch(/usage: r0 sync-delete -/);
    expect(await main(['sync-delete', '-', '--api', API], (s) => out.push(s), g, async () => 'not a code\n')).toBe(2);
    expect(out.at(-1)).toMatch(/That is not a sync code/);
    expect(await main(['sync-delete', '-', '--api', API], (s) => out.push(s), g, async () => code + '\n')).toBe(0);
    expect(out.at(-1)).toMatch(/^Deleted: r0's server no longer has the encrypted synced copy/);
    expect(fs.readdirSync(dir).filter((x) => x.endsWith('.json')).length).toBe(0);
    const file = path.join(dir, 'code.txt'); fs.writeFileSync(file, code);
    expect(await main(['sync-delete', '--code-file', file, '--api', API, '--json'], (s) => out.push(s), g)).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ deleted: false, sent: true, gone: true });
    // review 106: --state saves the log head (and a head this computer saw that is not in the log stops the delete)
    const st = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-state-')), 'head.json');
    expect(await main(['sync-delete', '--state', st, '--code-file', file, '--api', API], () => {}, g)).toBe(0);
    const head = JSON.parse(fs.readFileSync(st, 'utf8'));
    expect(head.size).toBeGreaterThan(0);
    fs.writeFileSync(st, JSON.stringify({ ...head, size: head.size + 50 }));
    const o3: string[] = [];
    expect(await main(['sync-delete', '--state', st, '--code-file', file, '--api', API], (s) => o3.push(s), g), o3.join('\n')).toBe(1);
    // a key log that does not verify: the code is not sent
    let pushes = 0;
    const bad = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) pushes++; const r = await g(u, i); if (!String(u).endsWith('/config')) return r; const j = await r.json(); return new Response(JSON.stringify({ ...j, receiptSigner: '0x' + '33'.repeat(20) }), { headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
    const { syncDelete } = await import('../src/sdk.ts');
    t += ERASE_HOLD_MS + 1; // past the delete hold (review 110)
    expect((await ohttpJson(o, 'POST', '/sync/push', { id: k.id, auth: k.auth, records: [{ k: '0'.repeat(32), v: 'a.b' }] })).status).toBe(200);
    const res = await syncDelete({ api: API, fetchImpl: bad, code });
    expect(fs.readdirSync(dir).filter((x) => x.endsWith('.json')).length).toBe(1); // the mailbox is still there
    expect(res.sent).toBe(false);
    expect(res.error).toMatch(/so the sync code was not sent/);
    expect(pushes).toBeGreaterThan(0); // only key log reads went through the relay
  });
});

describe('r0 verify-download (item 99)', () => {
  it('passes for a file whose SHA-256 is a logged download, fails for any other file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-dl-'));
    const good = path.join(dir, 'r0.mjs'), bad = path.join(dir, 'r0-changed.mjs');
    fs.writeFileSync(good, 'console.log("published")\n'); fs.writeFileSync(bad, 'console.log("changed")\n');
    const { createHash } = await import('node:crypto');
    keylog.add('download', createHash('sha256').update(fs.readFileSync(good)).digest('hex'), 'r0.mjs (command line)');
    const out: string[] = [];
    expect(await main(['verify-download', good, '--api', API], (s) => out.push(s), f)).toBe(0);
    expect(out.join('\n')).toMatch(/This file is a download r0 published in its public key log[\s\S]*as r0\.mjs \(command line\)/);
    const out2: string[] = [];
    expect(await main(['verify-download', bad, '--api', API, '--json'], (s) => out2.push(s), f)).toBe(1);
    expect(JSON.parse(out2.join('\n')).check.detail).toMatch(/is not in the log: do not run this file/);
    expect(await main(['verify-download', '--api', API], () => {}, f)).toBe(2);
    // review 105a: --state keeps the log head, so a later check also proves the log only grew
    const st = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-state-')), 'head.json');
    expect(await main(['verify-download', '--state', st, good, '--api', API], () => {}, f)).toBe(0);
    const head = JSON.parse(fs.readFileSync(st, 'utf8'));
    expect(head.size).toBeGreaterThan(0);
    const out3: string[] = [];
    expect(await main(['verify-download', '--state', st, good, '--api', API], (s) => out3.push(s), f)).toBe(0);
    expect(out3.join('\n')).toMatch(/Note: this shows the file is in the log r0 showed you/);
    fs.writeFileSync(st, JSON.stringify({ ...head, size: head.size + 50 })); // a head this computer saw that is not in the log
    expect(await main(['verify-download', '--state', st, good, '--api', API], () => {}, f)).toBe(1);
  });
});

describe('the TLS certificate is checked against the key log (item 121)', () => {
  const HTTPS = 'https://gw/api';
  const cert = (sha: string) => ({ host: 'gw', certSha256: sha, spkiSha256: 'c'.repeat(64), notAfter: '2027-03-18T00:00:00.000Z' });
  it('passes a logged certificate, warns on another, and --strict refuses to send on the warning', async () => {
    const { verifyKeyLog, chat } = await import('../src/sdk.ts');
    const logged = 'd'.repeat(64);
    keylog.add('tls-cert', logged, `key ${'c'.repeat(64)} until 2027-03-18`);
    const good = await verifyKeyLog({ api: HTTPS, fetchImpl: f, tlsProbe: async () => cert(logged) });
    expect(good.ok).toBe(true);
    expect(good.tls?.status).toBe('pass');
    const bad = await verifyKeyLog({ api: HTTPS, fetchImpl: f, tlsProbe: async () => cert('e'.repeat(64)) });
    expect(bad.ok).toBe(true); // a warning, not a failed log
    expect(bad.tls?.status).toBe('warn');
    const refused = await chat({ api: HTTPS, fetchImpl: f, question: 'must not be sent', strict: true, tlsProbe: async () => cert('e'.repeat(64)) });
    expect(refused.sent).toBe(false);
    expect(refused.checks.find((c) => c.id === 'tls-cert')?.status).toBe('warn');
    // the demo enclave is refused in strict mode anyway; on a verified enclave the certificate warning alone refuses
    const { strictReason } = await import('../../attest/src/strict.ts');
    expect(strictReason({ state: 'verified', checks: [bad.tls!] })).toMatch(/TLS certificate .* warning/);
    const sent = await chat({ api: HTTPS, fetchImpl: f, question: 'hello', tlsProbe: async () => cert(logged) });
    expect(sent.sent).toBe(true);
    expect(sent.checks.find((c) => c.id === 'tls-cert')?.status).toBe('pass');
    // plain HTTP and a failing probe: no check in the chat's list, a stated reason in the key log result
    expect((await verifyKeyLog({ api: API, fetchImpl: f })).tls?.status).toBe('skip');
    const failed = await verifyKeyLog({ api: HTTPS, fetchImpl: f, tlsProbe: async () => { throw new Error('certificate has expired'); } });
    expect(failed.tls?.detail).toMatch(/could not be read \(certificate has expired\)/);
    // review 124: breaking only the probe connection must not switch the check off
    expect(failed.tls?.status).toBe('warn');
    const broken = await chat({ api: HTTPS, fetchImpl: f, question: 'x', strict: true, tlsProbe: async () => { throw new Error('reset'); } });
    expect(broken.checks.find((c) => c.id === 'tls-cert')?.status).toBe('warn');
  });
});

describe('r0 certs (item 122)', () => {
  it('compares the CT list with the key log, follows pages, and exits 1 on a certificate r0 did not log', async () => {
    const logged = 'd'.repeat(64);
    keylog.add('tls-cert', logged, `key ${'c'.repeat(64)} until 2027-03-18`);
    const seenUrls: string[] = [];
    const pages: Record<string, any[]> = {
      '': [{ id: '1', cert_sha256: logged, pubkey_sha256: 'c'.repeat(64), not_before: '2026-12-20T00:00:00Z', not_after: '2027-03-18T00:00:00Z' }],
      '1': [{ id: '2', cert_sha256: 'f'.repeat(64), pubkey_sha256: '9'.repeat(64), not_before: '2099-01-01T00:00:00Z', not_after: '2099-03-01T00:00:00Z' }],
      '2': [],
    };
    const g = (async (u: any, i?: any) => {
      const url = String(u);
      if (url.startsWith('https://api.certspotter.com/')) { seenUrls.push(url); const a = new URL(url).searchParams.get('after') ?? ''; return new Response(JSON.stringify(pages[a] ?? [])); }
      return f(u, i);
    }) as typeof fetch;
    const out: string[] = [];
    expect(await main(['certs', '--api', API, '--domain', 'app.r0.computer'], (s) => out.push(s), g)).toBe(1);
    const text = out.join('\n');
    expect(text).toMatch(/2 certificates in CT logs for app\.r0\.computer/);
    expect(text).not.toMatch(/is r0's own/);
    expect(text).toMatch(/ok   2026-12-20[^\n]*logged by r0/);
    expect(text).toMatch(/FAIL 2099-01-01[^\n]*NOT in r0's key log/);
    expect(seenUrls[0]).toMatch(/domain=app\.r0\.computer&match_wildcards=true&expand=dns_names$/);
    expect(seenUrls[1]).toMatch(/after=1/);
    // the same from a file, only the logged one: exit 0
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-ct-')), 'ct.json');
    fs.writeFileSync(file, JSON.stringify(pages['']));
    const out2: string[] = [];
    expect(await main(['certs', '--from', file, '--json', '--api', API], (s) => out2.push(s), f)).toBe(0);
    expect(JSON.parse(out2.join('\n')).certificates[0].status).toBe('logged');
    expect(await main(['certs', '--from', file, '--api', API], (s) => out2.push(s), f)).toBe(0);
    expect(out2.join('\n')).toMatch(/Every unexpired certificate for this name is r0's own/);
    // review 124: an empty CT answer cannot pass, and pages that do not advance fail
    fs.writeFileSync(file, '[]');
    const out3: string[] = [];
    expect(await main(['certs', '--from', file, '--api', API], (s) => out3.push(s), f)).toBe(1);
    expect(out3.join('\n')).toMatch(/Cannot judge: the CT search returned no certificate/);
    const stuck = (async (u: any, i?: any) => String(u).startsWith('https://api.certspotter.com/') ? new Response(JSON.stringify([{ id: '7', cert_sha256: logged }])) : f(u, i)) as typeof fetch;
    const out4: string[] = [];
    expect(await main(['certs', '--api', API], (s) => out4.push(s), stuck)).toBe(1);
    expect(out4.join('\n')).toMatch(/do not advance/);
    fs.writeFileSync(file, '{"not":"a list"}');
    expect(await main(['certs', '--from', file, '--api', API], () => {}, f)).toBe(2);
  });
});

describe('--plain-ohttp and --relay (item 125)', () => {
  it('runs the key log check and a chat with plain RFC 9458 messages through a separate relay URL', async () => {
    const posts: { url: string; type: string }[] = [];
    const g = (async (u: any, i: any = {}) => {
      const url = String(u);
      if (i.method === 'POST' && /relay\.example|\/relay$/.test(url)) posts.push({ url, type: String(i.headers?.['content-type'] ?? '') });
      return f(url.replace('https://relay.example/ohttp', API + '/gateway'), i);
    }) as typeof fetch;
    const out: string[] = [];
    expect(await main(['keylog', '--plain-ohttp', '--relay', 'https://relay.example/ohttp', '--api', API], (s) => out.push(s), g)).toBe(0);
    expect(posts.length).toBeGreaterThan(0);
    expect(posts.every((p) => p.url === 'https://relay.example/ohttp' && p.type === 'message/ohttp-req')).toBe(true);
    const out2: string[] = [];
    expect(await main(['chat', '--plain-ohttp', '--json', 'hello plain', '--api', API], (s) => out2.push(s), g)).toBe(0);
    expect(JSON.parse(out2.join('\n')).answer).toMatch(/demo mode/);
    expect(await main(['keylog', '--relay', 'ftp://x', '--api', API], () => {}, g)).toBe(2);
  });
});

describe('--relay with a saved configuration (review 127)', () => {
  it('makes no direct request to r0: config from the file, everything else through the relay', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0cli-cfg-'));
    const file = path.join(dir, 'config.json');
    expect(await main(['save-config', file, '--api', API], () => {}, f)).toBe(0);
    const direct: string[] = [];
    const g = (async (u: any, i: any = {}) => {
      const url = String(u);
      if (url.startsWith('https://relay.example/')) return f(API + '/gateway', i);
      direct.push(url);
      return f(url, i);
    }) as typeof fetch;
    const out: string[] = [];
    expect(await main(['keylog', '--relay', 'https://relay.example/ohttp', '--config', file, '--api', API], (s) => out.push(s), g)).toBe(0);
    expect(direct).toEqual([]);
    expect(await main(['keylog', '--config', path.join(dir, 'missing.json'), '--api', API], () => {}, g)).toBe(2);
  });
});
