// APP-look (app-look/screens2, Checked.html): the check sheet. First level: "Checked by your device", when, the three
// lines that hold for this model right now, and "Check again". Today's whole verification sheet and the text of "How
// r0 knows which model answered" stand behind "Every check, one by one"; what r0 can still see behind its own row.
// Opened from the line, from "See how" and from the dot in the model list (with "Use this model").
import { useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Config } from '../lib/api.ts';
import type { Verified } from '../lib/verify.ts';
import { checkSummary, agoWords, type CheckLine } from '../lib/checkLines.ts';
import { plainSummary } from '../lib/plainChecks.ts';
import { HOPS, SEES_LABEL } from '../lib/onboarding.ts';
import { VerifySheet, sheetTitle } from './Badge.tsx';
import { HowKnowCard } from './HowKnowCard.tsx';
import { Sheet } from './Sheet.tsx';
import { Rows } from './Rows.tsx';
import { Icon } from './icons.tsx';
import type { LastReceipt } from '../lib/lastReceipt.ts';

type Props = {
  v?: Verified; cfg: Config; busy: boolean; onReverify: () => void; same?: number; onClose: () => void;
  /** the model's full name (the check sheet keeps it) */ modelName: string;
  /** opened from the model list: "Use this model" */ pick?: { use?: () => void };
  /** from the model list: what the row's second line leaves out */ extra?: ComponentChildren;
  /** a Shielded model: who reads it, what is swapped, what can be missed */ shielded?: boolean; reader?: string;
  incognito?: boolean; onReceipt?: (r: LastReceipt) => void;
  /** on the desktop: the column on the right, where the receipt opens */ col?: (p: { title: string; onClose: () => void; onBack?: () => void; children: ComponentChildren }) => any;
};

const Mark = ({ s }: { s: CheckLine['state'] | 'shield' }) => s === 'ok' ? <span class="ck-ic ok"><Icon name="check" size={22} /></span>
  : s === 'fail' ? <span class="ck-ic bad"><Icon name="cross" size={22} /></span>
  : s === 'shield' ? <span class="ck-ic sh" aria-hidden="true"><span class="mdot shielded" /></span>
  : <span class="ck-ic note" aria-hidden="true"><span class="ck-ring" /></span>;
const SPOKEN: Record<CheckLine['state'], string> = { ok: 'Holds: ', note: 'Not shown, with a note: ', fail: 'Failed: ' };

