// U-menu: a row's "..." menu that is never clipped by the scrolling list it sits in. It is positioned fixed against
// the viewport next to its button (opening upward when there is no room below); on phones it is a bottom sheet with
// every action and a Cancel button. Scrolling the list or resizing closes it, so it never floats away from its row.
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useEffect, useRef, useState } from 'preact/hooks';
import { PHONE, useSwipeClose } from './dismiss.ts';

export const PHONE_MENU = PHONE;

export function RowMenu({ anchor, title, onClose, children }: { anchor: HTMLElement | null | undefined; title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sheet] = useState(() => typeof matchMedia === 'function' && matchMedia(PHONE_MENU).matches);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number; up: boolean }>();
  const place = () => {
    const m = ref.current;
    if (!m || !anchor || sheet) return;
    const r = anchor.getBoundingClientRect(), h = m.offsetHeight, w = m.offsetWidth, vh = innerHeight, vw = innerWidth, gap = 2, edge = 8;
    const below = vh - r.bottom - gap - edge, above = r.top - gap - edge;
    const up = h > below && above > below;
    const room = up ? above : below;
    const top = up ? Math.max(edge, r.top - gap - Math.min(h, room)) : r.bottom + gap;
    setPos({ top, left: Math.max(edge, Math.min(r.right - w, vw - w - edge)), maxHeight: Math.max(120, room), up });
  };
  useLayoutEffect(place, [anchor, children]);
  // focus the first action once the menu is placed (a hidden element cannot take focus)
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (focused.current || (!sheet && !pos)) return;
    focused.current = true;
    (ref.current?.querySelector('[role^="menuitem"]') as HTMLElement | null)?.focus({ preventScroll: true });
  }, [pos]);
  useEffect(() => {
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onResize = () => { if (!sheet) onClose(); };
    addEventListener('scroll', onScroll, true); addEventListener('resize', onResize);
    return () => { removeEventListener('scroll', onScroll, true); removeEventListener('resize', onResize); };
  }, []);
  useSwipeClose(ref, sheet, onClose); // U-dismiss
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    if (e.key === 'Home' || e.key === 'End') { items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); return; } // SA-keyboard
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  if (sheet) {
    return (
      <>
        <div class="menu-backdrop" aria-hidden="true" onClick={onClose} />
        <div ref={ref} class="row-menu sheet" role="menu" aria-label={title} onKeyDown={onKey}>
          <span class="grab" aria-hidden="true" />
          <p class="menu-title small muted">{title}</p>
          {children}
          <button class="menu-cancel" onClick={onClose}>Cancel</button>
        </div>
      </>
    );
  }
  return (
    <div ref={ref} class={`row-menu fixed ${pos?.up ? 'up' : ''}`} role="menu" aria-label={title} onKeyDown={onKey}
      style={pos ? { top: `${pos.top}px`, left: `${pos.left}px`, maxHeight: `${pos.maxHeight}px` } : { visibility: 'hidden', top: '0px', left: '0px' }}>
      {children}
    </div>
  );
}
