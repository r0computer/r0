// Per-answer verification panel: rows from stored attestation checks + local receipt checks (real signatures).
import { describe, it, expect } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { privateKeyToAccount } from 'viem/accounts';
import { messageRows, anchorResult, overall, type Row } from '../src/lib/messagePanel.ts';
import { verifyReceiptLocal } from '../src/lib/receiptVerify.ts';
import { receiptHash, contentHash, reasoningHash, type Receipt, type ReceiptCore } from '../../attest/src/receipt.ts';
import { bytesToHex, randomBytes, enc } from '../../attest/src/bytes.ts';
import type { Msg, VerifySnap } from '../src/lib/chats.ts';

const R0_KEY = privateKeyToAccount(('0x' + '11'.repeat(32)) as `0x${string}`);
const PASS = ['report', 'quote', 'intel', 'debug', 'binding', 'fresh', 'ohttp-key', 'eventlog', 'mrtd', 'compose', 'code', 'gpu-nonce', 'gpu'];

function snap(over: Partial<VerifySnap> = {}, status: Record<string, 'pass' | 'fail' | 'warn' | 'skip'> = {}): VerifySnap {
  return {
    state: 'verified', summary: 'ok', measurement: '0x' + 'ab'.repeat(32), verifiedAt: '2026-12-19T10:00:00Z', provider: 'near-ai', gpuCount: 8,
    checks: [...PASS.map((id) => ({ id, status: status[id] ?? 'pass', label: `check ${id}`, detail: status[id] === 'warn' ? 'TCB status OutOfDate' : undefined })),
      { id: 'weights', status: status.weights ?? 'pass', label: 'check weights', detail: status.weights === 'skip' ? 'Named by the operator, not proven: x' : status.weights === 'warn' ? 'Qwen/Qwen3.8-27B is served as an adapter (LoRA) someone/lora on top of another model, in f' : 'Qwen/Qwen3.8-27B-FP8 at revision 017b9c7, served as Qwen/Qwen3.8-27B by engine in nearai/cvm-compose-files@e943baae:prod/p.yaml, whose SHA-256 the enclave signed in its deploy log. Downloaded inside the enclave' }],
    ...over,
  };
}

async function realReceipt(opts: { demo?: boolean; enclaveSig?: boolean; reasoning?: string } = {}): Promise<Receipt> {
  const sk = ed25519.utils.randomSecretKey();
  const pk = bytesToHex(ed25519.getPublicKey(sk));
  const salt = randomBytes(32);
  const messages = [{ role: 'user', content: 'hello' }];
  const core: ReceiptCore = {
    v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', measurement: '0x' + 'ab'.repeat(32), quoteHash: '0x' + 'cd'.repeat(32),
    e2eeKey: pk, verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:05Z', chatId: 'chat-1',
    contentHash: contentHash(salt, messages, 'hi there'), requestHash: 'aa'.repeat(32), responseHash: 'bb'.repeat(32), demo: !!opts.demo,
  };
  if (opts.reasoning) core.reasoningHash = reasoningHash(salt, opts.reasoning);
  if (opts.enclaveSig !== false) {
    const text = `${core.model}:${core.requestHash}:${core.responseHash}`;
    core.enclaveSig = { text, signature: bytesToHex(ed25519.sign(enc.encode(text), sk)), signing_key: pk, algo: 'ed25519' };
  }
  const rh = receiptHash(core);
  const signature = await R0_KEY.signMessage({ message: { raw: rh as `0x${string}` } });
  return { core, receiptHash: rh, r0: { signer: R0_KEY.address, signature }, salt: bytesToHex(salt), content: { messages, answer: 'hi there', ...(opts.reasoning ? { reasoning: opts.reasoning } : {}) } };
}

const msg = (verify: VerifySnap | undefined, receipt?: Receipt, extra: Partial<Msg> = {}): Msg =>
  ({ role: 'assistant', content: 'hi there', at: '2026-12-19T10:00:05Z', model: 'Qwen/Qwen3.8-27B', verify, receipt, ...extra });
const row = (rows: Row[], id: string) => rows.find((r) => r.id === id)!;

