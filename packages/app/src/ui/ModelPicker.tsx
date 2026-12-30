// Model picker: lists only open models whose enclave attestation verified in this browser, each with a hardware badge.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { onlyNotes } from '../lib/plainChecks.ts';
import { WITH_NOTES } from '../../../attest/src/oneWord.ts';
import type { Model } from '../lib/api.ts';
import { bestOf, oneRowPerModel, sameModelKey } from '../lib/sameModel.ts';
import { pickable, pickerModels, groupByFamily, contextLabel, notCheckedWhy, type Verified } from '../lib/verify.ts';
import { FILTERS, SEARCH_FROM, narrow, postQuantum, releaseTag, type FilterId, HW_ONLY } from '../lib/modelFilter.ts';
import { Icon } from './icons.tsx';
import { SHIELDED_LINE, SHIELDED_TEXT } from '../lib/shieldTurn.ts';
import { policyFor } from '../lib/shieldPolicy.ts';
import { useTextField } from './useTyping.ts';
import { isPhone, useOutsidePress, useSwipeClose } from './dismiss.ts';
import type { LastCheck } from '../lib/lastChecks.ts';
import { summary, speedLabel, type SpeedLog } from '../lib/speed.ts';
import { shortName } from '../lib/shortName.ts';

const agoShort = (at: string, now = Date.now()) => {
  const m = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  return m < 60 ? `${m || 1} min ago` : m < 48 * 60 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
};

/** U-picker: one short status chip. While this browser is still checking, the chip says "Checking…"; what is already
 *  known (this device's last passing check, or r0's server check: the gateway lists only models that pass its full
 *  check) goes in `why`, shown as the chip's tooltip and spoken by screen readers. The sheet explains each state. */
export function hwBadge(v?: Verified, last?: LastCheck, serverAt?: string, partly?: boolean): { cls: string; text: string; why?: string } {
  if (!v && last) return { cls: 'prev', text: 'Checking…', why: `${last.state === 'verified' ? 'Verified' : 'Partly verified'} on this device ${agoShort(last.at)}, checking again` };
  if (!v && serverAt) return { cls: 'idle', text: 'Checking…', why: partly ? "Partly passed r0's server check, now checking on your device" : "Passed r0's server check, now checking on your device" };
  if (!v) return { cls: 'idle', text: 'Checking…', why: 'Your device is checking the hardware' };
  // U-notecount: the count is the one the sheet gives, on every verified row, so rows can be compared.
  if (v.state === 'verified') return { cls: 'ok', text: 'Verified' };
  if (v.state === 'degraded' && onlyNotes(v)) return { cls: 'ok', text: WITH_NOTES }; // APP-rest point 5: the status page's words
  if (v.state === 'degraded') return { cls: 'warn', text: 'Partly verified' };
  if (v.unreached) return { cls: 'idle', text: 'Not checked yet', why: notCheckedWhy(v) ? `${notCheckedWhy(v)}. It is tried again before anything is sent` : 'The check could not run just now (busy or offline). It is tried again before anything is sent' };
  if (v.state === 'demo') return { cls: 'demo', text: 'Demo: not in hardware' };
  return { cls: 'bad', text: 'Not verified' };
}
/** S1c: the one label a Shielded model gets. Grey, never green, never "verified" or "private". */
export const SH_BADGE = { cls: 'shielded', text: 'Shielded', why: `${SHIELDED_LINE} Not in verified hardware. The provider states it keeps nothing: a promise r0 cannot check` };
/** S1-look: solid calm-blue outline with a shield, never green (green is for checked hardware only). */
export const ShBadge = () => <span class="hw shielded"><Icon name="shield" size={11} />Shielded</span>;
/** The chip text with what is known while checking, for screen readers and tooltips. */
export const badgeSpoken = (b: { text: string; why?: string }) => b.why ? `${b.text.replace('…', '')}: ${b.why}` : b.text;

/** A model can be picked once it passed this device's check, or while that check is still running if it passed before
 *  on this device or on r0's server. Picking never sends anything: a message waits for this browser's own check and is
 *  blocked if it fails. A model that failed here cannot be picked. */
export function canPick(v: Verified | undefined, last?: LastCheck, serverAt?: string): boolean {
  return pickable(v) || ((!v || !!v.unreached) && (!!last || !!serverAt));
}

