// U-acctmenu: the side menu's links fold into one row pinned at its bottom ("Account · N credits"), so the chat list
// gets the room. The row opens a menu upward (a bottom sheet on phones): Account, Credits, Settings; "Check it yourself"
// and "About r0", each opening its pages in the same menu; Panic wipe apart, in red, with its two-step confirmation; the social links last.
// A menu button + role=menu: arrow keys, Home/End, Escape returns focus to the row; it closes like every other popover
// (tap outside, Escape, swipe down on phones, the Close item).
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { isPhone, useOutsidePress, useSwipeClose } from './dismiss.ts';
import LINKS from '../../../attest/src/social.json';

export type AcctSheet = 'account' | 'credits' | 'settings' | 'keys';
// TG-link: our social links come from one list (packages/attest/src/social.json), shared with the docs footer and
// checked against the other footers by test; a new one (Discord) is one line there plus its icon.
export const SOCIAL = (LINKS as { name: string; href: string; icon: 'github' | 'x' | 'telegram' }[]).map((l) => [l.name, l.href, l.icon] as [string, string, 'github' | 'x' | 'telegram']);
/** U-social-b: a plain text mark, no logo. The page says $R0 is not launched: no address, no price, nothing to buy. */
const SOON = 'https://r0.computer/token';
// APP-look four fixes (2): the pages stand behind two rows. "Check it yourself" opens the checks, "About r0" the pages
// that explain r0. Same pages and addresses as before; nothing is gone.
const CHECKS: [string, string][] = [['#/verify', 'Verify a receipt'], ['#/integrity', 'Verify this app'], ['#/status', 'Status'], ['https://proof.r0.computer', 'Check the chain']];
const ABOUT: [string, string][] = [['#/intro', 'Path of a message'], ['#/how', 'How it works'], ['https://docs.r0.computer/build.html', 'Build with r0']];
type Sub = '' | 'checks' | 'about';
const SUB_TITLE = { checks: 'Check it yourself', about: 'About r0' } as const;

/** Two presses: the first arms it (and says so), the second erases. Disarms by itself after 4 s. */
export function PanicButton({ onPanic, armed, setArmed, big, item }: { onPanic: () => void; armed: boolean; setArmed: (b: boolean) => void; big?: boolean; item?: boolean }) {
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  return (
    <button role={item ? 'menuitem' : undefined} class={`${big ? 'btn ghost' : 'link'} danger panic ${armed ? 'armed' : ''}`} onClick={() => (armed ? onPanic() : setArmed(true))} aria-live="polite">
      {armed ? 'Press again to erase everything' : 'Panic wipe'}
    </button>
  );
}

