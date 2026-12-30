// APP-look: everything behind the plus. On a phone a sheet from below, on the desktop a 340 px panel above the plus,
// same content: Photo, File, Make image; "This message" (web search with its price, think longer or quick answers,
// compare); "This chat" (persona, wallet, disappearing, incognito). What the model of this chat can't do stays in its
// place in grey with the reason under it. Every tool that is on shows as a chip with a cross in the box (ToolChips).
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './icons.tsx';
import { isPhone, useOutsidePress, useSwipeClose } from './dismiss.ts';
import { useFocusTrap } from './Sheet.tsx';

export interface Switch { on: boolean; toggle: () => void; why?: string; value?: string }
export interface Choice { id: string; label: string; note?: string }
export interface Pick { value: string; choices: Choice[]; current?: string; pick: (id: string) => void; why?: string; state?: string; /** called when its page opens */ open?: () => void; extra?: { label: string; run: () => void } }

export interface ToolsProps {
  onClose: () => void;
  /** the plus button, for focus on close and for outside presses */ anchor: { current: HTMLElement | null };
  photo: { accept: string; why?: string; onFiles: (f: File[]) => void };
  /** the composer's own file input (always there, also for dropped files and tests); the tile is its label */
  file: { title: string; inputId: string };
  makeImage?: Switch;
  web?: Switch;
  longer?: Switch;
  quick?: Switch;
  compare?: Pick;
  persona: Pick;
  wallet: { open: () => void; why?: string };
  ttl?: Pick;
  incognito: Switch;
  disabled?: boolean;
}

type Page = '' | 'compare' | 'persona' | 'ttl';

export function Tools(p: ToolsProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [phone] = useState(isPhone);
  const [page, setPage] = useState<Page>('');
  const close = () => { p.onClose(); requestAnimationFrame(() => p.anchor.current?.focus()); };
  useFocusTrap(ref);
  // APP-rest 7 (inview.mjs): on the desktop the panel opens above the box, whose top can be at 540 px on an empty chat in an
  // 800 px window: 80dvh then ran 61 px off the top. It gets the room above the box (12 px from the top) and scrolls inside.
  useLayoutEffect(() => {
    const el = ref.current; if (!el || phone) return;
    const fit = () => { const top = (el.offsetParent ?? el.parentElement)?.getBoundingClientRect().top; if (top !== undefined) el.style.maxHeight = `${Math.max(160, Math.min(640, top - 8 - 12))}px`; };
    fit(); addEventListener('resize', fit); return () => removeEventListener('resize', fit);
  }, [phone]);
  useLayoutEffect(() => { (ref.current?.querySelector<HTMLElement>('[data-first]') ?? ref.current?.querySelector<HTMLElement>('button, label'))?.focus({ preventScroll: true }); }, [page]);
  useOutsidePress(!phone, (t) => !!ref.current?.contains(t) || !!p.anchor.current?.contains(t), p.onClose);
  useSwipeClose(ref, phone, close);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (page) setPage(''); else close(); } };
  const files = (on: (f: File[]) => void) => (e: Event) => { const t = e.target as HTMLInputElement; const f = [...(t.files ?? [])]; t.value = ''; p.onClose(); if (f.length) on(f); };
  const sub = (title: string, x: Pick, after?: () => void) => (
    <div class="tools-page">
      <div class="tools-sub-head"><button class="tools-back" data-first onClick={() => setPage('')} aria-label="Back to tools"><Icon name="back" size={20} w={1.35} /></button><h2 class="tools-title">{title}</h2></div>
      {x.state && <p class="small muted tools-state" role="status">{x.state}</p>}
      <div role="menu" aria-label={title} class="tools-choices" onKeyDown={menuKeys}>
        {x.choices.map((c) => <button key={c.id} role="menuitemradio" aria-checked={x.current === c.id} class="tools-row" onClick={() => { x.pick(c.id); setPage(''); after?.(); }}>
          <span class="tools-label">{c.label}{c.note && <span class="small muted tools-why">{c.note}</span>}</span>{x.current === c.id && <Icon name="check" size={18} w={1.35} />}
        </button>)}
        {x.extra && <button role="menuitem" class="tools-row" onClick={() => { x.extra!.run(); }}><span class="tools-label">{x.extra.label}</span><Icon name="next" size={18} w={1.35} /></button>}
      </div>
    </div>
  );
  return (
    <>
      {phone && <div class="menu-backdrop tools-backdrop" aria-hidden="true" onClick={close} />}
      <div ref={ref} class={`tools ${phone ? 'sheet-like' : 'pop'}`} role="dialog" aria-modal="true" aria-label="Tools and files" onKeyDown={onKey}>
        {phone && <span class="grab" aria-hidden="true" />}
        {page === 'compare' && p.compare ? sub('Compare models', p.compare)
          : page === 'persona' ? sub('Persona', p.persona)
          : page === 'ttl' && p.ttl ? sub('Delete this chat after', p.ttl)
          : <>
            <div class="tools-tiles">
              <Tile icon="camera" label="Photo" why={p.photo.why} first>
                <input type="file" multiple accept={p.photo.accept} class="sr-only" disabled={!!p.photo.why} onChange={files(p.photo.onFiles)} />
              </Tile>
              <Tile icon="doc" label="File" title={p.file.title} htmlFor={p.file.inputId} />
              {p.makeImage
                ? <button class={`tools-tile ${p.makeImage.on ? 'on' : ''}`} aria-pressed={p.makeImage.on} disabled={!!p.makeImage.why} onClick={() => { p.makeImage!.toggle(); p.onClose(); }}>
                    <Icon name="image" size={22} w={1.35} /><span>Make image</span>{p.makeImage.why && <span class="small tools-why">{p.makeImage.why}</span>}</button>
                : null}
            </div>
            <h3 class="tools-h">This message</h3>
            {p.web && <SwitchRow icon="search" label="Web search" s={p.web} disabled={p.disabled} />}
            {p.longer ? <SwitchRow icon="bolt" label="Think longer" s={p.longer} disabled={p.disabled} />
              : p.quick ? <SwitchRow icon="bolt" label="Quick answers" s={p.quick} disabled={p.disabled} /> : null}
            {p.compare && <NextRow icon="compare" label="Compare models" value={p.compare.value} why={p.compare.why} disabled={p.disabled} onClick={() => { p.compare!.open?.(); setPage('compare'); }} />}
            <h3 class="tools-h">This chat</h3>
            <NextRow icon="smile" label="Persona" value={p.persona.value} why={p.persona.why} onClick={() => setPage('persona')} />
            <NextRow icon="wallet" label="Wallet" why={p.wallet.why} disabled={p.disabled} onClick={() => { p.onClose(); p.wallet.open(); }} />
            {p.ttl && <NextRow icon="clock" label="Disappearing" value={p.ttl.value} why={p.ttl.why} onClick={() => setPage('ttl')} />}
            <SwitchRow icon="incognito" label="Incognito" s={p.incognito} />
          </>}
        {phone && !page && <button class="menu-cancel" onClick={close}>Close</button>}
      </div>
    </>
  );
}