/** NIGHT-1j: why a model carries the busy tag (the gateway's mark; times rounded to the hour). */
export function busyWhy(m: Pick<Model, 'busy'>): string {
  const b = m.busy; if (!b) return '';
  return `The last ${b.fails} messages to this model failed at its provider (since ${b.since.slice(11, 16)} UTC on ${b.since.slice(0, 10)}). Credits came back each time. Its hardware check is not affected; try again later or pick another model.`;
}

export function ModelPicker({ models, shielded = [], trial = [], invited = true, vmap, last = {}, speeds = {}, current, disabled, onPick, onOpen, details }: { models: Model[]; /** S1c: models at providers that read the text; listed in their own section, never as verified */ shielded?: Model[]; /** S1-trial: Shielded model ids in the free trial (only when it is open) */ trial?: string[]; /** S1-ux: this device holds an invite; without one only free-trial models can be picked */ invited?: boolean; vmap: Record<string, Verified | undefined>; last?: Record<string, LastCheck>; speeds?: SpeedLog; current: string; disabled?: boolean; onPick: (id: string) => void; /** P3e: start checking the other models */ onOpen?: () => void; /** U-badge: the verification sheet of one listed model, opened from its status chip */ details: (d: { m: Model; close: () => void; use?: () => void; /** APP-look: what the row's second line leaves out (release, speed, post-quantum, usage rules) */ extra?: ComponentChildren; shielded?: boolean }) => ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [phone, setPhone] = useState(false);
  // U-badge: the model whose verification sheet is open over the list. The sheet is rendered inside the picker, so
  // the list stays as it was (search, position) and is there again when the sheet is closed without choosing.
  const [info, setInfo] = useState<string>();
  // APP-look (app-look/screens2, Models.html): two halves, Verified and Shielded, opened on the one in use; the model in
  // use first, then the ones already checked when the list opened, then the rest in today's order; short names; search
  // behind the icon in the header.
  const [half, setHalf] = useState<'v' | 's'>('v');
  const [findOpen, setFindOpen] = useState(false);
  const [snap, setSnap] = useState<Set<string>>(new Set());
  const names = [...models, ...shielded].map((m) => m.name);
  const short = (m: Model) => shortName(m.name, names);
  // Shown: verified (or demo) models, models still being checked, and the current one whatever its state.
  const picked = pickerModels(models, vmap, current);
  // U-picker: one row per model (same open weights at several providers count once; the row is the provider r0
  // would use). P2: grouped by family; the keyboard walks the same order the list shows.
  const rows = oneRowPerModel(picked.shown, vmap, last, speeds, current);
  const curKey = sameModelKey(models.find((m) => m.id === current) ?? { id: current });
  // U-find: a search field and filter chips once the list is long; they only narrow what is shown.
  const [q, setQ] = useState('');
  const [on, setOn] = useState<FilterId[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const tf = useTextField();
  const all = rows.map((r) => r.row);
  // NIGHT-1j: "busy" only when no other provider of the same model answers (a message fails over to it on its own)
  const allBusy = new Set(rows.filter((r) => r.members.every((x) => x.busy)).map((r) => sameModelKey(r.row)));
  const long = all.length + shielded.length >= SEARCH_FROM; // S1-more: a long Shielded list alone also gets search and filters
  // S1-look: the Shielded chip shows only the Shielded section (with the other chips applied to it)
  const shOn = on.includes('shielded'), hwOn = on.filter((x) => x !== 'shielded');
  const vFlat = groupByFamily(long ? (shOn ? [] : narrow(all, q, hwOn, vmap)) : all).flatMap((g) => g.models);
  // S1c: Shielded models come last, in their own section, grouped by maker; filters about the hardware check hide them.
  // S1-more: with a long list, only the recommended ones (and the current one) until "Show all", a search or a filter.
  const [shAll, setShAll] = useState(false);
  // S1-ux: without an invite, free-trial models come first and the others say "Invite only"
  const locked = (m: Model) => !invited && !trial.includes(m.id);
  const shSorted = invited ? byMaker(shielded) : [...byMaker(shielded.filter((m) => !locked(m))), ...byMaker(shielded.filter(locked))];
  const [shNote, setShNote] = useState<string>();
  const shMatch = on.some((f) => HW_ONLY.includes(f)) && !shOn ? [] : narrow(shSorted, q, hwOn, {});
  const shFew = !shAll && !q && !hwOn.length && !shOn && shielded.some((m) => m.recommended) && shielded.length > SH_FIRST;
  // S1-all: older generations and dated versions sit under "Older models", closed until opened; a search or a filter
  // looks through them too, and the current model always shows.
  const [shOld, setShOld] = useState(false);
  const olderRow = (m: Model) => !!m.older && m.id !== current && !q && !hwOn.length;
  const shOlder = shFew ? [] : shMatch.filter(olderRow);
  const shMain = shFew ? shMatch.filter((m) => m.recommended || m.id === current) : shMatch.filter((m) => !olderRow(m));
  const shRows0 = shOld ? [...shMain, ...shOlder] : shMain;
  const shRows = [...shRows0.filter((m) => m.id === current), ...shRows0.filter((m) => m.id !== current)];
  const shMore = shFew ? shMatch.length - shRows.length : 0;
  const olderToggle = shOlder.length > 0 && <li key="sh-older" role="row" class="picker-group sh-older"><span role="gridcell"><button type="button" class="link" aria-expanded={shOld} onClick={() => { setShOld(!shOld); list.current?.focus(); }}>{shOld ? 'Hide older models' : `Older models (${shOlder.length})`}</button> <span class="muted">· earlier generations and dated versions</span></span></li>;
  const hidden = new Set(models.map(sameModelKey)).size - rows.length;
  const curSh = shielded.find((m) => m.id === current);
  const isCurV = (m: Model) => !curSh && sameModelKey(m) === curKey;
  const isSh = (m: Model) => shielded.includes(m);
  const isCur = (m: Model) => (isSh(m) || curSh ? m.id === current : sameModelKey(m) === curKey);
  const vList = [...vFlat.filter((m) => isCurV(m)), ...vFlat.filter((m) => !isCurV(m) && snap.has(sameModelKey(m))), ...vFlat.filter((m) => !isCurV(m) && !snap.has(sameModelKey(m)))];
  const halves = shielded.length > 0;
  const shown = !halves || half === 'v' ? vList : shRows;
  const cur = curSh ?? models.find((m) => m.id === current) ?? models[0];
  const cb = curSh ? SH_BADGE : hwBadge(vmap[cur?.id], cur && last[cur.id], cur?.checkedAt, cur?.checkedPartly);
  const checking = models.some((m) => !vmap[m.id]);

  // Layout effect, not effect + rAF: a deferred focus() could land after the user has already moved on
  // (pressed Escape, clicked the message box) and steal focus from them.
  useLayoutEffect(() => {
    if (!open) return;
    onOpen?.();
    setQ(''); setOn([]); setInfo(undefined); setWait(undefined); setShAll(false); setShOld(false); setShNote(undefined);
    setHalf(curSh ? 's' : 'v'); setFindOpen(false);
    setSnap(new Set(models.filter((m) => { const x = vmap[m.id]; return x?.state === 'verified' || x?.state === 'degraded'; }).map(sameModelKey)));
    setHi(0); // the model in use is the first row of its half
    setPhone(isPhone());
    list.current?.focus();
  }, [open]);
  // APP-look four fixes (1): on a computer the list hangs under the model name, fixed to the window. Inside the top bar
  // it was cut to the width of the name (.top-mid clips, so a long name ends in "…" on the name itself). Measured from
  // the button when it opens and again when the window changes; it never runs off the window and scrolls inside.
  const [place, setPlace] = useState<{ top: number; left: number; width: number; maxHeight: number }>();
  useLayoutEffect(() => {
    if (!open || phone) { setPlace(undefined); return; }
    const put = () => {
      const b = btn.current?.getBoundingClientRect(); if (!b) return;
      const vw = document.documentElement.clientWidth, vh = innerHeight;
      const width = Math.min(420, vw - 24);
      const left = Math.round(Math.max(12, Math.min(vw - 12 - width, b.left + b.width / 2 - width / 2)));
      const top = Math.round(b.bottom + 6);
      setPlace({ top, left, width, maxHeight: Math.max(160, Math.min(680, vh - top - 12)) });
    };
    put();
    addEventListener('resize', put); visualViewport?.addEventListener('resize', put);
    return () => { removeEventListener('resize', put); visualViewport?.removeEventListener('resize', put); };
  }, [open, phone]);
  // SA-keyboard: the highlighted row is aria-activedescendant, which browsers never scroll to; with the full catalog a
  // keyboard user's highlight left the visible part of the list. Scroll after key moves and on open, not on mouse moves
  // (a half-visible row under the pointer would scroll away from it).
  const keyMove = useRef(false);
  useEffect(() => { if (open) keyMove.current = true; }, [open]); // cleared by a mouse move over a row, a wheel or a swipe
  const keepInView = () => {
    const l = list.current, r = open && keyMove.current ? l?.querySelector(`#mp-${hi}`) : null;
    if (!l || !r) return;
    // by hand: WebKit's scrollIntoView({ block: 'nearest' }) stopped 24 px short of the last row
    const a = l.getBoundingClientRect(), b = r.getBoundingClientRect();
    if (b.top < a.top) l.scrollTop -= a.top - b.top + 4;
    else if (b.bottom > a.bottom) l.scrollTop += b.bottom - a.bottom + 4;
  };
  useLayoutEffect(keepInView, [hi, open]); // before paint: no frame with the highlight out of view
  // Rows grow while the list is open (each model's check adds its line when it finishes): keep the highlight in view.
  useEffect(() => {
    const l = list.current;
    if (!open || !l || typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(() => keepInView());
    for (const r of l.children) ro.observe(r);
    return () => ro.disconnect();
  });
  // U-dismiss: a press anywhere outside closes it without picking (pointerdown: iOS sends no mousedown for a tap on
  // the page background). On phones it is a bottom sheet over a scrim that closes on its own click, so the tap cannot
  // fall through to what lies under it, and on a swipe down.
  useOutsidePress(open, (t) => !!root.current?.contains(t), () => close()); // the scrim counts as inside: closing on its pointerdown would let the click reach the model button under it and reopen the list
  useSwipeClose(pop, open && phone, () => close());

  /** Close and give focus back to the button, unless the user already put it somewhere else. */
  const close = () => {
    setOpen(false); setInfo(undefined);
    const a = document.activeElement;
    if (!a || a === document.body || root.current?.contains(a)) btn.current?.focus();
  };
  const usable = (m: Model) => isSh(m) || canPick(vmap[m.id], last[m.id], m.checkedAt) || isCur(m);
  // U-pickwait: a tap on a model whose check still runs is kept, and the model is picked when the check passes; a tap on
  // one that failed shows why. Before, both did nothing.
  const [wait, setWait] = useState<string>();
  const choose = (m: Model) => {
    if (isSh(m) && locked(m)) { setShNote(`${m.name} is invite only. Models marked "Free trial" work without an invite; add an invite code in Settings, under Shielded.`); return; }
    if (usable(m)) { onPick(m.id); close(); return; }
    if (vmap[m.id]) { setWait(undefined); setInfo(sameModelKey(m)); } else setWait(sameModelKey(m));
  };
  useEffect(() => {
    if (!open || !wait || info !== undefined) return;
    const m = shown.find((x) => sameModelKey(x) === wait);
    if (m && usable(m)) choose(m); else if (!m || vmap[m.id]) setWait(undefined); // failed: its row says so
  }, [vmap, open, wait, info]);
  const find = (text: string) => { setQ(text); setHi(0); };
  const toggle = (id: FilterId) => { setOn(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]); setHi(0); };
  const onKey = (e: KeyboardEvent) => {
    const typing = e.currentTarget === search.current;
    // U-badge: on a status chip, Enter and Space are the chip's own; the arrows go back to the list.
    const onChip = !typing && !!(e.target as Element).closest?.('.hw-btn');
    if (onChip && (e.key === 'Enter' || e.key === ' ')) return;
    if (onChip && /^Arrow(Up|Down|Left)$/.test(e.key)) list.current?.focus();
    if (!typing && !onChip && e.key === 'ArrowRight') { e.preventDefault(); list.current?.querySelector<HTMLElement>(`#mp-${hi} .hw-btn`)?.focus(); return; }
    if (typing && e.key === ' ') return;
    // Typing while the list has focus starts a search with that letter.
    if (!typing && long && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); find(q + e.key); search.current?.focus(); return; }
    if (/^(Arrow(Up|Down)|Home|End|Page(Up|Down))$/.test(e.key)) keyMove.current = true;
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(shown.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    // SA-keyboard: first/last and a page of rows, as the other lists have (Home/End in the search box move the caret)
    else if (!typing && (e.key === 'Home' || e.key === 'End')) { e.preventDefault(); setHi(e.key === 'Home' ? 0 : Math.max(0, shown.length - 1)); }
    else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); setHi((h) => Math.max(0, Math.min(shown.length - 1, h + (e.key === 'PageDown' ? 8 : -8)))); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (shown[hi]) choose(shown[hi]); }
  };

  // The same row the list shows: with several providers it follows the best check result, also while the sheet is open.
  const infoSh = info?.startsWith('sh:') ? shielded.find((m) => 'sh:' + m.id === info) : undefined;
  const infoRow = info === undefined || infoSh ? [] : models.filter((m) => sameModelKey(m) === info);
  const infoM = infoRow.length ? bestOf(infoRow, vmap, last, speeds, current) : undefined;

  return (
    <div class="picker" ref={root} onKeyDown={(e) => { if (open && e.key === 'Escape' && e.target === btn.current) { e.stopPropagation(); close(); } }}
      onFocusOut={(e) => { /* Safari gives a tapped button no focus: no related target means focus went nowhere, not away */ if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) { setOpen(false); setInfo(undefined); } }}>
      <button ref={btn} class="model-btn" disabled={disabled} aria-haspopup="grid" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`Model: ${cur?.name}, ${badgeSpoken(cb)}`}>
        {/* APP-look: only the name; the state is the line next to it, price and tags are in the list (rule 6) */}
        <span class="model-name">{cur ? short(cur) : ''}</span>
        <Icon name="chev" size={18} w={1.35} />
      </button>
      {open && phone && <div class="picker-scrim" aria-hidden="true" onClick={close} />}
      {open && (
        <div class={`picker-pop ${phone ? 'as-sheet' : 'at-name'}`} ref={pop} style={place && { top: place.top + 'px', left: place.left + 'px', width: place.width + 'px', maxHeight: place.maxHeight + 'px' }} onKeyDown={(e) => { /* Escape on a filter chip or the close button closes too (the list and search handle their own) */ if (e.key === 'Escape' && e.target !== list.current && e.target !== search.current) { e.preventDefault(); close(); } }}>
          <div class="picker-head">
            {phone && <span class="grab" aria-hidden="true" />}
            <span class="picker-title" id="mp-title">Models</span>
            {long && <button type="button" class="x" aria-label="Search" aria-expanded={findOpen || !!q} onClick={() => { setFindOpen(!(findOpen || !!q)); if (!(findOpen || q)) setTimeout(() => search.current?.focus()); else { find(''); list.current?.focus(); } }}><Icon name="search" size={18} /></button>}
            <button type="button" class="x" onClick={close} aria-label="Close model list"><Icon name="close" size={16} /></button>
          </div>
          {long && (findOpen || !!q) && <div class="picker-find">
            <div class="search">
              <Icon name="search" size={14} />
              <input ref={search} type="search" {...tf} value={q} placeholder="Find a model" aria-label="Find a model" aria-controls="mp-list" maxLength={60}
                onInput={(e) => find((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); find(''); } else onKey(e); }} />
            </div>
          </div>}
          {halves && <div class="mp-halves" role="tablist" aria-label="Kind of model">
            {([['v', 'Verified'], ['s', 'Shielded']] as const).map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={half === k} class={`mp-half${half === k ? ' on' : ''}`} onClick={() => { setHalf(k); setHi(0); list.current?.focus(); }}><span class={`mdot ${k === 'v' ? 'ok' : 'shielded'}`} aria-hidden="true" />{label}</button>)}
          </div>}
          <p class="mp-says">{!halves || half === 'v' ? 'r0 can\u2019t read these chats. Green means your device has checked the machine.' : 'The provider reads these chats. Names and other details your device finds are swapped first.'}</p>
          {long && <div class="picker-filters" role="group" aria-label="Show only">
            {FILTERS.filter((f) => f.id !== 'shielded' && (!(halves && half === 's') || !HW_ONLY.includes(f.id))).map((f) => <button type="button" key={f.id} class={`seg ${on.includes(f.id) ? 'on' : ''}`} aria-pressed={on.includes(f.id)} onClick={() => toggle(f.id)}>{f.label}</button>)}
          </div>}
          {long && <span class="sr-only" role="status">{q || on.length ? `${shown.length} of ${all.length} models` : ''}</span>}
          <ul id="mp-list" class="picker-list" role="grid" tabIndex={-1} ref={list} aria-label="Models" aria-activedescendant={shown[hi] ? `mp-${hi}` : undefined} onKeyDown={onKey}
            onWheel={() => { keyMove.current = false; }} onTouchMove={() => { keyMove.current = false; }}>
            {(!halves || half === 'v') && vList.map((m) => {
              const i = shown.indexOf(m);
              const b = hwBadge(vmap[m.id], last[m.id], m.checkedAt, m.checkedPartly);
              const can = usable(m);
              const sp = summary(speeds[m.id]);
              const rel = releaseTag(m, all);
              const busy = !!m.busy && allBusy.has(sameModelKey(m));
              return (
                <li key={sameModelKey(m)} id={`mp-${i}`} role="row" aria-selected={isCur(m)} class={`picker-opt mrow ${i === hi ? 'hi' : ''} ${isCur(m) ? 'sel' : ''} ${can ? '' : 'off'}`}
                  aria-label={`${m.name}, ${badgeSpoken(b)}${busy ? ', busy at its provider: ' + busyWhy(m) : ''}${rel ? ', ' + rel.text.toLowerCase() : ''}${m.experimental ? ', experimental' : ''}${m.images ? ', reads images' : ''}, ${contextLabel(m.context)} context, ${m.credits} credit${m.credits === 1 ? '' : 's'} per message${sp ? ', ' + speedLabel(sp) + ' on this device' : ''}${can ? '' : ', cannot be used yet'}`}
                  onMouseMove={() => { /* not on enter: a list opening under a resting pointer must keep the current model highlighted */ keyMove.current = false; if (hi !== i) setHi(i); }} onClick={() => choose(m)}>
                  <div class="opt-main" role="presentation">
                    <span class="opt-name" role="gridcell" aria-disabled={!can /* not on the row: that would mark the status chip as disabled too */}>
                      <b>{short(m)}</b>
                      <small class="opt-tags">
                        {wait === sameModelKey(m) && <span class="tag waiting" role="status">Picked when its check passes</span>}
                        {busy && <span class="tag busy" title={busyWhy(m)}>Busy at provider</span>}
                        {m.images && <span class="tag img">Reads images</span>}
                        <span class="tag">{contextLabel(m.context)} context</span>
                        <span class="tag">{m.credits} credit{m.credits === 1 ? '' : 's'}</span>
                        {m.experimental && <span class="tag" title="The provider marks this model experimental: it may change, and its answers may be less reliable.">Experimental</span>}
                      </small>
                    </span>
                    {isCur(m) && <Icon name="check" size={20} />}
                    <span role="gridcell">
                      <button type="button" class="hw-btn" tabIndex={i === hi ? 0 : -1} aria-haspopup="dialog" aria-label={`Verification details for ${m.name}: ${badgeSpoken(b)}`} title={b.why ? badgeSpoken(b) : b.text}
                        onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setHi(i); setInfo(sameModelKey(m)); }}>
                        <span class={`mdot ${b.cls}`} aria-hidden="true" /><span class="sr-only">{b.text}</span>
                      </button>
                    </span>
                  </div>
                </li>
              );
            })}
            {halves && half === 's' && shRows.map((m, k) => {
              const i = shown.indexOf(m);
              const oldStart = shOld && k === shMain.length; // the first older row: its section starts here
              const firstLocked = locked(m) && !(k > 0 && !oldStart && locked(shRows[k - 1]));
              const inv = firstLocked ? <li key="sh-inv" role="row" class="picker-group sh-group sh-inv"><span role="gridcell">Invite only <span class="muted">· add an invite code in Settings to use these</span></span></li> : null;
              const maker = m.family && (m.family !== shRows[k - 1]?.family || firstLocked || oldStart) ? <li key={'shm-' + m.family + (locked(m) ? '-inv' : '') + (k === 0 ? '-cur' : '')} role="row" class="picker-group sh-maker"><span role="gridcell">{m.family}</span></li> : null;
              return [oldStart ? olderToggle : null, inv, maker, (
                <li key={'sh-' + m.id} id={`mp-${i}`} role="row" aria-selected={isCur(m)} class={`picker-opt mrow sh-opt ${i === hi ? 'hi' : ''} ${isCur(m) ? 'sel' : ''} ${locked(m) ? 'off' : ''}`}
                  aria-label={`${m.name}, ${SHIELDED_LINE} Not in verified hardware; the provider states it keeps nothing. ${contextLabel(m.context)} context, ${m.credits} credit${m.credits === 1 ? '' : 's'} per message${locked(m) ? ', invite only' : trial.includes(m.id) && !invited ? ', free trial' : ''}`}
                  onMouseMove={() => { if (hi !== i) setHi(i); }} onClick={() => choose(m)}>
                  <div class="opt-main" role="presentation">
                    <span class="opt-name" role="gridcell">
                      <b>{short(m)}</b>
                      <small class="opt-tags">
                        {m.images && <span class="tag img">Reads images</span>}
                        <span class="tag">{contextLabel(m.context)} context</span>
                        <span class="tag">{m.credits} credit{m.credits === 1 ? '' : 's'}</span>
                        {trial.includes(m.id) && <span class="tag sh-trial">Free trial</span>}
                        {locked(m) && <span class="tag sh-invonly">Invite only</span>}
                      </small>
                    </span>
                    {isCur(m) && <Icon name="check" size={20} />}
                    <span role="gridcell">
                      <button type="button" class="hw-btn" tabIndex={i === hi ? 0 : -1} aria-haspopup="dialog" aria-label={`Details for ${m.name}: ${SH_BADGE.text}: ${SH_BADGE.why}`} title={SH_BADGE.why}
                        onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setHi(i); setInfo('sh:' + m.id); }}>
                        <span class="mdot shielded" aria-hidden="true" /><span class="sr-only">Shielded</span>
                      </button>
                    </span>
                  </div>
                </li>
              )];
            })}
            {halves && half === 's' && !shOld && olderToggle}
            {halves && half === 's' && shNote && <li key="sh-note" role="row" class="picker-none small"><span role="gridcell" aria-live="polite">{shNote}</span></li>}
            {halves && half === 's' && shMore > 0 && <li key="sh-more" role="row" class="picker-group sh-more"><span role="gridcell"><button type="button" class="link" onClick={() => { setShAll(true); list.current?.focus(); }}>Show all {shielded.length} Shielded models</button> <span class="muted">({shMore} more, by maker; search and filters work on all)</span></span></li>}
            {!shown.length && <li role="row" class="picker-none small muted"><span role="gridcell">No listed model matches. <button type="button" class="link" onClick={() => { find(''); setOn([]); list.current?.focus(); }}>Show all</button></span></li>}
            {(!halves || half === 'v') && !shown.some((m) => vmap[m.id]?.state === 'demo') && rows.length > 0 && <li key="live" role="row" class="picker-none small muted mp-live"><span role="gridcell"><span class="hwdot ok" aria-hidden="true" />{rows.length} open model{rows.length === 1 ? '' : 's'} in verified hardware right now. Your device checks each one again before it sends anything.</span></li>}
            <li key="foot" role="row" class="picker-foot-row"><span role="gridcell">
            <details class="picker-foot small muted">
              <summary>{shown.some((m) => vmap[m.id]?.state === 'demo') ? 'Demo mode: simulated, not in verified hardware' : shielded.length ? `${rows.length} open model${rows.length === 1 ? '' : 's'} in hardware enclaves · ${shielded.length} closed and other models, Shielded` : 'Only open models in verified hardware'}</summary>
              <p>
              {shown.some((m) => vmap[m.id]?.state === 'demo')
                ? "Demo mode: these models are simulated on r0's server, not in verified hardware."
                : shielded.length
                  ? `${rows.length} open models run in verified hardware, and your device checks each one before it sends. The ${shielded.length} Shielded models below them do not: closed and other models whose provider reads the text, after your device swaps the personal details it finds. They are never counted as checked.${checking ? ' Your device is still checking some of the open models.' : ''}`
                : checking
                  ? "Only open models in verified hardware are listed. Your device is still checking some of them. A message is sent only after its model passes this device's check."
                  : "Only open models in verified hardware are listed. Your device checked each one's attestation."}
              {shown.some((m) => vmap[m.id]?.unreached && !notCheckedWhy(vmap[m.id])) && ' Some checks could not run just now (busy or offline); they are tried again.'}
              {shown.some((m) => notCheckedWhy(vmap[m.id])) && " NVIDIA's check service refused r0, so models on NVIDIA GPUs are not checked yet and nothing is sent to them; they are tried again."}
              {hidden > 0 && ` ${hidden} model${hidden > 1 ? 's are' : ' is'} hidden because ${hidden > 1 ? 'their' : 'its'} attestation did not verify.`}
              {' '}When several providers run the same model, r0 uses the one with the best check result, then the fastest; the verification sheet names it.
              {shielded.length ? ' Shielded models are listed apart: they run at providers that read the text and keep none of it, not in verified hardware. Before each message your device swaps names, addresses and numbers for placeholders and shows you what the provider will see.' : ' Closed models served through proxies are never offered.'}
              </p>
            </details>
            </span></li>
          </ul>
        </div>
      )}
      {open && infoM && details({ m: infoM, close: () => setInfo(undefined), use: usable(infoM) ? () => choose(infoM) : undefined, extra: <ModelExtra m={infoM} all={all} speeds={speeds} busy={!!infoM.busy && allBusy.has(sameModelKey(infoM))} /> })}
      {open && infoSh && details({ m: infoSh, shielded: true, close: () => setInfo(undefined), use: locked(infoSh) ? undefined : () => choose(infoSh), extra: <ShieldExtra m={infoSh} trial={trial.includes(infoSh.id)} locked={locked(infoSh)} /> })}
    </div>
  );
}

