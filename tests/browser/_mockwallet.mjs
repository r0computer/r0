// A stand-in for the Coinbase Wallet window (keys.coinbase.com), written to the protocol of @base-org/account 2.6.0.
// Playwright serves this page at that address, so no test reaches Coinbase. `account` is the address it hands out;
// `sign` (an exposed function, optional) makes the signature; `mode`: approve | decline.
export const WALLET_HTML = (account, mode = 'approve') => `<!doctype html><title>mock wallet</title><p>mock wallet</p><script>
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const un = (s) => Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16));
const C = { name: 'ECDH', namedCurve: 'P-256' }; let key, target, pair;
const say = (m) => opener.postMessage(m, target ?? '*');
const log = (x) => window.walletLog && window.walletLog(JSON.stringify(x));
addEventListener('message', async (ev) => {
  if (ev.source !== opener) return; const m = ev.data;
  if (m.data?.sdkName) { target = ev.origin; await log({ hello: m.data, origin: ev.origin }); return; }
  if (!m.content) return; const answer = (content) => say({ id: crypto.randomUUID(), requestId: m.id, sender: own, content, timestamp: new Date() });
  if (m.content.handshake) {
    pair = await crypto.subtle.generateKey(C, true, ['deriveKey']); own = hex(await crypto.subtle.exportKey('spki', pair.publicKey));
    const peer = await crypto.subtle.importKey('spki', un(m.sender), C, true, []);
    key = await crypto.subtle.deriveKey({ name: 'ECDH', public: peer }, pair.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return answer(await enc({ result: { value: null } }));
  }
  const { action, chainId } = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: m.content.encrypted.iv }, key, m.content.encrypted.cipherText)));
  await log({ action, chainId });
  if (${JSON.stringify(mode)} === 'decline') return answer(await enc({ result: { error: { code: 4001, message: 'User denied' } } }));
  const value = action.method === 'wallet_connect' ? { accounts: [{ address: ${JSON.stringify(account)}, capabilities: {} }] }
    : action.method === 'eth_requestAccounts' ? [${JSON.stringify(account)}]
    : window.walletSign ? await window.walletSign(JSON.stringify(action)) : '0x' + 'ab'.repeat(500);
  answer(await enc({ result: { value } }));
});
let own = '';
async function enc(o) { const iv = crypto.getRandomValues(new Uint8Array(12)); return { encrypted: { iv, cipherText: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(o))) } }; }
say({ event: 'PopupLoaded', id: crypto.randomUUID() });
</script>`;
