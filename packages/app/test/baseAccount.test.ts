// X6: the Coinbase Wallet window protocol (lib/baseAccount.ts) against an in-process wallet: what is sent, and what is
// refused (messages from other sites or windows, closed and blocked windows, other requests, unreadable answers).
import { describe, expect, it } from 'vitest';
import { dropAll } from '../src/lib/unfinished.ts';
import { walletSession, connectBaseAccount, WALLET_ORIGIN, CLOSED, BLOCKED, LOCKED, type Env } from '../src/lib/baseAccount.ts';
const ADDR = '0x00000000000000000000000000000000000000Aa';
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const AES = { name: 'AES-GCM', length: 256 } as const;
type Opts = { result?: unknown; blocked?: boolean; origin?: string; foreign?: boolean; silent?: boolean; helloMs?: number; closeOn?: 'hello' | 'request'; garble?: boolean };
function wallet(o: Opts = {}) {
  const host = new EventTarget(); const seen: any[] = []; let url = ''; let key: CryptoKey; let sender = '';
  const say = (data: unknown, origin = o.origin ?? WALLET_ORIGIN, source: unknown = win) => queueMicrotask(() => host.dispatchEvent(Object.assign(new Event('message'), { data, origin, source })));
  const seal = async (x: unknown) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { encrypted: { iv, cipherText: o.garble ? new Uint8Array(40) : await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(x))) } }; };
  const win: any = { closed: false, close() { win.closed = true; }, async postMessage(m: any, target: string) {
    expect(target).toBe(WALLET_ORIGIN); if (win.closed) return; seen.push(m);
    if (m.data) { if (o.closeOn === 'hello') win.closed = true; return; }
    if (m.content.handshake) {
      const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveKey']) as CryptoKeyPair;
      sender = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('hex');
      key = await crypto.subtle.deriveKey({ name: 'ECDH', public: await crypto.subtle.importKey('spki', Buffer.from(m.sender, 'hex'), CURVE, true, []) }, pair.privateKey, AES, false, ['encrypt', 'decrypt']);
      if (o.helloMs) await new Promise((r) => setTimeout(r, o.helloMs));
      return say({ requestId: m.id, sender, content: {} });
    }
    const req = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: m.content.encrypted.iv }, key, m.content.encrypted.cipherText)));
    seen.push(req);
    if (o.foreign) { say({ requestId: m.id, content: { failure: { message: 'forged' } } }, 'https://evil.example'); say({ requestId: m.id, content: { failure: { message: 'forged' } } }, WALLET_ORIGIN, {}); }
    if (o.closeOn === 'request') return say({ event: 'PopupUnload' });
    say({ requestId: m.id, sender, content: await seal({ result: o.result ?? { value: { accounts: [{ address: ADDR }] } } }) });
  } };
  const env: Env = { host: host as any, origin: 'https://app.example', loadMs: 300, open: (u) => { url = u; if (o.blocked) return null; if (!o.silent) say({ event: 'PopupLoaded', id: 'x' }); return win; } };
  return { env, seen, win, url: () => url };
}
describe('Coinbase Wallet window', () => {
  it('connects, tells the wallet only the origin, and closes the window', async () => {
    const w = wallet();
    expect(await connectBaseAccount(w.env)).toBe(ADDR);
    expect(w.win.closed).toBe(true);
    expect(new URL(w.url()).origin).toBe(WALLET_ORIGIN);
    expect(w.seen[0].data).toMatchObject({ location: 'https://app.example/', preference: { telemetry: false }, metadata: { appChainIds: [84532] } });
    expect(w.seen.at(-1)).toEqual({ action: { method: 'wallet_connect', params: [{ version: '1', capabilities: {} }] }, chainId: 84532 });
  });
  it('uses a new key for every window', async () => {
    const a = wallet(), b = wallet(); await connectBaseAccount(a.env); await connectBaseAccount(b.env);
    expect(a.seen[1].sender).not.toBe(b.seen[1].sender);
  });
  it('ignores messages from another site or another window', async () => {
    expect(await connectBaseAccount(wallet({ foreign: true }).env)).toBe(ADDR);
    const w = wallet({ origin: 'https://evil.example' });
    await expect(connectBaseAccount(w.env)).rejects.toThrow('did not answer'); expect(w.seen).toEqual([]); expect(w.win.closed).toBe(true);
  });
  it('sends no transaction, and opens no window for one', async () => {
    const w = wallet();
    for (const method of ['eth_sendTransaction', 'wallet_sendCalls', 'personal_sign']) await expect(walletSession([{ method, params: [] }], w.env)).rejects.toThrow('does not send');
    expect(w.url()).toBe('');
  });
  it('gives the user all the time they need once the window is there (signing in, making an account)', async () => {
    expect(await connectBaseAccount(wallet({ helloMs: 700 }).env)).toBe(ADDR); // loadMs is 300 here
  });
  it('closes the window when r0 locks or is wiped, and forgets it afterwards', async () => {
    const w = wallet({ helloMs: 200 }), p = connectBaseAccount(w.env); p.catch(() => {});
    await new Promise((r) => setTimeout(r, 50)); dropAll();
    await expect(p).rejects.toThrow(LOCKED); expect(w.win.closed).toBe(true);
    expect(w.seen.some((m) => m.action)).toBe(false);
    const again = wallet(); expect(await connectBaseAccount(again.env)).toBe(ADDR); dropAll(); // a finished one is not kept
  });
  it('says plainly what went wrong', async () => {
    await expect(connectBaseAccount(wallet({ blocked: true }).env)).rejects.toThrow(BLOCKED);
    await expect(connectBaseAccount(wallet({ closeOn: 'hello' }).env)).rejects.toThrow(/closed|did not answer/);
    await expect(connectBaseAccount(wallet({ closeOn: 'request' }).env)).rejects.toThrow(CLOSED);
    await expect(connectBaseAccount(wallet({ silent: true }).env)).rejects.toThrow('did not answer');
    await expect(connectBaseAccount(wallet({ garble: true }).env)).rejects.toThrow('cannot read');
    await expect(connectBaseAccount(wallet({ result: { error: { code: 4001 } } }).env)).rejects.toThrow('You declined');
    await expect(connectBaseAccount(wallet({ result: { value: { accounts: [{ address: '0x12' }] } } }).env)).rejects.toThrow('did not give an address');
  });
});
