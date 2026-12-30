// The sheet of the app (from below on a phone, in the middle on the desktop) and its focus trap. Its own module so
// that screens loaded on their own (Account, the wallet tools) and their unit tests need not load App.tsx.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isPhone, useBackClose, useSwipeClose } from './dismiss.ts';
import { keepFocusIn } from '../lib/focusLost.ts';
import { Icon } from './icons.tsx';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea, input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

/** Keeps keyboard focus inside `el` while active, focuses it on open and gives focus back on close. */
export function useFocusTrap(el: { current: HTMLElement | null }, active = true) {
  useLayoutEffect(() => { // layout effect: focus moves and Tab is trapped as soon as the dialog is in the DOM
    if (!active) return;
    const before = document.activeElement as HTMLElement | null;
    const first = el.current?.querySelector<HTMLElement>('[data-autofocus]') ?? el.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el.current)?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !el.current) return;
      const f = [...el.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const [a, z] = [f[0], f[f.length - 1]];
      const cur = document.activeElement as HTMLElement | null;
      // Focus on something Tab does not stop at (a card focused after its button went away, or the page itself): the
      // browser would move on from there, out of the dialog when nothing tabbable follows. Go to the next (or previous)
      // control inside instead, wrapping around.
      const inside = !!cur && el.current.contains(cur);
      // (focus in a menu or list drawn outside the dialog is left to that menu's own Tab handling)
      if ((inside && !f.includes(cur!)) || !cur || cur === document.body) {
        e.preventDefault();
        const next = inside ? (e.shiftKey ? [...f].reverse().find((x) => cur!.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING) : f.find((x) => cur!.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING)) : undefined;
        (next ?? (e.shiftKey ? z : a)).focus();
        return;
      }
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    addEventListener('keydown', k);
    // Focus goes back only if it is still inside (or nowhere): the side menu closes in the same step as a sheet opened
    // from it (folder instructions on phones), and taking focus back then left it behind the open dialog.
    return () => {
      removeEventListener('keydown', k);
      const now = document.activeElement;
      if (!now || now === document.body || el.current?.contains(now)) before?.focus?.();
    };
  }, [active]);
}

/** A sheet: from below on a phone, in the middle on the desktop. APP-look (app-look/screens2): a row can open its own
 *  page in the same sheet; then the header has a back arrow (onBack), Escape closes it, and focus moves to the
 *  page's title. `size` 'mid' is the 480 px middle sheet of Credits and Settings on the desktop. */
export function Sheet({ title, label, onClose, onBack, size, children }: { title: string; /** the dialog's name when it should stay while its pages change the title */ label?: string; onClose: () => void; onBack?: () => void; size?: 'mid'; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  const esc = useRef<() => void>(onClose); esc.current = onClose; // screens2: Escape closes the sheet, also on a page (Back goes one page back)
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && esc.current(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  // U-dismiss: on phones the sheet also closes on a swipe down (from its head, or anywhere once its content is at the top)
  const [phone] = useState(isPhone);
  useSwipeClose(ref, phone, onClose);
  const [touch] = useState(() => !phone && matchMedia('(pointer: coarse)').matches); // tablets have a Back button too
  useBackClose(touch, onClose);
  useEffect(() => ref.current ? keepFocusIn(ref.current, () => ref.current?.querySelector<HTMLElement>('.sheet-title')) : undefined, []);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } ref.current?.querySelector<HTMLElement>('.sheet-title')?.focus(); ref.current?.querySelector('.sheet-body')?.scrollTo?.(0, 0); }, [title, !!onBack]);
  return (
    <div class="sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={`sheet${size ? ' sheet-' + size : ''}`} role="dialog" aria-modal="true" aria-label={label ?? title} ref={ref} tabIndex={-1}>
        <div class="sheet-head"><span class="grab" aria-hidden="true" />{onBack && <button class="x back" onClick={onBack} aria-label="Back"><Icon name="back" /></button>}<h2 class="sheet-title" tabIndex={-1}>{title}</h2><button class="x" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <div class="sheet-body">{children}</div>
      </div>
    </div>
  );
}

