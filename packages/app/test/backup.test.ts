import { describe, it, expect } from 'vitest';
import * as backup from '../src/lib/backup.ts';
import type { Chat, ChatIndexItem } from '../src/lib/chats.ts';

const FAST = { N: 2 ** 14, r: 8, p: 1 };
const chat = (id: string, updatedAt: string, extra: Partial<Chat> = {}): Chat => ({ id, title: 't' + id, model: 'm', createdAt: updatedAt, updatedAt, ttl: null, messages: [{ role: 'user', content: 'hello ' + id, at: updatedAt }], ...extra } as Chat);
const idx = (c: Chat, extra: Partial<ChatIndexItem> = {}): ChatIndexItem => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, ttl: c.ttl, ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}), ...extra });

describe('encrypted backup file', () => {
  const data: backup.BackupData = { exportedAt: '2026-12-19T00:00:00Z', chats: [chat('aa', '2026-12-01')], index: [idx(chat('aa', '2026-12-01'))], folders: [], personas: [] };
  it('round trip with the right passphrase; the file holds no plaintext', async () => {
    const f = await backup.seal(data, 'correct horse battery', { kdf: FAST });
    const text = JSON.stringify(f);
    expect(text).not.toMatch(/hello aa/);
    expect(backup.kindOf(text)).toBe('encrypted');
    expect(await backup.open(text, 'correct horse battery')).toEqual(data);
  });
  it('wrong passphrase or changed header / ciphertext fails with a clear message', async () => {
    const f = await backup.seal(data, 'correct horse battery', { kdf: FAST });
    await expect(backup.open(JSON.stringify(f), 'correct horse batterz')).rejects.toThrow(/Wrong passphrase/);
    await expect(backup.open(JSON.stringify({ ...f, kdf: { ...f.kdf, N: 2 ** 15 } }), 'correct horse battery')).rejects.toThrow(/Wrong passphrase|changed/);
    const ct = f.ct.slice(0, 10) + (f.ct[10] === 'A' ? 'B' : 'A') + f.ct.slice(11);
    await expect(backup.open(JSON.stringify({ ...f, ct }), 'correct horse battery')).rejects.toThrow(/Wrong passphrase/);
  });
  it('refuses absurd KDF settings (no memory bomb) and non-backup files', async () => {
    const f = await backup.seal(data, 'correct horse battery', { kdf: FAST });
    await expect(backup.open(JSON.stringify({ ...f, kdf: { ...f.kdf, N: 2 ** 24 } }), 'x')).rejects.toThrow(/does not accept/);
    await expect(backup.open('{"kind":"other"}', 'x')).rejects.toThrow(/not an r0 backup/);
    await expect(backup.open('not json', 'x')).rejects.toThrow(/not an r0 backup/);
    expect(backup.kindOf('nope')).toBeUndefined();
  });
  it('reads the older readable export without a passphrase', async () => {
    const d = await backup.open(JSON.stringify({ kind: 'r0-chat-export', v: 1, exportedAt: 'x', chats: [chat('bb', '2026-12-02')], personas: [{ id: 'p1', name: 'P', prompt: 'x' }] }), '');
    expect(d.chats.map((c) => c.id)).toEqual(['bb']);
    expect(d.index[0].id).toBe('bb');
    expect(d.personas.length).toBe(1);
  });
  it('review 97e: N above 2^18 refused; one malformed chat fails the file; answers are marked as restored', async () => {
    const f = await backup.seal(data, 'correct horse battery', { kdf: FAST });
    await expect(backup.open(JSON.stringify({ ...f, kdf: { ...f.kdf, N: 2 ** 19 } }), 'x')).rejects.toThrow(/does not accept/);
    await expect(backup.open(JSON.stringify({ ...f, kdf: { ...f.kdf, N: '16384' } }), 'x')).rejects.toThrow(/does not accept/);
    await expect(backup.open(JSON.stringify({ kind: 'r0-chat-export', chats: [chat('cc', '2026-12-02'), chat('dd', '2099-01-01')] }), '')).rejects.toThrow(/expected format/);
    await expect(backup.open(JSON.stringify({ kind: 'r0-chat-export', chats: [chat('cc', '2026-12-02', { ttl: '1h' })] }), '')).rejects.toThrow(/expected format/);
    const answer = { role: 'assistant', content: 'a', at: '2026-12-02', verify: { state: 'verified', summary: 's', provider: 'p', verifiedAt: '2026-12-02' } } as any;
    const g = await backup.seal({ ...data, chats: [chat('ee', '2026-12-02', { messages: [answer] })] }, 'correct horse battery', { kdf: FAST });
    const d = await backup.open(JSON.stringify(g), 'correct horse battery');
    expect(d.chats[0].messages[0].restored?.kind).toBe('backup');
  });
  it('rejects content with unsafe chat ids', async () => {
    await expect(backup.open(JSON.stringify({ kind: 'r0-chat-export', chats: [chat('../x', '2026')] }), '')).rejects.toThrow(/expected format/);
  });
});