/** Arrow keys, Home and End move through a choice page, as in every other r0 menu. */
function menuKeys(e: KeyboardEvent) {
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  const to = e.key === 'ArrowDown' ? (i + 1) % items.length : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
  if (to < 0 || !items.length) return;
  e.preventDefault(); items[to].focus();
}

function Tile({ icon, label, why, title, first, htmlFor, children }: { icon: IconName; label: string; why?: string; title?: string; first?: boolean; htmlFor?: string; children?: ComponentChildren }) {
  // a label around (or for) the file input: one tap opens the picker on every browser, iPhone included
  return (
    <label class={`tools-tile ${why ? 'off' : ''}`} title={title} tabIndex={why ? -1 : 0} data-first={first || undefined} aria-disabled={why ? 'true' : undefined} for={htmlFor}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !why) { e.preventDefault(); ((htmlFor ? document.getElementById(htmlFor) : e.currentTarget.querySelector('input')) as HTMLInputElement | null)?.click(); } }}>
      <Icon name={icon} size={22} w={1.35} /><span>{label}</span>{why && <span class="small tools-why">{why}</span>}
      {children}
    </label>
  );
}

function SwitchRow({ icon, label, s, disabled }: { icon: IconName; label: string; s: Switch; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={s.on} class={`tools-row ${s.why ? 'off' : ''}`} disabled={disabled || (!!s.why && !s.on)} onClick={s.toggle}>
      <Icon name={icon} size={22} w={1.35} />
      <span class="tools-label">{label}{s.why && <span class="small tools-why">{s.why}</span>}</span>
      {s.value && <span class="tools-value">{s.value}</span>}
      <span class={`toggle ${s.on ? 'on' : ''}`} aria-hidden="true"><span /></span>
    </button>
  );
}

function NextRow({ icon, label, value, why, disabled, onClick }: { icon: IconName; label: string; value?: string; why?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button class={`tools-row ${why ? 'off' : ''}`} disabled={disabled || !!why} onClick={onClick} aria-haspopup="true">
      <Icon name={icon} size={22} w={1.35} />
      <span class="tools-label">{label}{why && <span class="small tools-why">{why}</span>}</span>
      {value && <span class="tools-value">{value}</span>}
      <Icon name="next" size={18} w={1.35} />
    </button>
  );
}
