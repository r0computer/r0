// NIGHT-2d: the one place that finds the wallet in this browser.
// Before, every screen read window.ethereum once while it drew. Two kinds of wallet were missed:
// (1) wallets that put window.ethereum in place after the page started (MetaMask's app browser documents the
//     'ethereum#initialized' event for this): the screen said "No browser wallet found" and kept saying it;
// (2) wallets that only announce themselves through EIP-6963 (a desktop browser with several wallet extensions, a
//     wallet set not to take window.ethereum): never seen at all.
// window.ethereum still wins when it is there, so nothing changes for a browser with one injected wallet. Otherwise the
// first wallet that announced itself is used. Screens call useBrowserEth() so they draw again when a wallet turns up.
import { useEffect, useState } from 'preact/hooks';

export type Announced = { info: { uuid: string; name: string; rdns?: string; icon?: string }; provider: any };

const announced: Announced[] = [];
const subs = new Set<() => void>();
let started = false, lastSeen: any;

// NIGHT-2j: with several wallet extensions (MetaMask and Rabby, say) window.ethereum belongs to whichever one won the
// race for it, and the user could not choose. When two or more wallets announce themselves, Account offers one Connect
// button per wallet; the choice (the wallet's rdns, or its name) is kept on this device and used everywhere after.
const PICK = 'r0-wallet-pick';
const idOf = (a: Announced) => a.info.rdns || a.info.name;
function picked(): Announced | undefined {
  let id: string | null = null;
  try { id = localStorage.getItem(PICK); } catch { /* storage blocked */ }
  return id ? announced.find((a) => idOf(a) === id) : undefined;
}
/** The wallet r0 talks to: the one picked in Account (when it is still there), else window.ethereum, else the first
 *  EIP-6963 wallet. */
export function browserEth(): any {
  const g = globalThis as any;
  if (!started) watchBrowserWallet();
  return picked()?.provider ?? g.ethereum ?? announced[0]?.provider;
}
/** Name of the wallet in use when r0 knows it: the picked one, or the EIP-6963 wallet used without window.ethereum. */
export function browserWalletName(): string | undefined {
  return picked()?.info.name ?? ((globalThis as any).ethereum ? undefined : announced[0]?.info.name);
}
/** The wallets that announced themselves, one per wallet (by rdns or name), for a choice when there are several. */
export function browserWallets(): { id: string; name: string; picked: boolean }[] {
  const p = picked(), seen = new Set<string>(), out: { id: string; name: string; picked: boolean }[] = [];
  for (const a of announced) { const id = idOf(a); if (seen.has(id)) continue; seen.add(id); out.push({ id, name: a.info.name, picked: a === p }); }
  return out;
}
/** Use this announced wallet from now on (kept on this device). */
export function pickBrowserWallet(id: string): void {
  try { localStorage.setItem(PICK, id); } catch { /* storage blocked: used for this page only below */ }
  const a = announced.find((x) => idOf(x) === id);
  if (a) { const i = announced.indexOf(a); announced.splice(i, 1); announced.unshift(a); } // also without storage
  changed();
}

function changed() {
  const now = browserEth();
  if (now === lastSeen) return;
  lastSeen = now;
  for (const f of [...subs]) f();
}

/** Starts listening once: EIP-6963 announcements, the late-injection event and a few short looks. */
export function watchBrowserWallet(): void {
  const g = globalThis as any;
  if (started || typeof g.addEventListener !== 'function') return;
  started = true; lastSeen = browserEth();
  g.addEventListener('eip6963:announceProvider', (ev: any) => {
    const d = ev?.detail;
    if (!d?.provider || typeof d.provider.request !== 'function' || typeof d.info?.uuid !== 'string') return;
    if (announced.some((a) => a.info.uuid === d.info.uuid || a.provider === d.provider)) return;
    announced.push({ info: { uuid: d.info.uuid, name: String(d.info.name ?? 'Wallet').slice(0, 60), rdns: d.info.rdns }, provider: d.provider });
    changed();
  });
  g.addEventListener('ethereum#initialized', changed);
  try { g.dispatchEvent(new Event('eip6963:requestProvider')); } catch { /* no events here */ }
  // Some app browsers set window.ethereum late without any event: look again a few times, then stop.
  for (const ms of [300, 1000, 2500, 5000]) setTimeout(changed, ms);
}

/** For screens: the wallet now, drawn again when one turns up later. */
export function useBrowserEth(): any {
  const [, bump] = useState(0);
  useEffect(() => {
    watchBrowserWallet();
    const f = () => bump((n) => n + 1);
    subs.add(f);
    if (browserEth() !== lastSeen) changed();
    return () => { subs.delete(f); };
  }, []);
  return browserEth();
}

// NIGHT-2k: the user can switch accounts inside the wallet while r0 is open. r0 kept the address from the moment of
// connecting, so Account went on showing the old address and its balance, and a payment stopped with "connect the new
// account in Account" when Account had no way to do that. Account now reads the wallet's current account (eth_accounts:
// no prompt) and follows 'accountsChanged'.
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const firstAddr = (a: unknown): string | undefined => Array.isArray(a) && typeof a[0] === 'string' && ADDR.test(a[0]) ? a[0] : undefined;
/** The account the wallet uses now, without a prompt; undefined when it gives none (locked, or this site not allowed). */
export async function currentAccount(eth: any): Promise<string | undefined> {
  try { return firstAddr(await eth?.request?.({ method: 'eth_accounts' })); } catch { return undefined; }
}
/** Calls `f` with the wallet's new account (undefined when it gives none) on each switch. Returns the way to stop. */
export function onAccountChange(eth: any, f: (a: string | undefined) => void): () => void {
  if (typeof eth?.on !== 'function') return () => {};
  const h = (a: unknown) => f(firstAddr(a));
  try { eth.on('accountsChanged', h); } catch { return () => {}; }
  return () => { try { (eth.removeListener ?? eth.off)?.call(eth, 'accountsChanged', h); } catch { /* gone */ } };
}

/** Tests only. */
export function _resetBrowserWallet(): void { try { localStorage.removeItem(PICK); } catch { /* none */ } announced.length = 0; subs.clear(); started = false; lastSeen = undefined; }