export function AccountMenu({ onLock, credits, keys, onSheet, onPage, onPanic, panicArmed, setPanicArmed }: {
  /** absent when the vault opens by itself (device key) */ onLock?: () => void; credits: number | string; keys: boolean; onSheet: (s: AcctSheet) => void; onPage: () => void;
  onPanic: () => void; panicArmed: boolean; setPanicArmed: (b: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [sub, setSub] = useState<Sub>('');
  const row = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const close = (refocus = true) => { setOpen(false); setSub(''); if (refocus) row.current?.focus(); };
  useLayoutEffect(() => { if (open) { setPhone(isPhone()); items()[0]?.focus({ preventScroll: true }); } else setSub(''); }, [open]);
  // a row's page: focus on its first link; back on the first level: focus on the row that opened it
  const from = useRef<Sub>('');
  useLayoutEffect(() => {
    if (!open) return;
    if (sub) menu.current?.querySelector<HTMLElement>('.acct-sub [role="menuitem"]')?.focus({ preventScroll: true });
    else if (from.current) menu.current?.querySelector<HTMLElement>(`[data-sub="${from.current}"]`)?.focus({ preventScroll: true });
    from.current = sub;
    menu.current?.scrollTo?.(0, 0);
  }, [sub]);
  // the keyboard shortcut for panic arms it: show the armed button
  useEffect(() => { if (panicArmed) setOpen(true); }, [panicArmed]);
  useOutsidePress(open && !phone, (t) => !!menu.current?.contains(t) || !!row.current?.contains(t), () => close(false));
  useSwipeClose(menu, open && phone, () => close());
  const onKey = (e: KeyboardEvent) => {
    const all = items(), i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); all[(n + all.length) % all.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowLeft' && sub) { e.preventDefault(); setSub(''); }
    else if (e.key === 'ArrowRight' && (document.activeElement as HTMLElement)?.dataset?.sub) { e.preventDefault(); setSub((document.activeElement as HTMLElement).dataset.sub as Sub); }
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? all.length - 1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === 'Tab') close(false);
  };
  const sheet = (s: AcctSheet) => { setOpen(false); onSheet(s); };
  const n = typeof credits === 'number' ? `${credits} credit${credits === 1 ? '' : 's'}` : `${credits} credits`;
  return (
    <div class="acct">
      {open && phone && <div class="menu-backdrop" aria-hidden="true" onClick={() => close()} />}
      {open && (
        <div ref={menu} id="acct-menu" class={`acct-menu ${phone ? 'sheet' : 'pop'}`} role="menu" aria-label={sub ? SUB_TITLE[sub] : 'Account and help'} onKeyDown={onKey}>
          {phone && <span class="grab" aria-hidden="true" />}
          {/* screens2 / four fixes (2): the head of the other sheets, a title and the X (no Close bar); a row's page has a back arrow */}
          <div class="acct-head" role="none">
            {sub && <button role="menuitem" class="x back acct-back" onClick={() => setSub('')} aria-label="Back"><Icon name="back" size={20} /></button>}
            <span class="acct-title" aria-hidden="true">{sub ? SUB_TITLE[sub] : 'Account and help'}</span>
          </div>
          {!sub && <>
          <button role="menuitem" onClick={() => sheet('account')}>Account</button>
          <button role="menuitem" onClick={() => sheet('credits')}>Credits <span class="muted">{n}</span></button>
          <button role="menuitem" onClick={() => sheet('settings')}>Settings</button>
          {onLock && <button role="menuitem" onClick={() => { setOpen(false); onLock(); }}>Lock now</button>}
          <div role="separator" class="sep" />
          <button role="menuitem" class="acct-more" data-sub="checks" aria-haspopup="menu" onClick={() => setSub('checks')}>Check it yourself <Icon name="chev" size={16} /></button>
          <button role="menuitem" class="acct-more" data-sub="about" aria-haspopup="menu" onClick={() => setSub('about')}>About r0 <Icon name="chev" size={16} /></button>
          <div role="separator" class="sep" />
          <PanicButton item onPanic={onPanic} armed={panicArmed} setArmed={setPanicArmed} />
          <div role="separator" class="sep" />
          <div class="social" role="group" aria-label="r0 elsewhere">
            {SOCIAL.map(([name, href, icon]) => <a role="menuitem" class="icon" href={href} target="_blank" rel="noopener noreferrer" aria-label={`r0 on ${name}`} title={name}><Icon name={icon} size={16} /></a>)}
            <a role="menuitem" class="icon ticker" href={SOON} target="_blank" rel="noopener noreferrer" aria-label="$R0, coming soon" title="$R0: coming soon">$R0</a>
          </div>
          </>}
          {sub && <div class="acct-sub" role="none">
            {(sub === 'checks' ? CHECKS : ABOUT).map(([href, label]) => <a role="menuitem" href={href} {...(href[0] === '#' ? {} : { target: '_blank', rel: 'noopener noreferrer' })} onClick={() => { setOpen(false); onPage(); }}>{label}</a>)}
            {/* APP-look preview only (app-look/intro step 1): the owner can open the intro again; never in a release build */}
            {sub === 'about' && (import.meta as any).env?.VITE_R0_PREVIEW_NS && <a role="menuitem" href="#/intro" onClick={() => { setOpen(false); onPage(); }}>Intro</a>}
            {sub === 'about' && keys && <button role="menuitem" class="desktop-only" onClick={() => sheet('keys')}>Keyboard shortcuts</button>}
          </div>}
          {/* the close button sits in the header like the other sheets (last for the keyboard) */}
          <button role="menuitem" class="x acct-x" onClick={() => close()} aria-label="Close"><Icon name="close" size={phone ? 22 : 18} /></button>
        </div>
      )}
      {/* APP-look: the credits on the left (they open Credits), Account on the right (it opens this menu) */}
      <div class="acct-foot">
        <button class="acct-credits" data-credits={String(credits)} onClick={() => onSheet('credits')} aria-label={`Credits: ${n}`}>{n}</button>
        <button ref={row} class={`acct-row ${open ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 'acct-menu' : undefined}
          data-credits={String(credits)} onClick={() => (open ? close() : setOpen(true))} aria-label={`Account · ${n}`}>
          <span class="acct-label">Account</span>
        </button>
      </div>
    </div>
  );
}