describe('per-answer verification panel', () => {
  it('fully verified answer: every row green with a plain sentence', async () => {
    const r = await realReceipt();
    const rows = messageRows(msg(snap(), r), await verifyReceiptLocal(r, R0_KEY.address), 'Not anchored yet.');
    expect(rows.map((x) => x.id)).toEqual(['model', 'measurement', 'intel', 'nvidia', 'encryption', 'signature', 'receipt', 'anchor']);
    for (const id of ['model', 'measurement', 'intel', 'nvidia', 'encryption', 'signature', 'receipt']) expect(row(rows, id).status, id).toBe('pass');
    expect(row(rows, 'nvidia').sentence).toMatch(/8 genuine GPUs/);
    expect(row(rows, 'intel').sentence).toMatch(/Intel signed the hardware report/);
    expect(row(rows, 'signature').sentence).toMatch(/enclave signed a hash of this exact request and answer/);
    expect(row(rows, 'anchor').status).toBe('skip');
    expect(overall(rows)).toBe('pass');
    for (const x of rows) expect(x.sentence.length, x.id).toBeLessThan(160);
  });

  it('U-identity: the Model row names the weights only when measured or signed configuration does', async () => {
    const r = await realReceipt();
    const rc = await verifyReceiptLocal(r, R0_KEY.address);
    expect(row(messageRows(msg(snap(), r), rc), 'model').sentence).toBe('Answered by Qwen/Qwen3.8-27B, served by near-ai. Weights: Qwen/Qwen3.8-27B-FP8 at 017b9c7, named in signed configuration.');
    const named = row(messageRows(msg(snap({}, { weights: 'skip' }), r), rc), 'model');
    expect(named.status).toBe('skip');
    expect(named.sentence).toMatch(/Named by the provider, not proven/);
    expect(row(messageRows(msg(snap({ provider: 'chutes', checks: snap().checks!.filter((c) => c.id !== 'weights') }), r), rc), 'model').status).toBe('skip'); // no weights check at all
    expect(row(messageRows(msg(snap({}, { weights: 'warn' }), r), rc), 'model').status).toBe('warn');
  });

  it('U-chutesorder: Chutes answers say plainly that pieces are not numbered; NEAR AI answers do not get the line', async () => {
    const r = await realReceipt();
    const rc = await verifyReceiptLocal(r, R0_KEY.address);
    const ch = messageRows(msg(snap({ provider: 'chutes' }), r), rc, 'Not anchored yet.');
    expect(ch.map((x) => x.id).slice(4, 6)).toEqual(['encryption', 'order']);
    expect(row(ch, 'order').status).toBe('skip');
    expect(row(ch, 'order').sentence).toMatch(/removed or moved on the way would not show/);
    expect(row(ch, 'order').sentence.length).toBeLessThan(160);
    expect(messageRows(msg(snap(), r), rc, 'Not anchored yet.').some((x) => x.id === 'order')).toBe(false);
  });
  it('U-chutesorder2: a Chutes answer whose pieces all carried the sealed count says moved pieces are caught', async () => {
    const r = await realReceipt();
    const rc = await verifyReceiptLocal(r, R0_KEY.address);
    const ch = messageRows({ ...msg(snap({ provider: 'chutes' }), r), counted: true }, rc, 'Not anchored yet.');
    expect(row(ch, 'order').status).toBe('pass');
    expect(row(ch, 'order').sentence).toMatch(/moved on the way would have been refused.*removed from the middle would still not show/);
    expect(row(ch, 'order').sentence.length).toBeLessThan(160);
  });

  it('C1: onchain anchor row: not checked, anchored with a Basescan link, queued, failed', async () => {
    const r = await realReceipt();
    const rc = await verifyReceiptLocal(r, R0_KEY.address);
    const a = (x?: Parameters<typeof messageRows>[4]) => row(messageRows(msg(snap(), r), rc, 'Base Sepolia (testnet)', undefined, x), 'anchor');
    expect(a().status).toBe('skip');
    expect(a().sentence).toMatch(/Not checked yet\. Receipt hashes are anchored in batches on Base Sepolia/);
    const tx = '0x' + '5'.repeat(64), root = '0x' + '6'.repeat(64);
    const ok = a(anchorResult({ state: 'anchored', chainId: 84532, time: 1797851000, batch: 12, block: 74670759, proof: { v: 1, chainId: 84532, contract: '0x', root, proof: [], tx } }));
    expect(ok).toMatchObject({ status: 'pass', href: `https://sepolia.basescan.org/tx/${tx}`, hrefText: 'Anchoring transaction on Basescan', detail: `root ${root}` });
    expect(ok.sentence).toMatch(/Anchored on Base Sepolia in batch 12, block 74,670,759.*stored on Base Sepolia \(a test network\)/);
    // MAIN1: batches since 2026-12-21 are on Base mainnet.
    const main = a(anchorResult({ state: 'anchored', chainId: 8453, time: 1797900000, batch: 0, block: 73516400, proof: { v: 1, chainId: 8453, contract: '0x', root, proof: [], tx } }));
    expect(main).toMatchObject({ status: 'pass', href: `https://basescan.org/tx/${tx}` });
    expect(main.sentence).toMatch(/Anchored on Base in batch 0, block 73,516,400\. The fingerprint of this receipt is part of a batch stored on Base on /);
    expect(main.sentence).not.toMatch(/test network/);
    expect(a(anchorResult({ state: 'pending', minutes: 7 }))).toMatchObject({ status: 'warn', sentence: expect.stringMatching(/Not anchored yet \(next batch in about 7 min\)/) });
    const bad = a(anchorResult({ state: 'mismatch', why: 'no batch contains it' }));
    expect(bad).toMatchObject({ status: 'fail', sentence: expect.stringMatching(/Does not match the chain/) }); expect(bad.href).toBeUndefined();
    expect(a(anchorResult({ state: 'unknown', why: 'offline' })).status).toBe('warn');
    expect(overall(messageRows(msg(snap(), r), rc, undefined, undefined, anchorResult({ state: 'mismatch', why: 'x' })))).toBe('fail');
  });

  it('a failed Intel check turns the Intel row and the panel red', async () => {
    const rows = messageRows(msg(snap({ state: 'failed' }, { intel: 'fail' })), undefined);
    expect(row(rows, 'intel').status).toBe('fail');
    expect(row(rows, 'intel').sentence).toMatch(/Intel check failed: check intel/);
    expect(overall(rows)).toBe('fail');
  });

  it('an out-of-date TCB is a warning with the reason', () => {
    const rows = messageRows(msg(snap({ state: 'degraded' }, { intel: 'warn' })), undefined);
    expect(row(rows, 'intel').status).toBe('warn');
    expect(row(rows, 'intel').sentence).toMatch(/OutOfDate/);
  });

  it('a GPU failure shows on the NVIDIA row only', () => {
    const rows = messageRows(msg(snap({ state: 'failed' }, { gpu: 'fail' })), undefined);
    expect(row(rows, 'nvidia').status).toBe('fail');
    expect(row(rows, 'intel').status).toBe('pass');
  });

  it('tampered receipt: changed answer hash fails the receipt row', async () => {
    const r = await realReceipt();
    r.core.contentHash = '0x' + '00'.repeat(32);
    const rows = messageRows(msg(snap(), r), await verifyReceiptLocal(r, R0_KEY.address));
    expect(row(rows, 'receipt').status).toBe('fail');
    expect(overall(rows)).toBe('fail');
  });

  it('forged enclave signature fails the signature row', async () => {
    const r = await realReceipt();
    r.core.enclaveSig!.signature = '00'.repeat(64);
    // keep the r0 signature valid over the changed core, so only the enclave check can fail
    r.receiptHash = receiptHash(r.core);
    r.r0.signature = await R0_KEY.signMessage({ message: { raw: r.receiptHash as `0x${string}` } });
    const rows = messageRows(msg(snap(), r), await verifyReceiptLocal(r, R0_KEY.address));
    expect(row(rows, 'signature').status).toBe('fail');
    expect(row(rows, 'receipt').status).toBe('pass');
  });

  it('receipt signed by a key that is not the current r0 key is a warning', async () => {
    const r = await realReceipt();
    const other = privateKeyToAccount(('0x' + '22'.repeat(32)) as `0x${string}`).address;
    const rows = messageRows(msg(snap(), r), await verifyReceiptLocal(r, other));
    expect(row(rows, 'receipt').status).toBe('warn');
  });

  it('no enclave signature from the provider is a warning, not a pass', async () => {
    const r = await realReceipt({ enclaveSig: false });
    const rows = messageRows(msg(snap(), r), await verifyReceiptLocal(r, R0_KEY.address));
    expect(row(rows, 'signature').status).toBe('warn');
  });

  it('demo answers never show green hardware rows', async () => {
    const r = await realReceipt({ demo: true });
    const rows = messageRows(msg(snap({ state: 'demo' }), r), await verifyReceiptLocal(r, R0_KEY.address));
    for (const id of ['model', 'measurement', 'intel', 'nvidia', 'encryption', 'signature']) expect(row(rows, id).status, id).toBe('warn');
    expect(row(rows, 'model').sentence).toMatch(/demo simulator/);
    expect(overall(rows)).toBe('warn');
  });

  it('answers saved before checks were stored say so instead of claiming a pass', () => {
    const rows = messageRows(msg(snap({ checks: undefined })), undefined);
    expect(row(rows, 'intel').status).toBe('skip');
    expect(row(rows, 'intel').sentence).toMatch(/Not recorded/);
  });

  it('an answer that failed before sending has no receipt rows marked green', () => {
    const rows = messageRows(msg(snap({ state: 'failed', measurement: undefined }, { report: 'fail' }), undefined, { error: 'Enclave verification failed' }));
    expect(row(rows, 'measurement').status).toBe('fail');
    expect(row(rows, 'receipt').status).toBe('skip');
    expect(row(rows, 'receipt').sentence).toMatch(/did not complete/);
  });

  it('an answer that never arrived (for example no credits) does not say "Answered by"', () => {
    const rows = messageRows(msg(snap(), undefined, { content: '', error: 'You are out of credits.' }));
    expect(row(rows, 'model').status).toBe('skip');
    expect(row(rows, 'model').sentence).toMatch(/^No answer from/);
    expect(row(rows, 'intel').status).toBe('pass'); // the pre-send hardware checks did pass
  });

  it('a stopped answer has no receipt and says it was stopped', () => {
    const rows = messageRows(msg(snap(), undefined, { content: '', stopped: true }));
    expect(row(rows, 'model').sentence).toMatch(/you stopped it/);
    expect(row(rows, 'receipt').sentence).toMatch(/you stopped this answer/);
  });
});