/** S1-more: how many Shielded models the picker shows before "Show all" (the ones the gateway marks as recommended). */
export const SH_FIRST = 8;
/** Shielded models grouped by maker (makers in the order they first appear, models in list order within a maker). */
export function byMaker<T extends { family?: string }>(ms: T[]): T[] {
  const order: string[] = [];
  for (const m of ms) if (!order.includes(m.family ?? '')) order.push(m.family ?? '');
  return order.flatMap((f) => ms.filter((m) => (m.family ?? '') === f));
}

/** APP-look: what the row's second line leaves out, on the model's page: the full name, the release, the speed measured
 *  on this device, post-quantum encryption, busy and experimental notes. */
function ModelExtra({ m, all, speeds, busy }: { m: Model; all: Model[]; speeds: SpeedLog; busy: boolean }) {
  const sp = summary(speeds[m.id]);
  const rel = releaseTag(m, all);
  const notes = [
    rel && <li key="rel" title={rel.why}>{rel.text}: {rel.why}</li>,
    <li key="ctx">{contextLabel(m.context)} context · {m.credits} credit{m.credits === 1 ? '' : 's'} / message{m.images ? ' · Reads images' : ''}</li>,
    sp && <li key="sp">{speedLabel(sp)}: measured on this device over your last {sp.n} answer{sp.n === 1 ? '' : 's'} from this model. Not sent anywhere.</li>,
    postQuantum(m) && <li key="pq">Post-quantum encryption</li>,
    busy && <li key="busy">Busy at provider: {busyWhy(m)}</li>,
    m.experimental && <li key="exp">Experimental: the provider marks this model experimental: it may change, and its answers may be less reliable.</li>,
  ].filter(Boolean);
  return <ul class="mp-extra small muted" aria-label={`About ${m.name}`}>{notes}</ul>;
}

/** APP-look: a Shielded model's page (it has no hardware check): who reads it, what is swapped first, its usage rules. */
function ShieldExtra({ m, trial, locked }: { m: Model; trial: boolean; locked: boolean }) {
  const pol = policyFor(m);
  return <div class="mp-extra small">
    <p><span class="mdot shielded" aria-hidden="true" /> {SH_BADGE.why}.</p>
    <ul class="muted">
      <li>{contextLabel(m.context)} context · {m.credits} credit{m.credits === 1 ? '' : 's'} / message{m.images ? ' · Reads images' : ''}</li>
      <li>Personal data swapped on this device</li>
      {trial && <li>Free trial</li>}
      {locked && <li>Invite only: add an invite code in Settings, under Shielded.</li>}
    </ul>
    <p><a href={pol.url} target="_blank" rel="noopener noreferrer" aria-label={`Usage rules for ${m.name}: ${pol.label} (opens a new tab)`}>Usage policy</a> <span class="muted">· {pol.label}</span></p>
  </div>;
}