export function CheckedSheet(p: Props) {
  const [page, setPage] = useState<'' | 'every' | 'see'>('');
  const checks = useRef<HTMLDivElement>(null);
  const { v, busy, shielded } = p;
  const kind = shielded ? 'shield' : busy && !v ? 'checking' : !v ? 'checking' : v.state === 'demo' ? 'demo' : v.unreached ? 'unreached' : 'done';
  const sum = kind === 'done' ? checkSummary(v!) : undefined;
  const reader = p.reader || 'The provider';
  const title = page === 'every' ? (shielded ? 'How Shielded works' : 'Every check, one by one') : page === 'see' ? 'What r0 can still see'
    : kind === 'shield' ? `${reader} can read it` : kind === 'checking' ? 'Checking…' : kind === 'demo' ? sheetTitle(v) : kind === 'unreached' ? 'Not checked yet' : sum!.title;
  const sub = kind === 'checking' ? 'Your device is checking the machine. Nothing is sent before that.'
    : kind === 'shield' ? 'Names and other details your device finds are swapped first. Some can be missed.'
    : kind === 'done' && sum!.title !== 'Stopped' ? `${agoWords(v!.verifiedAt) === 'a moment ago' ? 'Just now' : agoWords(v!.verifiedAt).replace(/^./, (x) => x.toUpperCase())}, before anything was sent.`
    : plainSummary(v);
  const lines: { s: CheckLine['state'] | 'shield'; title: string; text: string }[] = kind === 'shield' ? [
    { s: 'shield', title: `${reader} reads it`, text: 'r0\'s gateway passes the swapped text on to the provider, which reads it and answers.' },
    { s: 'shield', title: 'Names and other details are swapped first', text: 'Before sending, your device swaps the personal details it detects for placeholders.' },
    { s: 'shield', title: 'Some can be missed', text: 'Your device puts the real details back into the answer. There is no hardware check and no receipt for Shielded answers.' },
  ] : sum ? sum.lines.map((l) => ({ s: l.state, title: l.title, text: l.text })) : [];
  const Box = p.col ?? Sheet;
  return (
    <Box title={title} onClose={p.onClose} onBack={page ? () => setPage('') : undefined}>
      {page === 'every' ? <div class="spage ck-every">
        {/* four fixes (4): a line not fully shown has one short sentence on the first level; today's full words are here */}
        {sum && sum.lines.some((l) => l.long) && <ul class="ck-lines ck-long" aria-label="The notes in full">
          {sum.lines.filter((l) => l.long).map((l) => <li key={l.id} class={`ck-${l.state}`}><Mark s={l.state} /><span><b><span class="sr-only">{SPOKEN[l.state]}</span>{l.title}</b><span>{l.long}</span></span></li>)}
        </ul>}
        <HowKnowCard v={v} modelName={p.modelName} shielded={shielded} incognito={p.incognito} onClose={() => setPage('')}
          onVerify={() => checks.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })} onReceipt={(r) => p.onReceipt?.(r)} />
        {!shielded && <div ref={checks}><VerifySheet v={v} cfg={p.cfg} busy={busy} onReverify={p.onReverify} same={p.same} /></div>}
      </div>
      : page === 'see' ? <div class="spage ck-see">
        <p class="small muted">To us your message is a closed envelope. We see its size, the time, the model and your IP address; we don't see your words or the answer.</p>
        {HOPS.filter((h) => h.id === 'relay' || h.id === 'gateway').map((h) => (
          <section key={h.id} class="sees-card" aria-label={SEES_LABEL[h.id]}>
            <h3>{h.name} <span class="small muted">run by {h.runBy}</span></h3>
            <ul class="sees">
              {h.sees.map((t) => <li key={t} class="yes"><Icon name="check" size={13} /><span><span class="sr-only">Sees: </span>{t}</span></li>)}
              {h.cannotSee.map((t) => <li key={t} class="no"><Icon name="cross" size={13} /><span><span class="sr-only">Cannot see: </span>{t}</span></li>)}
            </ul>
          </section>
        ))}
        <p class="small muted">Today r0 runs both the relay and the gateway, so you trust r0 not to combine what they see. Neither can read your messages.</p>
      </div>
      : <div class="ck-top">
        <p class={`ck-sub${kind === 'done' && sum!.title === 'Stopped' ? ' bad' : ''}`} role="status">{sub}</p>
        {lines.length > 0 && <ul class="ck-lines" aria-label="What your device checked">
          {lines.map((l) => <li key={l.title} class={`ck-${l.s}`}><Mark s={l.s} /><span><b>{l.s !== 'shield' && <span class="sr-only">{SPOKEN[l.s]}</span>}{l.title}</b><span>{l.text}</span></span></li>)}
        </ul>}
        {kind === 'done' && <p class="ck-if">If one of these fails, nothing leaves your device.</p>}
        {p.extra}
        <Rows open={(id) => setPage(id as 'every' | 'see')} rows={[{ id: 'every', name: shielded ? 'How Shielded works' : 'Every check, one by one' }, { id: 'see', name: 'What r0 can still see' }]} />
        {!shielded && <button class="btn ghost block ck-again" disabled={busy} onClick={p.onReverify}>{busy ? 'Verifying…' : 'Check again'}</button>}
        {p.pick && <div class="sheet-use">
          <button class="btn" disabled={!p.pick.use} onClick={p.pick.use}>Use this model</button>
          {!p.pick.use && <p class="small muted">It cannot be used until it passes this device's check.</p>}
        </div>}
      </div>}
    </Box>
  );
}