describe('panel rows for a sealed-body (EHBP) provider', () => {
  const tchecks = (st: Record<string, 'pass' | 'fail'> = {}) => ['host', 'envelope', 'provenance', 'quote', 'policy', 'pq'].map((id) => ({ id, status: st[id] ?? 'pass', label: `check ${id}` }));
  const m = (over: Partial<VerifySnap>, checks = tchecks()): Msg => ({ role: 'assistant', content: 'hi', at: '2026-12-19T10:00:00Z', model: 'tinfoil/gpt-oss-120b',
    verify: { state: 'verified', summary: 'ok', measurement: 'ab'.repeat(48), verifiedAt: '2026-12-19T10:00:00Z', provider: 'tinfoil', teeType: 'AMD SEV-SNP (router; model enclaves behind it)', kem: 'xwing', checks, ...over } });
  it('shows hardware, signed code and post-quantum sealing instead of Intel/NVIDIA rows', () => {
    const rows = messageRows(m({}));
    expect(rows.map((r) => r.id)).toEqual(['model', 'measurement', 'hardware', 'code', 'encryption', 'signature', 'receipt']);
    expect(rows.find((r) => r.id === 'hardware')!.sentence).toMatch(/\(AMD SEV-SNP\), created fresh/);
    expect(rows.find((r) => r.id === 'encryption')!.sentence).toMatch(/hybrid post-quantum encryption \(X25519 \+ ML-KEM-768\)/);
    expect(overall(rows.filter((r) => r.id !== 'signature' && r.id !== 'receipt'))).toBe('pass');
  });
  it('a failed provenance check fails the signed-code row; x25519-only says so', () => {
    expect(messageRows(m({}, tchecks({ provenance: 'fail' }))).find((r) => r.id === 'code')!.status).toBe('fail');
    expect(messageRows(m({ kem: 'x25519' })).find((r) => r.id === 'encryption')!.sentence).toMatch(/endorses, with X25519 encryption\./);
  });
  it('Chutes answers name ML-KEM-768; NEAR answers make no post-quantum claim', () => {
    const said = (provider: string, status: 'pass' | 'fail' = 'pass') => messageRows(m({ provider, kem: undefined }, [{ id: 'binding', status, label: 'key' }])).find((r) => r.id === 'encryption')!.sentence;
    expect(said('chutes')).toBe('Your message was encrypted with post-quantum encryption (ML-KEM-768) to a key that only this enclave holds.');
    expect(said('near-ai')).toBe('Your message was encrypted to a key that only this enclave holds.');
    expect(said('chutes', 'fail')).toMatch(/not proven/);
  });
});

