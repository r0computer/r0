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

/** The wallet r0 talks to: window.ethereum, else the first EIP-6963 wallet. */
export function browserEth(): any {
  const g = globalThis as any;
  if (!started) watchBrowserWallet();
  return g.ethereum ?? announced[0]?.provider;
}
/** Name of the EIP-6963 wallet in use (undefined for window.ethereum). */
export function browserWalletName(): string | undefined {
  return (globalThis as any).ethereum ? undefined : announced[0]?.info.name;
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

/** Tests only. */
export function _resetBrowserWallet(): void { announced.length = 0; subs.clear(); started = false; lastSeen = undefined; }
