import { describe, it, expect } from 'vitest';
import { imagesLeftOut, plainBudget, plainLimitError, roughTokens, TOO_BIG, MAX_BODY } from '../src/lib/limits.ts';
import { keepEarlier, replacementFor, withUserMessage, editDraft } from '../src/lib/turns.ts';
import { draftIsPrivate } from '../src/lib/draft.ts';
import { docMessage } from '../src/lib/docs.ts';
import { cleanChat } from '../src/lib/chatSchema.ts';
import { toWire } from '../src/lib/send.ts';
import { IMAGE_LEFT_OUT } from '../src/lib/images.ts';
import { encryptRequest } from '../../attest/src/e2ee.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '../../attest/src/bytes.ts';
import type { Chat, Msg } from '../src/lib/chats.ts';

const u = (content: string, x: Partial<Msg> = {}): Msg => ({ role: 'user', content, at: '2026-01-01T00:00:00.000Z', ...x });
const a = (content: string, x: Partial<Msg> = {}): Msg => ({ role: 'assistant', content, at: '2026-01-01T00:00:00.000Z', ...x });
const img = (n: number) => ({ name: 'p.jpg', type: 'image/jpeg' as const, data: 'A'.repeat(n), w: 10, h: 10, sha256: 'ab'.repeat(32) });
const chat = (...messages: Msg[]): Chat => ({ id: 'ab', title: 't', model: 'm', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ttl: null, messages });

describe('U-long: what fits into one message', () => {
  it('leaves out the oldest pictures first and always keeps the last question\'s', () => {
    const m = [u('1', { image: img(300_000) }), a('x'), u('2', { image: img(300_000) }), a('y'), u('3', { image: img(300_000) })];
    expect([...imagesLeftOut(m, plainBudget())]).toEqual([m[0]]);
    expect(imagesLeftOut(m, plainBudget('ehbp')).size).toBe(0);
    expect(imagesLeftOut([u('big', { image: img(900_000) })], plainBudget()).size).toBe(0);
    expect(imagesLeftOut([u('no picture')], 10).size).toBe(0);
  });
  it('the request then fits the gateway limit in the hex envelope, and the model is told', () => {
    const c = chat(u('1', { image: img(400_000) }), a('x'), u('2', { image: img(450_000) }), a('y'), u('3', { image: img(300_000) }));
    const wire = toWire(c, undefined, true, imagesLeftOut(c.messages, plainBudget()));
    const text = JSON.stringify(wire);
    expect(text.split('data:image/jpeg').length - 1).toBe(1); // 300k + 450k does not fit any more
    expect(text.split(IMAGE_LEFT_OUT).length - 1).toBe(2);
    const pk = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(7)));
    const size = (w: unknown) => JSON.stringify(encryptRequest(pk, '/v1/chat/completions', { model: 'm', messages: w, stream: true, max_tokens: 1 }).body).length;
    expect(size(wire)).toBeLessThanOrEqual(MAX_BODY);
    expect(size(toWire(c, undefined, true))).toBeGreaterThan(MAX_BODY);
  });
  it('says in plain words when a chat is too long for the model, and leaves other errors alone', () => {
    const m = { id: 'q', name: 'Qwen VL' };
    expect(plainLimitError("This model's maximum context length is 16384 tokens. However, you requested 20000", 400, m)).toMatch(/longer than Qwen VL can read/);
    expect(plainLimitError('message too large', 413, m)).toBe(TOO_BIG);
    for (const x of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) expect(plainLimitError(x, undefined, m)).toMatch(/^r0 could not be reached/);
    expect(plainLimitError('answer stream was cut off', undefined, m)).toBe('answer stream was cut off');
    expect(plainLimitError('provider unavailable, your credits were not used', 502, m)).toMatch(/^provider unavailable/);
    expect(roughTokens(chat(u('x'.repeat(400)), a('', { error: 'e' })), 400)).toBe(200);
  });
});

describe('U-regenkeep, U-gonemodel, U-incogdraft, U-truncdoc', () => {
  it('a new try without an answer keeps the earlier one', () => {
    const before = [u('q'), a('good')];
    expect(keepEarlier(before, a('', { error: 'offline' }))).toBe(true);
    expect(keepEarlier(before, a('half', { error: 'cut off' }))).toBe(true);
    expect(keepEarlier(before, a('', { stopped: true }))).toBe(true);
    expect(keepEarlier(before, a('half', { stopped: true }))).toBe(false); // the user chose to stop with this text
    expect(keepEarlier(before, a('new'))).toBe(false);
    expect(keepEarlier(before, a('', { error: 'x' }), a('second model answered'))).toBe(false);
    expect(keepEarlier([u('q'), a('', { error: 'old error' })], a('', { error: 'new error' }))).toBe(false); // nothing to keep
    expect(keepEarlier(undefined, a('', { error: 'x' }))).toBe(false);
  });
  it('finds the same model under another provider\'s id, else the first one', () => {
    const ms = [{ id: 'first/A' }, { id: 'chutes/Qwen/Qwen3.8-27B-TEE' }];
    expect(replacementFor(ms, 'Qwen/Qwen3.8-27B')!.id).toBe('chutes/Qwen/Qwen3.8-27B-TEE');
    expect(replacementFor(ms, 'gone/B')!.id).toBe('first/A');
    expect(replacementFor([], 'gone/B')).toBeUndefined();
  });
  it('text typed in an incognito or disappearing chat stays private until the box is empty', () => {
    let p = draftIsPrivate(false, 'secret', { incognito: true });
    expect(p).toBe(true);
    p = draftIsPrivate(p, 'secret, more', {}); expect(p).toBe(true);
    p = draftIsPrivate(p, '', {}); expect(p).toBe(false);
    expect(draftIsPrivate(p, 'ordinary', { ttl: null })).toBe(false);
    expect(draftIsPrivate(false, 'x', { ttl: '1h' })).toBe(true);
  });
  it('a cut document stays marked in the chat, and the model is told', () => {
    const c = withUserMessage(chat(), 'q', [{ name: 'a.txt', text: 'abc', truncated: true }]);
    expect(c.messages[0].doc!.truncated).toBe(true);
    expect(editDraft(c)!.docs[0].truncated).toBe(true);
    expect(toWire(c)[0].content).toContain('only the first part');
    expect(docMessage('a.txt', 'abc')).not.toContain('only the first part');
  });
  it('the new marks survive a backup, wrong types do not', () => {
    const ok = cleanChat(chat(u('q'), a('x', { cut: true, imagesLeft: 2 })))!;
    expect(ok.messages[1]).toMatchObject({ cut: true, imagesLeft: 2 });
    const bad = cleanChat(chat(u('q'), a('x', { cut: 'yes' as any, imagesLeft: -1 })))!;
    expect(bad.messages[1].cut).toBeUndefined(); expect(bad.messages[1].imagesLeft).toBeUndefined();
  });
});