describe('inference software line', () => {
  const withEngine = (status: 'pass' | 'fail' | 'skip', detail: string) => {
    const s = snap();
    s.checks!.push({ id: 'engine', status, label: "Inference software is not on r0's list of known-vulnerable builds", detail } as any);
    return s;
  };
  it('names the engine when it passed, and drops the list note from the sentence', () => {
    const r = row(messageRows(msg(withEngine('pass', "SGLang (model-sg-x, deploy 4995487837); r0's emergency list could not be loaded, built-in list used"))), 'engine');
    expect(r.status).toBe('pass');
    expect(r.sentence).toBe("The enclave runs SGLang (model-sg-x, deploy 4995487837). It is not on r0's list of known-vulnerable builds.");
    expect(r.detail).toMatch(/emergency list/);
  });
  it('NIGHT-1ai: on a shared machine names the engine for this model first and counts the others; the list is not repeated', () => {
    const r = row(messageRows(msg(withEngine('pass', "SGLang (model-sg-qwen36-35b-a3b-fp8-tp1-r1, deploy cfe77767eb) for this model, next to 10 other model servers on the same machine; block list matches r0's public key log (3)"))), 'engine');
    expect(r.sentence).toBe("The enclave runs SGLang (model-sg-qwen36-35b-a3b-fp8-tp1-r1, deploy cfe77767eb) for this model, next to 10 other model servers on the same machine. None of them is on r0's list of known-vulnerable builds.");
    expect(r.detail).toBe("Block list matches r0's public key log (3).");
    const many = row(messageRows(msg(withEngine('pass', 'vLLM (model-vllm-dsv41-p0, deploy 1), vLLM (model-vllm-dsv41-p1, deploy 1), vLLM (model-vllm-dsv41-p2, deploy 1) +5'))), 'engine');
    expect(many.sentence).toMatch(/\+5\. None of them is on r0's list/);
    expect(many.detail).toBeUndefined();
  });
  it('says plainly when the engine is not named, and is absent for older answers', () => {
    expect(row(messageRows(msg(withEngine('skip', 'not named'))), 'engine').sentence).toMatch(/does not name the inference software/);
    expect(messageRows(msg(snap())).find((r) => r.id === 'engine')).toBeUndefined();
  });
});

describe('receipt row and reasoning (item 76)', () => {
  it('a receipt that covers the shown reasoning says so; different shown reasoning fails; an older receipt says it does not cover it', async () => {
    const r = await realReceipt({ reasoning: 'thinking it over' });
    const ok = row(messageRows(msg(snap(), r, { reasoning: 'thinking it over' }), await verifyReceiptLocal(r, R0_KEY.address)), 'receipt');
    expect(ok.status).toBe('pass');
    expect(ok.sentence).toMatch(/and of the reasoning shown above/);
    const changed = row(messageRows(msg(snap(), r, { reasoning: 'something else' }), await verifyReceiptLocal(r, R0_KEY.address)), 'receipt');
    expect(changed.status).toBe('fail');
    const edited = { ...r, content: { ...r.content!, reasoning: 'edited' } };
    expect(row(messageRows(msg(snap(), edited, { reasoning: 'edited' }), await verifyReceiptLocal(edited, R0_KEY.address)), 'receipt').status).toBe('fail');
    const old = await realReceipt();
    const o = row(messageRows(msg(snap(), old, { reasoning: 'thinking it over' }), await verifyReceiptLocal(old, R0_KEY.address)), 'receipt');
    expect(o.status).toBe('pass');
    expect(o.sentence).toMatch(/does not cover the reasoning/);
    expect(o.sentence.length).toBeLessThan(160);
    expect(row(messageRows(msg(snap(), old), await verifyReceiptLocal(old, R0_KEY.address)), 'receipt').sentence).not.toMatch(/reasoning/);
  });
});

describe('answer from a NEAR model on AMD SEV-SNP', () => {
  const AMD_PASS = PASS.filter((x) => x !== 'intel' && x !== 'mrtd').concat('amd');
  const amdSnap = (status: Record<string, 'pass' | 'fail' | 'warn' | 'skip'> = {}): VerifySnap => ({
    ...snap(), teeType: 'AMD SEV-SNP + NVIDIA confidential GPU',
    checks: AMD_PASS.map((id) => ({ id, status: status[id] ?? 'pass', label: `check ${id}`, detail: status[id] === 'warn' ? 'below AMD floor' : undefined })),
  });
  const msg = (v: VerifySnap): Msg => ({ role: 'assistant', content: 'hi', at: '2026-12-20T10:00:00Z', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', verify: v } as Msg);
  it('names AMD, never Intel', () => {
    const rows = messageRows(msg(amdSnap()));
    const hw = rows.find((r) => r.id === 'hardware')!;
    expect(hw).toMatchObject({ title: 'AMD SEV-SNP', status: 'pass' });
    expect(hw.sentence).toMatch(/^AMD signed/);
    expect(rows.some((r) => r.id === 'intel')).toBe(false);
    expect(rows.map((r) => r.sentence).join(' ')).not.toMatch(/Intel/);
  });
  it('an AMD warning or failure shows on that row', () => {
    expect(messageRows(msg(amdSnap({ amd: 'warn' }))).find((r) => r.id === 'hardware')!.status).toBe('warn');
    expect(messageRows(msg(amdSnap({ amd: 'fail' }))).find((r) => r.id === 'hardware')!.sentence).toMatch(/AMD check failed/);
  });
});
