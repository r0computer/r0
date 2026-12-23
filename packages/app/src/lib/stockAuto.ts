// K1-fix: the user should not have to notice the chip above the message box. When a message that names a stock token
// (AMDc, amdc, its address) is sent without keldrin's record, the app asks once: Always / Only this time / No. With
// Always the record is fetched before the message goes. Only the token address leaves the device, through r0's relay,
// as with the chip. The choice is a setting on this device (r0- prefix: a panic wipe removes it).
import type { StockHit } from './stockMatch.ts';

export type StockMode = 'ask' | 'always' | 'off';
const MODE_KEY = 'r0-stocks-auto';

export function stockMode(): StockMode {
  try { const v = localStorage.getItem(MODE_KEY); return v === 'always' || v === 'off' ? v : 'ask'; } catch { return 'ask'; }
}
export function setStockMode(m: StockMode): void {
  try { m === 'ask' ? localStorage.removeItem(MODE_KEY) : localStorage.setItem(MODE_KEY, m); } catch { /* storage blocked */ }
}

/** The document name a record is attached under; one per token. */
export const recordName = (symbol: string) => `stock ${symbol}`;
/** True for a document that is keldrin's record (attached by the chip, the question or the button under an answer). */
export const isRecord = (d: { name: string; text: string }) => d.name.startsWith('stock ') && d.text.startsWith('Tokenized stock record for ');

/** Hits in `text` whose record is not among `docs`. `tokensOnly`: only tokens the user named as tokens (AMDc, not AMD). */
export function missingRecords(hits: StockHit[], docs: { name: string }[], tokensOnly: boolean): StockHit[] {
  return hits.filter((h) => (!tokensOnly || h.via === 'token') && !docs.some((d) => d.name === recordName(h.symbol)));
}

/** Records for these tokens, fetched one after the other (at most two). A token keldrin does not answer for is left
 *  out and named in `failed`; nothing else is sent. */
export async function fetchRecords(cfg: import('./api.ts').Config, hits: StockHit[]): Promise<{ docs: { name: string; text: string; summary: string }[]; failed: { symbol: string; why: string }[] }> {
  const k = await import('./stockCheck.ts');
  const docs: { name: string; text: string; summary: string }[] = [], failed: { symbol: string; why: string }[] = [];
  for (const h of hits.slice(0, 2)) {
    try {
      const s = await k.fetchStock(cfg, h.contract);
      const sym = s.resolved.symbol ?? s.check.symbol ?? h.symbol;
      docs.push({ name: recordName(h.symbol), text: k.stockText(sym, s), summary: k.stockSummary(s) });
    } catch (e: any) { failed.push({ symbol: h.symbol, why: e?.message || 'the lookup failed' }); }
  }
  return { docs, failed };
}
