// X6: Coinbase Wallet's web account (Base Account) as a payment wallet, without its SDK.
// The official SDK (@base-org/account 2.6.0, Apache-2.0) speaks a small message protocol with a window at
// keys.coinbase.com. This file speaks the same protocol and nothing else, because the SDK also brings analytics, keeps
// its session keys unencrypted in localStorage and tells the wallet the full address of the page. Here: no analytics,
// keys only in memory and new for every connection, and the wallet learns r0's origin, never which screen is open.
// Protocol: the window says PopupLoaded; both sides exchange P-256 keys; every request and answer after that is
// AES-256-GCM under the shared key. The user confirms each request in that window: nothing is signed without it.
import { drop, keep } from './unfinished.ts';

export const WALLET_ORIGIN = 'https://keys.coinbase.com';
const CONNECT_URL = `${WALLET_ORIGIN}/connect`;
const SDK = { name: '@base-org/account', version: '2.6.0' }; // the protocol version the wallet expects to hear
const CHAIN_ID = 84532; // Base Sepolia, the only network r0 pays on
/** The only requests r0 ever sends to this wallet. No transaction request is among them. */
const ALLOWED = ['wallet_connect', 'eth_signTypedData_v4'];
export const CLOSED = 'The Coinbase Wallet window was closed. Nothing was signed.';
export const LOCKED = 'r0 was locked, so the Coinbase Wallet request was cancelled. Nothing was paid.';
export const BLOCKED = 'Your browser blocked the Coinbase Wallet window. Allow pop-ups for this site and try again. Nothing was signed.';

type Win = Pick<Window, 'postMessage' | 'close'> & { readonly closed: boolean };
export interface Env {
  open: (url: string) => Win | null;
  host: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  origin: string;
  loadMs?: number;
}
const browserEnv = (): Env => ({
  open: (url) => window.open(url, `wallet_${crypto.randomUUID()}`, 'width=420,height=700'),
  host: window, origin: location.origin,
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
function unhex(s: unknown): Uint8Array<ArrayBuffer> {
  if (typeof s !== 'string' || !/^([0-9a-f]{2})+$/i.test(s) || s.length > 1000) throw new Error('Coinbase Wallet sent an answer r0 cannot read. Nothing was signed.');
  return Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
}
/** The wallet's refusals in plain words; its own text is cut short and never shown as r0's. */
function refusal(e: any): Error {
  if (e?.code === 4001) return new Error('You declined the request in Coinbase Wallet. Nothing was signed.');
  return new Error(`Coinbase Wallet refused the request: ${String(e?.message ?? 'no reason given').slice(0, 200)}`);
}

/** Opens the wallet window and sends it `requests` in order; resolves to their results. Must be called directly from a
 *  click, or the browser blocks the window. The window is closed at the end, whatever happened. */
export async function walletSession(requests: { method: string; params: unknown[] }[], env: Env = browserEnv()): Promise<unknown[]> {
  for (const r of requests) if (!ALLOWED.includes(r.method)) throw new Error(`r0 does not send ${r.method} to this wallet.`);
  const q = new URLSearchParams({ sdkName: SDK.name, sdkVersion: SDK.version, origin: env.origin, coop: 'null' });
  const win = env.open(`${CONNECT_URL}?${q}`); // before any await: the click still counts
  if (!win) throw new Error(BLOCKED);

  let stop!: (e: Error) => void;
  const ended = new Promise<never>((_, reject) => { stop = reject; });
  ended.catch(() => {});
  const waiting = new Set<{ is: (m: any) => boolean; ok: (m: any) => void }>();
  const early: any[] = [];
  const onMessage = (ev: MessageEvent) => {
    if (ev.origin !== WALLET_ORIGIN || ev.source !== (win as unknown)) return; // only this window, only the wallet's site
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.event === 'PopupUnload') return stop(new Error(CLOSED));
    for (const w of waiting) if (w.is(m)) { waiting.delete(w); w.ok(m); return; }
    if (m.event === 'PopupLoaded') early.push(m);
  };
  const next = (is: (m: any) => boolean) => Promise.race([ended, new Promise<any>((ok) => {
    const i = early.findIndex(is);
    if (i >= 0) ok(early.splice(i, 1)[0]); else waiting.add({ is, ok });
  })]);
  const post = (m: unknown) => win.postMessage(m, WALLET_ORIGIN); // the browser drops it when another site is open there
  env.host.addEventListener('message', onMessage as EventListener);
  const poll = setInterval(() => { if (win.closed) stop(new Error(CLOSED)); }, 500);
  const slow = setTimeout(() => stop(new Error('Coinbase Wallet did not answer. Check your connection and try again. Nothing was signed.')), env.loadMs ?? 60_000);
  const open = `wallet-window-${crypto.randomUUID()}`;
  keep(open, true, () => stop(new Error(LOCKED))); // a lock or a wipe closes the window (dropAll)
  try {
    const loaded = await next((m) => m.event === 'PopupLoaded');
    clearTimeout(slow); // from here on the user is signing in, reading and deciding: no time limit
    post({ requestId: loaded.id, data: { version: SDK.version, sdkName: SDK.name, metadata: { appName: 'r0', appLogoUrl: '', appChainIds: [CHAIN_ID] }, preference: { telemetry: false }, location: `${env.origin}/` } });
    const own = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']) as CryptoKeyPair;
    const sender = hex(new Uint8Array(await crypto.subtle.exportKey('spki', own.publicKey)));
    const call = async (content: unknown) => {
      const id = crypto.randomUUID();
      const answer = next((m) => m.requestId === id);
      post({ id, correlationId: undefined, sender, content, timestamp: new Date() });
      const a = await answer;
      if (a.content?.failure) throw refusal(a.content.failure);
      return a;
    };
    const hello = await call({ handshake: { method: 'handshake', params: [] } });
    const peer = await crypto.subtle.importKey('spki', unhex(hello.sender), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const key = await crypto.subtle.deriveKey({ name: 'ECDH', public: peer }, own.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const out: unknown[] = [];
    for (const action of requests) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipherText = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ action, chainId: CHAIN_ID })));
      const a = await call({ encrypted: { iv, cipherText } });
      let result: any;
      try { result = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: a.content.encrypted.iv }, key, a.content.encrypted.cipherText))).result; }
      catch { throw new Error('Coinbase Wallet sent an answer r0 cannot read. Nothing was signed.'); }
      if (!result || 'error' in result) throw refusal(result?.error);
      out.push(result.value);
    }
    return out;
  } finally {
    clearInterval(poll); clearTimeout(slow); drop(open);
    env.host.removeEventListener('message', onMessage as EventListener);
    if (!win.closed) win.close();
  }
}

