// SVAG-in: when the message being typed names SVAG, one of its tokens, an X account that launched one, or a wallet
// address with a question about earnings, one chip above the message box offers "Ask SVAG about 0x12…ab". Matching
// happens on this device; only a tap sends that one address or handle, through r0's relay to r0's server, which asks
// SVAG. The record is attached to the message as data, with its source. Only on a device that opened #/svag.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import { Icon } from './icons.tsx';
import { svagOn } from '../lib/svagLink.ts';

type Lib = typeof import('../lib/svag.ts');

export function SvagChip({ cfg, draft, attached, disabled, onAttach, onNote }: {
  cfg: Config; draft: string; /** names of records already attached to this message */ attached: string[]; disabled?: boolean;
  onAttach: (r: { name: string; text: string; summary: string; kind: 'svag' }) => boolean; onNote: (s: string) => void;
}) {
  const on = svagOn();
  const [lib, setLib] = useState<Lib>();
  const [list, setList] = useState<import('../lib/svag.ts').SvagToken[]>([]);
  const [own, setOwn] = useState<string>();
  const [m, setM] = useState<{ hits: import('../lib/svag.ts').SvagHit[]; needWallet: boolean }>({ hits: [], needWallet: false });
  const [busy, setBusy] = useState<string>();
  const [told, setTold] = useState<string>();
  const run = useRef(0);
  // The list is loaded when the message box appears (every 6 hours through the relay), never while typing.
  useEffect(() => {
    if (!on) return;
    let live = true;
    import('../lib/svag.ts').then((l) => { if (!live) return; setLib(l); setList(l.keptSvagList()); return l.svagList(cfg); }).then((x) => { if (live && x?.length) setList(x); }).catch(() => {});
    import('../lib/wallet.ts').then((w) => w.getWallet()).then((w) => { if (live && w?.address) setOwn(w.address); }).catch(() => {});
    return () => { live = false; };
  }, [cfg, on]);
  useEffect(() => {
    const id = ++run.current;
    if (!lib || !draft.trim()) { setM({ hits: [], needWallet: false }); return; }
    const t = setTimeout(() => { if (id === run.current) setM(lib.matchSvag(draft, list, own)); }, 200);
    return () => clearTimeout(t);
  }, [draft, list, own, lib]);
  useEffect(() => { if (!draft.trim()) setTold(undefined); }, [draft]);
  if (!on || disabled || !lib) return null;
  const open = m.hits.filter((h) => !attached.includes(lib.svagRecordName(h)));
  const hit = open[0];
  // one chip; only a ticker SVAG lists more than once shows each of its tokens (at most three), so nothing is guessed
  const shown = hit?.pick ? open.filter((h) => h.pick && h.label.split(' ')[0] === hit.label.split(' ')[0]).slice(0, 3) : hit ? [hit] : [];
  if (!hit && !m.needWallet && !told) return null;
  async function ask(h: import('../lib/svag.ts').SvagHit) {
    setBusy(h.q);
    try {
      const a = await lib!.fetchSvag(cfg, h.q);
      if (!onAttach({ name: lib!.svagRecordName(h), text: lib!.svagText(h, a), summary: lib!.svagSummary(h, a), kind: 'svag' })) return;
      setTold(lib!.firstSvagTap() ? lib!.WHO_SEES : undefined);
    } catch (e: any) { onNote(e?.message || 'SVAG could not be reached right now. Your message can still be sent without its record.'); }
    finally { setBusy(undefined); }
  }
  return (
    <div class="stock-chips svag-chips">
      {shown.map((h) => <button key={h.q} class="chip stock-chip svag-chip" disabled={!!busy} onClick={() => ask(h)}
        title={`Sends only ${h.kind === 'creator' ? 'this X account' : 'this address'} (${h.q}) through r0's relay; r0's server asks SVAG. Nothing else from your message.`}>
        <Icon name="search" size={13} />{busy === h.q ? `Asking SVAG about ${h.label}…` : `Ask SVAG about ${h.label}${h.own ? ' (your wallet in r0)' : ''}`}
      </button>)}
      {!hit && m.needWallet && <p class="small muted svag-need" role="status">To ask SVAG what a wallet has earned, add the wallet address to your message.</p>}
      {told && <p class="small muted stock-told" role="status">{told}</p>}
    </div>
  );
}
