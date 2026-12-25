import { browserEth } from './browserWallet.ts';
// W-trade-wallets: other phone wallets without an extension. A link opens app.r0.computer inside the wallet app's own
// browser, where its built-in wallet is a browser wallet that signs. Nothing about the order or the user is in the link.
// Only formats read on the wallet's own documentation are listed (checked 2026-12-23):
// MetaMask: https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks/
// ("https://link.metamask.io/dapp/{dappUrl}", example with the bare host). Coinbase Wallet is covered by Create wallet
// (Base Account window). Others are added once their documentation can be read.
export const APP_HOST = 'app.r0.computer';
export const WALLET_APPS: ReadonlyArray<{ name: string; href: string }> = [
  { name: 'MetaMask', href: `https://link.metamask.io/dapp/${APP_HOST}` },
];
/** A phone or tablet without a wallet in this page: the only case where the links help. */
export function showWalletApps(): boolean {
  if (browserEth()) return false;
  try { return globalThis.matchMedia?.('(pointer: coarse)').matches === true; } catch { return false; }
}
export const WALLET_APP_NOTE = 'Opens r0 inside that app\'s own browser, where its wallet signs. Your order and chats on this device do not go with it: type the order again there.';