/** Asks for the user's address. Call it directly from a click. */
export async function connectBaseAccount(env?: Env): Promise<`0x${string}`> {
  const [r] = await walletSession([{ method: 'wallet_connect', params: [{ version: '1', capabilities: {} }] }], env) as any[];
  const address = r?.accounts?.[0]?.address;
  if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('Coinbase Wallet did not give an address.');
  return address as `0x${string}`;
}

/** Signs typed data (the USDC payment, as JSON text). A purchase reaches this point seconds after the click on Buy, when browsers no
 *  longer allow a new window, so the user is asked for one more click first; that click opens the wallet. */
export async function signWithBaseAccount(address: `0x${string}`, typedData: string, env?: Env): Promise<`0x${string}`> {
  const sig = await askThenOpen(() => walletSession([{ method: 'eth_signTypedData_v4', params: [address, typedData] }], env).then((r) => r[0]));
  if (typeof sig !== 'string' || !/^0x([0-9a-fA-F]{2}){65,}$/.test(sig)) throw new Error('Coinbase Wallet did not give a signature. Nothing was paid.');
  return sig as `0x${string}`;
}

function askThenOpen<T>(run: () => Promise<T>): Promise<T> {
  return new Promise((ok, no) => {
    const d = document.createElement('dialog');
    d.className = 'wallet-ask'; d.setAttribute('aria-labelledby', 'wallet-ask-t');
    const el = (tag: string, cls: string, text: string) => { const e = document.createElement(tag); e.className = cls; e.textContent = text; return e; };
    const h = el('h3', '', 'Confirm in Coinbase Wallet'); h.id = 'wallet-ask-t';
    const go = el('button', 'btn', 'Open Coinbase Wallet'), cancel = el('button', 'btn ghost', 'Cancel');
    const row = el('div', 'account-actions', ''); row.append(go, cancel);
    d.append(h, el('p', 'small', 'A window of keys.coinbase.com opens and shows the payment. Nothing is paid until you approve it there.'), row);
    let chosen = false;
    const gone = () => { d.close(); d.remove(); if (!chosen) no(new Error(LOCKED)); };
    keep('wallet-ask', true, gone); // a lock or a wipe removes it too: never left over the lock screen
    const end = () => { chosen = true; drop('wallet-ask'); };
    go.onclick = () => { const p = run(); p.then(ok, no); end(); }; // run() first: it opens the window inside this click
    cancel.onclick = () => { end(); no(new Error('Cancelled. Nothing was signed.')); };
    d.oncancel = (e) => { e.preventDefault(); cancel.click(); };
    document.body.append(d); d.showModal(); go.focus();
  });
}
