// U-composer: the chat's disappearing timer as one pill in the composer row ("Disappearing: off"), opening a small
// menu with off / 1 hour / 1 day / 1 week (a bottom sheet on phones). The menu is fixed-positioned above the pill, so
// the horizontally scrolling row never clips it. Closes like every other popover: tap outside, Escape, swipe down
// on phones, the Close item; arrow keys move, Enter picks.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Ttl } from '../lib/chats.ts';
import { Icon } from './icons.tsx';
import { isPhone, useOutsidePress, useSwipeClose } from './dismiss.ts';

export const TTL_CHOICES: [Ttl, string][] = [[null, 'Off'], ['1h', '1 hour'], ['1d', '1 day'], ['1w', '1 week']];
const SHORT: Record<string, string> = { null: 'off', '1h': '1h', '1d': '1d', '1w': '1w' };

/** Pill text: "Disappearing: off", or "Disappearing: 1d · 23h left". */
export function ttlPillText(ttl: Ttl, left?: string): string {
  return `Disappearing: ${SHORT[String(ttl)]}${ttl && left ? ` · ${left} left` : ''}`;
}

/** Returns the pill (for inside the scrolling row) and the menu (to render outside it: the row's overflow and edge
 *  fade would otherwise clip it). */
export function useTtlPicker({ ttl, left, disabled, onPick }: { ttl: Ttl; left?: string; disabled?: boolean; onPick: (t: Ttl) => void }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number }>();
  const pill = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]') ?? [])];
  const close = (refocus = true) => { setOpen(false); if (refocus) pill.current?.focus(); };
  const show = () => {
    const r = pill.current!.getBoundingClientRect();
    setPhone(isPhone());
    setPos({ left: Math.max(8, Math.min(r.left, innerWidth - 208)), bottom: innerHeight - r.top + 6 });
    setOpen(true);
  };
  useLayoutEffect(() => {
    if (!open) return;
    const all = items(); (all.find((e) => e.getAttribute('aria-checked') === 'true') ?? all[0])?.focus({ preventScroll: true });
  }, [open]);
  useOutsidePress(open && !phone, (t) => !!menu.current?.contains(t) || !!pill.current?.contains(t), () => close(false));
  useSwipeClose(menu, open && phone, () => close());
  const pick = (t: Ttl) => { onPick(t); close(); };
  const onKey = (e: KeyboardEvent) => {
    const all = items(), i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); all[(n + all.length) % all.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? all.length - 1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === 'Tab') close(false);
  };
  const pillEl = (
    <button ref={pill} class={`seg ttl-pill ${ttl ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 'ttl-menu' : undefined}
      disabled={disabled} onClick={() => (open ? close() : show())} title="Delete this chat from this device after a set time">
      <Icon name="clock" size={12} />{ttlPillText(ttl, left)}
    </button>
  );
  const menuEl = open ? (
    <>
      {phone && <div class="menu-backdrop" aria-hidden="true" onClick={() => close()} />}
      <div ref={menu} id="ttl-menu" class={`ttl-menu ${phone ? 'sheet' : 'pop'}`} role="menu" aria-label="Delete this chat after" onKeyDown={onKey}
        style={!phone && pos ? { left: `${pos.left}px`, bottom: `${pos.bottom}px` } : undefined}>
        {phone && <span class="grab" aria-hidden="true" />}
        <p class={`ttl-menu-title ${phone ? 'ttl-head' : 'small muted'}`}>Delete this chat after</p>
        {TTL_CHOICES.map(([t, label]) => (
          <button key={String(t)} role="menuitemradio" aria-checked={ttl === t} onClick={() => pick(t)}>
            {label}{ttl === t && <Icon name="check" size={14} />}
          </button>
        ))}
        {/* screens2: the sheet header's close button instead of a Close bar (last for the keyboard) */}
        {phone && <button role="menuitem" class="x acct-x" onClick={() => close()} aria-label="Close"><Icon name="close" size={22} /></button>}
      </div>
    </>
  ) : null;
  return { pill: pillEl, menu: menuEl };
}
