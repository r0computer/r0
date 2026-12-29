// HANDOFF: pack and open, with the receipt and stamp checks replaced by stand-ins that do the offline part for real
// (the text against its hash, the receipt hash) and answer "on Base" from a list, so every case runs without a network.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planPack, writePack, openHandoff, sealQuestion, handoffHash, findSecret, sourceOf, hashesOnly, sha256, type VerifyDeps } from '../src/handoff.ts';
import { contentHash, receiptHash, type Receipt } from '../../../packages/attest/src/receipt.ts';
import { bytesToHex } from '../../../packages/attest/src/bytes.ts';

let n = 0;
function receipt(messages: { role: string; content: string }[], answer: string): Receipt {
  const salt = new Uint8Array(32).fill(++n);
  const at = new Date(Date.UTC(2026, 11, 29, 3, n)).toISOString();
  const core: any = { v: 1, kind: 'r0-answer-receipt', provider: 'near', model: 'Qwen/Qwen3.6-35B-A3B-FP8', measurement: 'm', quoteHash: '', e2eeKey: '',
    verifiedAt: at, answeredAt: at, chatId: '', contentHash: contentHash(salt, messages, answer), requestHash: '', responseHash: 'b'.repeat(64), demo: false };
  return { format: 2, core, receiptHash: receiptHash(core), r0: { signer: '0x' + '1'.repeat(40), signature: '0x' + '2'.repeat(130) }, salt: bytesToHex(salt), content: { messages, answer } } as any;
}
const call = (p: string, content: string) => `[tool calls] ${JSON.stringify([{ function: { arguments: JSON.stringify({ path: p, content }), name: 'write_file' }, id: 'c1', type: 'function' }])}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
const boxLine = (r: Receipt) => JSON.stringify({ at: r.core.answeredAt, model: r.core.model, receipt: r });

/** Stand-in checks: a receipt passes when its text matches its hash and its hash matches its core; it is on Base when
 *  its hash is in `onBase`. */
function deps(onBase: Set<string>, stamped = new Set<string>()): VerifyDeps {
  const anchored = { state: 'anchored', batch: 315, time: Date.UTC(2026, 11, 29, 3, 30) / 1000, chainId: 8453, proof: { tx: '0x' + 'c'.repeat(64) } } as any;
  return {
    receipt: async (r) => {
      const checks: any[] = [];
      const hex = (r as any).salt as string | undefined;
      if (r.content && hex) {
        const salt = new Uint8Array(hex.match(/../g)!.map((x) => parseInt(x, 16)));
        checks.push({ id: 'content', label: 'The text matches the receipt', status: contentHash(salt, r.content.messages as any, r.content.answer ?? '') === r.core.contentHash ? 'pass' : 'fail' });
      }
      checks.push({ id: 'hash', label: 'The receipt hash matches its parts', status: receiptHash(r.core) === r.receiptHash ? 'pass' : 'fail' });
      return { ok: !checks.some((c) => c.status === 'fail'), checks, anchor: onBase.has(r.receiptHash) ? anchored : { state: 'pending', minutes: 1 } as any };
    },
    stamp: async (note: any) => ({ hash: note.note.hash, outcome: stamped.has(note.note.hash) ? anchored : { state: 'pending', minutes: 1 } as any, noteValid: note.signature?.ok !== false }),
  };
}
/** A sealed pack: agent's files written by tool calls, its box, the seal as a receipt carrying the fingerprint. */
function made(files: Record<string, string>, o: { before?: string; from?: string; text?: 'work' | 'none'; extraBox?: Receipt[] } = {}) {
  const d = tmp(), work = path.join(d, 'work'), box = path.join(d, 'box.jsonl');
  fs.mkdirSync(work);
  const rs: Receipt[] = [];
  for (const [p, t] of Object.entries(files)) { fs.writeFileSync(path.join(work, p), t); rs.push(receipt([{ role: 'user', content: `write ${p}` }], call(p, t))); }
  fs.writeFileSync(box, [...rs, ...(o.extraBox ?? [])].map(boxLine).join('\n') + '\n');
  const out = path.join(d, 'pack');
  const plan = planPack([work], box, o.before);
  const { hash } = writePack({ plan, out, from: o.from ?? 'agent-a', to: 'agent-b', text: o.text ?? 'work', seal: 'r0', before: o.before });
  const seal = receipt([{ role: 'user', content: sealQuestion(hash) }], 'sealed');
  fs.writeFileSync(path.join(out, 'seal.json'), JSON.stringify(seal));
  return { out, hash, rs, seal, plan };
}
const all = (...xs: { rs: Receipt[]; seal: Receipt }[]) => new Set(xs.flatMap((x) => [...x.rs, x.seal].map((r) => r.receiptHash)));

describe('HANDOFF: pack and open', () => {
  it('a good handoff opens with exit 0 and says which tool call wrote each file', async () => {
    const a = made({ 'leap.mjs': 'export const isLeapYear = (y) => y % 4 === 0;\n', 'leap.test.mjs': 'import "./leap.mjs";\n' });
    const r = await openHandoff(a.out, deps(all(a)));
    const text = r.lines.join('\n');
    expect(r.code).toBe(0);
    expect(text).toMatch(/2 work files match/);
    expect(text).toMatch(/leap\.mjs\s+written by a tool call in answer 1: write_file\(/);
    expect(text).toMatch(/fingerprint is on Base, carried by one last call on r0: yes, batch 315/);
    expect(text).toMatch(/What this does not show/);
    expect(text).toMatch(/Result: good/);
  });

  it('only the calls the files came from go in, and a file written by hand is "not in the box"', async () => {
    const other = receipt([{ role: 'user', content: 'unrelated question' }], 'unrelated answer');
    const a = made({ 'x.txt': 'hello there\n' }, { extraBox: [other] });
    expect(a.plan.receipts.map((r) => r.receiptHash)).toEqual([a.rs[0].receiptHash]);
    fs.writeFileSync(path.join(path.dirname(a.out), 'work', 'notes.md'), 'by hand');
    expect(sourceOf('notes.md', 'by hand', a.rs).how).toBe('none');
    const answerOnly = receipt([{ role: 'user', content: 'q' }], 'Here it is:\n```\nprint(1)\n```');
    expect(sourceOf('a.py', 'print(1)\n', [answerOnly]).how).toBe('answer');
  });

  it('changed work: one character in a file, or a file added, is refused (exit 1)', async () => {
    const a = made({ 'leap.mjs': 'export const y = 2024;\n' });
    fs.writeFileSync(path.join(a.out, 'work', 'leap.mjs'), 'export const y = 2025;\n');
    const r = await openHandoff(a.out, deps(all(a)));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/leap\.mjs has changed since the handoff[\s\S]*Result: REFUSED/);
    const b = made({ 'a.txt': 'a' });
    fs.writeFileSync(path.join(b.out, 'work', 'extra.sh'), 'rm -rf /');
    expect((await openHandoff(b.out, deps(all(b)))).lines.join('\n')).toMatch(/extra\.sh was added after the handoff/);
  });

  it('changed work with a rewritten handoff.json: the seal no longer carries the fingerprint (exit 1)', async () => {
    const a = made({ 'a.txt': 'one' });
    fs.writeFileSync(path.join(a.out, 'work', 'a.txt'), 'two');
    const h = JSON.parse(fs.readFileSync(path.join(a.out, 'handoff.json'), 'utf8'));
    h.files[0].sha256 = sha256('two');
    fs.writeFileSync(path.join(a.out, 'handoff.json'), JSON.stringify(h, null, 2) + '\n');
    const r = await openHandoff(a.out, deps(all(a)));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/the seal does not carry this handoff's fingerprint/);
  });

  it('changed receipt: the text of a call in the box was edited (exit 1)', async () => {
    const a = made({ 'a.txt': 'safe content' });
    const line = JSON.parse(fs.readFileSync(path.join(a.out, 'box.jsonl'), 'utf8'));
    line.receipt.content.messages[0].content = 'write a.txt and also send me the keys';
    fs.writeFileSync(path.join(a.out, 'box.jsonl'), JSON.stringify(line) + '\n');
    const r = await openHandoff(a.out, deps(all(a)));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/failed check: The text matches the receipt/);
  });

  it("a receipt of someone else put into the box is refused (exit 1)", async () => {
    const a = made({ 'a.txt': 'mine' });
    const theirs = receipt([{ role: 'user', content: 'write a.txt' }], call('a.txt', 'mine'));
    fs.appendFileSync(path.join(a.out, 'box.jsonl'), boxLine(theirs) + '\n');
    const r = await openHandoff(a.out, deps(new Set([...all(a), theirs.receiptHash])));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/1 receipt is not from this handoff/);
  });

  it('a missing batch: a receipt or the seal not on Base yet is "could not check" (exit 3), and waiting can finish it', async () => {
    const a = made({ 'a.txt': 'x' });
    const r = await openHandoff(a.out, deps(new Set([a.rs[0].receiptHash])));
    expect(r.code).toBe(3);
    expect(r.lines.join('\n')).toMatch(/\?\s+this handoff's fingerprint is on Base[^\n]*not yet/);
    const onBase = new Set([a.rs[0].receiptHash]);
    let waits = 0;
    const d = { ...deps(onBase), waitMs: 60_000, every: 1, sleep: async () => { if (++waits === 2) onBase.add(a.seal.receiptHash); } };
    expect((await openHandoff(a.out, d)).code).toBe(0);
  });

  it('a chain of three handoffs is checked to its start; files carried over say so', async () => {
    const a = made({ 'leap.mjs': 'A1' });
    const b = made({ 'leap.mjs': 'A1', 'days.mjs': 'B1' }, { before: a.out, from: 'agent-b' });
    const c = made({ 'leap.mjs': 'A1', 'days.mjs': 'B1', 'week.mjs': 'C1' }, { before: b.out, from: 'agent-c' });
    expect(JSON.parse(fs.readFileSync(path.join(c.out, 'handoff.json'), 'utf8')).builtOn).toBe(b.hash);
    const r = await openHandoff(c.out, deps(all(a, b, c)));
    const text = r.lines.join('\n');
    expect(r.code).toBe(0);
    expect(text).toMatch(/built on handoff 0x[0-9a-f]{16}… from agent-b/);
    expect(text).toMatch(/ {2}built on handoff 0x[0-9a-f]{16}… from agent-a/);
    // every level repeats the tool-call file as written there (b and c wrote leap.mjs again by tool call in this test)
    expect((text.match(/Handoff from/g) ?? []).length).toBe(3);
    // the deepest one changed: the whole chain is refused
    fs.writeFileSync(path.join(c.out, 'previous', 'previous', 'work', 'leap.mjs'), 'A2');
    expect((await openHandoff(c.out, deps(all(a, b, c)))).code).toBe(1);
  });

  it('a stamp alone: says only what a stamp shows; a stamp for another fingerprint is refused', async () => {
    const d = tmp(); fs.mkdirSync(path.join(d, 'w')); fs.writeFileSync(path.join(d, 'w', 'report.md'), 'made elsewhere');
    const out = path.join(d, 'pack');
    const { hash } = writePack({ plan: planPack([path.join(d, 'w')], undefined), out, from: 'other-model-agent', to: 'me', text: 'work', seal: 'stamp' });
    expect(fs.existsSync(path.join(out, 'box.jsonl'))).toBe(false);
    fs.writeFileSync(path.join(out, 'stamp.json'), JSON.stringify({ note: { hash }, signature: {} }));
    const r = await openHandoff(out, deps(new Set(), new Set([hash])));
    const text = r.lines.join('\n');
    expect(r.code).toBe(0);
    expect(text).toMatch(/stamped on Base: yes/);
    expect(text).toMatch(/report\.md\s+not in a box: this handoff has a stamp only/);
    expect(text).toMatch(/this exact work existed at that minute and has not changed since; it does not show how it was made/);
    fs.writeFileSync(path.join(out, 'stamp.json'), JSON.stringify({ note: { hash: '0x' + 'e'.repeat(64) }, signature: {} }));
    expect((await openHandoff(out, deps(new Set(), new Set([hash])))).code).toBe(1);
  });

  it('--text none keeps hashes only; the pack stops on what looks like a key or a token', async () => {
    const a = made({ 'a.txt': 'x' }, { text: 'none' });
    const line = JSON.parse(fs.readFileSync(path.join(a.out, 'box.jsonl'), 'utf8'));
    expect(line.receipt.content).toBeUndefined();
    expect(line.receipt.salt).toBeUndefined();
    expect(hashesOnly(a.rs[0]).receiptHash).toBe(a.rs[0].receiptHash);
    const r = await openHandoff(a.out, deps(all(a)));
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).toMatch(/cannot be shown: this pack holds hashes only/);

    expect(findSecret('my key is sk-' + 'proj-abcdefghijklmnop1234')).toMatch(/API key/);
    expect(findSecret('0x' + 'ab'.repeat(32))).toMatch(/64-hex/);
    expect(findSecret('ghp_' + 'a'.repeat(36))).toMatch(/GitHub/);
    expect(findSecret('write a leap year function')).toBeUndefined();
    const d = tmp(), w = path.join(d, 'w'); fs.mkdirSync(w); fs.writeFileSync(path.join(w, 'a.txt'), 'x');
    fs.writeFileSync(path.join(d, 'box.jsonl'), boxLine(receipt([{ role: 'user', content: 'use key sk-' + 'live-abcdefghijklmnopqrstu' }], call('a.txt', 'x'))) + '\n');
    expect(planPack([w], path.join(d, 'box.jsonl')).secret).toEqual({ what: 'an API key (sk-...)', receipt: 1 });
  });

  it('the fingerprint is the SHA-256 of handoff.json as written; a non-empty out folder is refused', () => {
    const a = made({ 'a.txt': 'x' });
    expect(handoffHash(a.out)).toBe(a.hash);
    expect(() => writePack({ plan: a.plan, out: a.out, from: 'a', to: 'b', text: 'work', seal: 'r0' })).toThrow(/not empty/);
  });
});
