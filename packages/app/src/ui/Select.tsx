// U-select: the app's own dropdown, used instead of every native <select> (the system list opened with a bright blue
// highlight that did not match the app). Same look as the model picker: dark surface, thin border, accent green for
// the chosen item. A button with aria-haspopup="listbox" opens a role="listbox": arrow keys, Home/End, Enter/Space,
// Escape, Tab, type-ahead; closes on a press outside. On phones it opens as a bottom sheet over a scrim (closes on the
// scrim, a swipe down or Close). The list is fixed-positioned under (or above) the button, so scrolling rows and
// sheets do not clip it.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { isPhone, useOutsidePress, useSwipeClose } from './dismiss.ts';

export interface SelectOption<T extends string | number> { value: T; label: string }

let seq = 0;

/** Index of the next option whose label starts with the typed text (case-insensitive), searching after `from`. */
export function typeAhead(labels: string[], typed: string, from: number): number {
  const t = typed.toLowerCase();
  if (!t) return -1;
  for (let k = 1; k <= labels.length; k++) {
    const i = (from + k) % labels.length;
    if (labels[i].toLowerCase().startsWith(t)) return i;
  }
  return -1;
}

/** Whether some of the element is on screen: inside the window and inside every box around it that clips (a sheet's
 *  scrolling body). */
export function shown(el: Element | null): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  let top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
  for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
    if (getComputedStyle(a).overflowY === 'visible') continue;
    const q = a.getBoundingClientRect(); top = Math.max(top, q.top); bottom = Math.min(bottom, q.bottom);
  }
  return r.width > 0 && bottom > top;
}

export function Select<T extends string | number>({ id, label, value, options, onChange, disabled, class: cls }: {
  id?: string; label: string; value: T; options: SelectOption<T>[]; onChange: (v: T) => void; disabled?: boolean; class?: string;
}) {
  const [uid] = useState(() => `sel-${++seq}`);
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number }>();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const cur = Math.max(0, options.findIndex((o) => o.value === value));
  const listId = `${uid}-list`;

  const place = () => {
    const r = btn.current!.getBoundingClientRect();
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const width = Math.max(r.width, 180), left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
    setPos(below >= 160 || below >= above ? { left, top: r.bottom + 4, width, maxH: Math.min(320, below) } : { left, bottom: innerHeight - r.top + 4, width, maxH: Math.min(320, above) });
  };
  const show = (at = cur) => { if (disabled) return; setPhone(isPhone()); place(); setHi(at); setOpen(true); };
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const choose = (i: number) => { const o = options[i]; if (o && o.value !== value) onChange(o.value); close(); };

  useLayoutEffect(() => { if (open) list.current?.focus({ preventScroll: true }); }, [open]);
  useLayoutEffect(() => { if (open) list.current?.querySelector<HTMLElement>(`#${uid}-o${hi}`)?.scrollIntoView({ block: 'nearest' }); }, [open, hi]);
  useOutsidePress(open && !phone, (t) => !!pop.current?.contains(t) || !!btn.current?.contains(t), () => close(false));
  useSwipeClose(pop, open && phone, () => close());
  // A fixed list would float away from its button: when the page scrolls or the window changes size it moves with the
  // button, and closes only once the button is off screen. NIGHT-46b: it used to close on any scroll, so a scroll that
  // was still settling when the button was pressed (a wheel or a page scrolled to bring the button into view, as at
  // 200% text) shut the list at once and the choice could not be made.
  useLayoutEffect(() => {
    if (!open || phone) return;
    const f = (e: Event) => {
      if (pop.current?.contains(e.target as Node)) return;
      if (shown(btn.current)) place(); else close(false);
    };
    addEventListener('scroll', f, true); addEventListener('resize', f);
    return () => { removeEventListener('scroll', f, true); removeEventListener('resize', f); };
  }, [open, phone]);

  const ahead = (key: string, from: number): number => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + key, at: now };
    const labels = options.map((o) => o.label);
    // repeating one letter cycles through the options that start with it
    const t = typed.current.text, same = t.length > 1 && [...t].every((c) => c === t[0]);
    return typeAhead(labels, same ? t[0] : t, same ? from : from - 1);
  };
  const onBtnKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { const i = ahead(e.key, cur); if (i >= 0) { e.preventDefault(); show(i); } }
  };
  const onListKey = (e: KeyboardEvent) => {
    const n = options.length;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(n - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(n - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(hi); }
    else if (e.key === 'Tab') close(false);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { const i = ahead(e.key, hi); if (i >= 0) { e.preventDefault(); setHi(i); } }
  };

  return (
    <>
      <button ref={btn} id={id} type="button" class={`sel-btn ${cls ?? ''} ${open ? 'open' : ''}`} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`${label}: ${options[cur]?.label ?? ''}`} data-value={String(value)}
        onClick={() => (open ? close() : show())} onKeyDown={onBtnKey}>
        <span class="sel-value">{options[cur]?.label ?? ''}</span>
        <Icon name="down" size={14} />
      </button>
      {open && phone && <div class="menu-backdrop" aria-hidden="true" onClick={() => close()} />}
      {open && (
        <div ref={pop} class={`sel-pop ${phone ? 'sheet' : 'pop'}`}
          style={!phone && pos ? { left: `${pos.left}px`, width: `${pos.width}px`, maxHeight: `${pos.maxH}px`, ...(pos.top !== undefined ? { top: `${pos.top}px` } : { bottom: `${pos.bottom}px` }) } : undefined}>
          {phone && <span class="grab" aria-hidden="true" />}
          {phone && <p class="sel-title small muted">{label}</p>}
          <ul ref={list} id={listId} role="listbox" tabIndex={-1} aria-label={label} aria-activedescendant={`${uid}-o${hi}`} onKeyDown={onListKey}>
            {options.map((o, i) => (
              <li key={String(o.value)} id={`${uid}-o${i}`} role="option" aria-selected={i === cur} class={`${i === hi ? 'hi' : ''} ${i === cur ? 'sel' : ''}`}
                onMouseEnter={() => setHi(i)} onClick={() => choose(i)}>
                <span>{o.label}</span>{i === cur && <Icon name="check" size={14} />}
              </li>
            ))}
          </ul>
          {phone && <button type="button" class="sel-close" onClick={() => close()}>Close</button>}
        </div>
      )}
    </>
  );
}