describe('passphrases', () => {
  it('generated: 24 chars from the look-alike-free alphabet, all different', () => {
    const a = backup.generatePassphrase(), b = backup.generatePassphrase();
    expect(a).toMatch(/^([a-hjkmnp-z2-9]{4}-){5}[a-hjkmnp-z2-9]{4}$/);
    expect(a).not.toBe(b);
    expect(backup.passphraseProblem(a)).toBeUndefined();
  });
  it('too short or one repeated character is refused', () => {
    expect(backup.passphraseProblem('short')).toMatch(/at least 12/);
    expect(backup.passphraseProblem('aaaaaaaaaaaaaaa')).toMatch(/repeated/);
  });
});

describe('what goes in, and merging on restore', () => {
  it('disappearing chats never go into a backup; credits only when asked', () => {
    const keep = chat('a1', '2026-12-01'), gone = chat('a2', '2026-12-01', { ttl: '1d', expiresAt: '2026-12-02' });
    const all = { index: [idx(keep), idx(gone)], chats: [keep, gone], folders: [], personas: [], credits: { issuerKey: 'k', tokens: ['t1'] } };
    const p = backup.pick(all, false);
    expect(p.chats.map((c) => c.id)).toEqual(['a1']);
    expect(p.index.map((c) => c.id)).toEqual(['a1']);
    expect(p.skipped).toBe(1);
    expect(p.credits).toBeUndefined();
    expect(backup.pick(all, true).credits?.tokens).toEqual(['t1']);
  });
  it('adds missing chats, keeps the newer copy, never revives expired ones, keeps folders and pins', () => {
    const here = chat('c1', '2026-12-10'), older = chat('c2', '2026-12-01');
    const cur = { index: [idx(here), idx(older)], folders: [{ id: 'f1', name: 'Work' }], personas: [{ id: 'p1' } as any], credits: { issuerKey: 'K', tokens: ['t1'] } };
    const b: backup.BackupData = {
      exportedAt: '', folders: [{ id: 'f1', name: 'Work' }, { id: 'f2', name: 'Home' }], personas: [{ id: 'p1' } as any, { id: 'p2' } as any],
      chats: [chat('c1', '2026-12-05'), chat('c2', '2026-12-09'), chat('c3', '2026-12-03'), chat('c4', '2026-12-03', { ttl: '1h', expiresAt: '2026-12-03T01:00:00Z' })],
      index: [idx(chat('c3', '2026-12-03'), { folder: 'f2', pinned: true })],
      credits: { issuerKey: 'K', tokens: ['t1', 't2'] },
    };
    const m = backup.merge(cur, b, 'K', Date.parse('2026-12-19'));
    expect(m.write.map((c) => c.id).sort()).toEqual(['c2', 'c3']);
    expect(m.report).toMatchObject({ added: 1, updated: 1, kept: 1, expired: 1, folders: 1, personas: 1, credits: 1 });
    expect(m.tokens).toEqual(['t2']);
    expect(m.index.find((i) => i.id === 'c3')).toMatchObject({ folder: 'f2', pinned: true });
    expect(m.index.length).toBe(3);
    expect(backup.describe(m.report)).toMatch(/1 chat added, 1 updated to the newer copy, 1 already here, 1 expired disappearing chat left out/);
  });
  it('credits from an older credit key are left out', () => {
    const m = backup.merge({ index: [], folders: [], personas: [] }, { exportedAt: '', chats: [], index: [], folders: [], personas: [], credits: { issuerKey: 'OLD', tokens: ['a', 'b'] } }, 'NEW');
    expect(m.tokens).toBeUndefined();
    expect(m.report.creditsSkipped).toBe(2);
  });
  // S1g: bought Shielded credits travel in the backup under their own key, with the same key-change rule.
  it('Shielded credits: in a backup only when asked, survive sealing, merged under their own key', async () => {
    const all = { index: [], chats: [], folders: [], personas: [], credits: { issuerKey: 'K', tokens: ['v1'] }, shieldedCredits: { issuerKey: 'S', tokens: ['s1', 's2'] } };
    expect(backup.pick(all, false).shieldedCredits).toBeUndefined();
    const { skipped, ...body } = backup.pick(all, true);
    expect(body.shieldedCredits?.tokens).toEqual(['s1', 's2']);
    const f = await backup.seal(body, 'correct horse battery', { kdf: FAST });
    const back = await backup.open(JSON.stringify(f), 'correct horse battery');
    expect(back.shieldedCredits).toEqual({ issuerKey: 'S', tokens: ['s1', 's2'] });
    const m = backup.merge({ index: [], folders: [], personas: [], credits: { issuerKey: 'K', tokens: [] }, shieldedCredits: { issuerKey: 'S', tokens: ['s1'] } }, back, 'K', Date.now(), 'S');
    expect(m.tokens).toEqual(['v1']);
    expect(m.shieldedTokens).toEqual(['s2']); // never mixed with Verified tokens
    expect(m.report).toMatchObject({ credits: 1, shielded: 1 });
    expect(backup.describe(m.report)).toContain('1 Shielded credit');
  });
  it('Shielded credits from an older Shielded key are void; with Shielded off they stay in the file', () => {
    const b = { exportedAt: '', chats: [], index: [], folders: [], personas: [], shieldedCredits: { issuerKey: 'OLD', tokens: ['a', 'b'] } };
    const m = backup.merge({ index: [], folders: [], personas: [] }, b, 'K', Date.now(), 'NEW');
    expect(m.shieldedTokens).toBeUndefined();
    expect(m.report.shieldedSkipped).toBe(2);
    const off = backup.merge({ index: [], folders: [], personas: [] }, b, 'K');
    expect(off.shieldedTokens).toBeUndefined();
    expect(off.report.shieldedOff).toBe(2);
    expect(backup.describe(off.report)).toMatch(/left in the file/);
  });
  // NIGHT-1aj: credits bought with real USDC on Base were counted in "Include my N credits" but never written to the file.
  it('credits paid with USDC on Base: in a backup when asked, survive sealing, merged under their own key', async () => {
    const all = { index: [], chats: [], folders: [], personas: [], credits: { issuerKey: 'K', tokens: ['v1'] }, baseCredits: { issuerKey: 'B', tokens: ['b1', 'b2'] } };
    expect(backup.pick(all, false).baseCredits).toBeUndefined();
    const { skipped, ...body } = backup.pick(all, true);
    expect(body.baseCredits?.tokens).toEqual(['b1', 'b2']);
    const f = await backup.seal(body, 'correct horse battery', { kdf: FAST });
    const back = await backup.open(JSON.stringify(f), 'correct horse battery');
    expect(back.baseCredits).toEqual({ issuerKey: 'B', tokens: ['b1', 'b2'] });
    const m = backup.merge({ index: [], folders: [], personas: [], credits: { issuerKey: 'K', tokens: [] }, baseCredits: { issuerKey: 'B', tokens: ['b1'] } }, back, 'K', Date.now(), '', 'B');
    expect(m.tokens).toEqual(['v1']);
    expect(m.baseTokens).toEqual(['b2']); // never mixed with Verified tokens
    expect(m.shieldedTokens).toBeUndefined();
    expect(m.report).toMatchObject({ credits: 1, base: 1 });
    expect(backup.describe(m.report)).toContain('1 credit paid with USDC on Base');
  });
  it('credits paid with USDC on Base from an older key are void; with those purchases closed they stay in the file', async () => {
    const b = { exportedAt: '', chats: [], index: [], folders: [], personas: [], baseCredits: { issuerKey: 'OLD', tokens: ['a', 'b'] } };
    expect(backup.merge({ index: [], folders: [], personas: [] }, b, 'K', Date.now(), 'S', 'NEW').report.baseSkipped).toBe(2);
    const off = backup.merge({ index: [], folders: [], personas: [] }, b, 'K', Date.now(), 'S');
    expect(off.baseTokens).toBeUndefined();
    expect(off.report.baseOff).toBe(2);
    expect(backup.describe(off.report)).toMatch(/paid with USDC on Base left in the file/);
    const g = await backup.seal({ exportedAt: '', chats: [], index: [], folders: [], personas: [], baseCredits: { issuerKey: 'B', tokens: ['ok', 7, 'x'.repeat(1001)] } } as any, 'correct horse battery', { kdf: FAST });
    expect((await backup.open(JSON.stringify(g), 'correct horse battery')).baseCredits?.tokens).toEqual(['ok']);
  });
  it('a crafted Shielded wallet is cleaned like the Verified one', async () => {
    const f = await backup.seal({ exportedAt: '', chats: [], index: [], folders: [], personas: [], shieldedCredits: { issuerKey: 'S', tokens: ['ok', 7, 'x'.repeat(1001)] } } as any, 'correct horse battery', { kdf: FAST });
    expect((await backup.open(JSON.stringify(f), 'correct horse battery')).shieldedCredits?.tokens).toEqual(['ok']);
    const g = await backup.seal({ exportedAt: '', chats: [], index: [], folders: [], personas: [], shieldedCredits: { tokens: ['a'] } } as any, 'correct horse battery', { kdf: FAST });
    expect((await backup.open(JSON.stringify(g), 'correct horse battery')).shieldedCredits).toBeUndefined();
  });
});
