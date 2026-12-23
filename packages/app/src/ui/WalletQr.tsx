// W-wallet-qr: the wallet address as a QR code, made on this device by r0's own encoder (lib/qr.ts). It holds the
// plain address only (no amount, no network), so any wallet app can scan it into its "send to" field.
import { encodeQr, qrPath } from '../lib/qr.ts';

export function WalletQr({ id, address }: { id: string; address: string }) {
  const q = encodeQr(address), dim = q.size + 8;
  return (
    <figure class="wallet-qr" id={id}>
      <svg viewBox={`0 0 ${dim} ${dim}`} width="176" height="176" role="img" aria-label={`QR code of the wallet address ${address}`} shape-rendering="crispEdges">
        <rect width={dim} height={dim} class="qr-light" />
        <path d={qrPath(q, 4)} class="qr-dark" />
      </svg>
      <figcaption class="small muted">Scan it with another wallet app to fill in this address. Send on Base Sepolia only: r0 does not see or use funds sent on other networks.</figcaption>
    </figure>
  );
}
