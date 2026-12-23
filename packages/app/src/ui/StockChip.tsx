// K1-chat: when the message being typed names a tokenized stock on keldrin's list (matched on this device), a small chip
// above the message box offers "Check AMDc with keldrin". Only a tap sends anything: that token's address, through r0's
// relay to r0's server, which asks keldrin. The record is attached to the message as data, with its source.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import { Icon } from './icons.tsx';
import { nameCore } from '../lib/stockMatch.ts';

const SEEN = 'r0-stocks-chip-seen'; // the one-line explanation was shown once
/** Text that could name a stock: any two Latin letters in a row, or an address. K1-fix: this used to want capitals,
 *  so "amdc fiyatı ne?" never reached the matcher. */
const MAYBE = /\p{Script=Latin}{2}|0x[0-9a-fA-F]{40}/u;

export function StockChips({ cfg, draft, attached, disabled, onAttach, onNote }: {
  cfg: Config; draft: string; /** symbols already attached to this message */ attached: string[]; disabled?: boolean;
  onAttach: (r: { name: string; text: string; summary: string; kind: 'stock' }) => boolean; onNote: (s: string) => void;
}) {
  const [hits, setHits] = useState<import('../lib/stockMatch.ts').StockHit[]>([]);
  const [list, setList] = useState<import('../lib/stockMatch.ts').StockToken[]>([]);
  const [busy, setBusy] = useState<string>();
  const [told, setTold] = useState<string>();
  const run = useRef(0);
  // The list is loaded when the message box first appears (once a day through the relay), never while typing: a
  // request whose timing follows the typing would say when someone writes, even though it carries nothing of it.
  useEffect(() => { let live = true; import('../lib/stockMatch.ts').then((m) => { if (live) setList(m.keptStockList()); return m.stockList(cfg); }).then((l) => { if (live && l.length) setList(l); }).catch(() => {}); return () => { live = false; }; }, [cfg]);
  useEffect(() => {
    const id = ++run.current;
    if (!MAYBE.test(draft) || !list.length) { setHits([]); return; }
    const t = setTimeout(async () => {
      const m = await import('../lib/stockMatch.ts');
      if (id === run.current) setHits(m.matchStocks(draft, list));
    }, 200);
    return () => clearTimeout(t);
  }, [draft, list]);
  useEffect(() => { if (!draft.trim()) setTold(undefined); }, [draft]);
  const shown = hits.filter((h) => !attached.includes(h.symbol));
  if (disabled || (!shown.length && !told)) return null;
  async function check(h: import('../lib/stockMatch.ts').StockHit) {
    setBusy(h.contract);
    try {
      const k = await import('../lib/stockCheck.ts');
      const s = await k.fetchStock(cfg, h.contract);
      const sym = s.resolved.symbol ?? s.check.symbol ?? h.symbol;
      if (!onAttach({ name: `stock ${sym}`, text: k.stockText(sym, s), summary: k.stockSummary(s), kind: 'stock' })) return;
      let first = false;
      try { first = !localStorage.getItem(SEEN); localStorage.setItem(SEEN, '1'); } catch { /* */ }
      setTold(first ? `Sent: only the token address of ${h.symbol}, through r0's relay to r0's server, which asked keldrin. Your message was not sent; keldrin's record is attached to it as data.` : undefined);
    } catch (e: any) { onNote(e?.message || 'The lookup failed.'); }
    finally { setBusy(undefined); }
  }
  return (
    <div class="stock-chips">
      {shown.map((h) => (
        <button key={h.contract} class="chip stock-chip" disabled={!!busy} onClick={() => check(h)}
          title={`Sends only ${h.symbol}'s token address (${h.contract}) through r0's relay; r0's server asks keldrin. Nothing else from your message.`}>
          <Icon name="search" size={13} />{busy === h.contract ? `Checking ${h.symbol}…` : h.via === 'stock' ? `Check ${h.symbol} (tokenized ${nameCore(h.name)}) with keldrin` : `Check ${h.symbol} with keldrin`}
        </button>
      ))}
      {told && <p class="small muted stock-told" role="status">{told}</p>}
    </div>
  );
}
