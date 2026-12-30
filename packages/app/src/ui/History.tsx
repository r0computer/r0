// Drawer history: local search, pinned chats, folders, and a per-chat menu. Everything here reads and writes the
// encrypted vault on this device only.
import { plainEnter } from '../lib/shortcuts.ts';
import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useTextField } from './useTyping.ts';
import * as chats from '../lib/chats.ts';
import { info as syncInfo } from '../lib/sync.ts';
import { search, type Hit } from '../lib/search.ts';
import { dateHeads, sections, type Folder } from '../lib/organize.ts';
import { Icon } from './icons.tsx';
import { chatText, chatFileName } from '../lib/chatText.ts';
import { chatAudit } from '../lib/chatAudit.ts';
import { RowMenu } from './RowMenu.tsx';
import { saveFile } from '../lib/download.ts';

/** Saves the chat's audit file: every answer's receipt (hashes only) and the kept attestation evidence. No chat text. */
async function downloadAudit(id: string, title: string) {
  const a = await chatAudit(id);
  if (!a || !a.answers) { alert('This chat has no answer receipts yet.'); return; }
  saveFile(`r0-audit-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'chat'}.json`, new Blob([JSON.stringify(a.proof)], { type: 'application/json' }));
}

async function saveText(id: string, modelName: (id?: string) => string) {
  const c = await chats.load(id);
  if (!c?.messages.length) return;
  saveFile(chatFileName(c.title), new Blob([chatText(c, modelName)], { type: 'text/markdown;charset=utf-8' }));
}

export function History({ modelName, list, current, onOpen, onHit, onChanged, onDeleted, onRenamed, onNewIn, onInstructions, onPrint, timeLeft, searchRef }: {
  modelName: (id?: string) => string; list: chats.ChatIndexItem[]; current: string; onOpen: (id: string) => void; onHit: (h: Hit, q: string) => void; onChanged: () => Promise<void> | void;
  onNewIn: (f: Folder) => void; onInstructions: (f: Folder) => void; onPrint: (id: string) => void; onDeleted: (id: string) => void; onRenamed: (id: string, title: string) => void; timeLeft: (iso: string) => string; searchRef: { current: HTMLInputElement | null };
}) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | undefined>();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string>();           // chat id or 'f:<folder id>' whose menu is open
  const [renaming, setRenaming] = useState<string>();   // chat id or 'f:<folder id>' or 'new-folder'
  const [moveFor, setMoveFor] = useState<string>();     // chat id: menu shows the folder list
  const anchor = useRef<HTMLElement | null>(null);       // the "..." button of the open menu

  const reloadFolders = async () => setFolders(await chats.folders());
  useEffect(() => { reloadFolders(); }, [list]);
  useEffect(() => {
    if (!q.trim()) { setHits(undefined); return; }
    let on = true; // U-searchstale: a slow read must not answer after the box was changed or cleared
    const t = setTimeout(async () => { const all = await chats.loadAll().catch(() => []); if (on) setHits(search(q, all)); }, 120);
    return () => { on = false; clearTimeout(t); };
  }, [q, list]);
  // U-dismiss: a layout effect, so the listeners exist before the next key press (a deferred effect missed an Escape
  // pressed right after opening, and the side menu's own Escape closed the drawer under the open menu instead).
  useLayoutEffect(() => {
    if (!menu) return;
    // U-dismiss: pointerdown (iOS sends no mousedown for a tap on plain page areas); the phone sheet's backdrop closes on
    // its own click instead, so that tap cannot fall through to the chat row under it.
    const close = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.row-menu, .more, .menu-backdrop')) { setMenu(undefined); setMoveFor(undefined); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(undefined); setMoveFor(undefined); anchor.current?.focus(); } };
    addEventListener('pointerdown', close, true); addEventListener('keydown', esc, true);
    return () => { removeEventListener('pointerdown', close, true); removeEventListener('keydown', esc, true); };
  }, [menu]);

  // APP-look: on a touch screen a row's "more" button shows after a long press on the row (hover and focus elsewhere)
  const [pressed, setPressed] = useState<string>();
  const holdT = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!pressed) return;
    const f = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.hrow.pressed, .row-menu, .menu-backdrop')) setPressed(undefined); };
    addEventListener('pointerdown', f, true); return () => removeEventListener('pointerdown', f, true);
  }, [pressed]);
  const hold = (id: string) => ({
    onPointerDown: (e: PointerEvent) => { if (e.pointerType === 'mouse') return; clearTimeout(holdT.current); holdT.current = window.setTimeout(() => setPressed(id), 450); },
    onPointerUp: () => clearTimeout(holdT.current), onPointerLeave: () => clearTimeout(holdT.current), onPointerCancel: () => clearTimeout(holdT.current),
    onContextMenu: (e: Event) => { if (matchMedia('(hover: none)').matches) { e.preventDefault(); setPressed(id); } },
  });
  const closeMenu = () => { setMenu(undefined); setMoveFor(undefined); };
  const done = async () => { setMenu(undefined); setMoveFor(undefined); setRenaming(undefined); await reloadFolders(); await onChanged(); };
  const toggle = (k: string) => setCollapsed((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  // Drawn again on every key press in the message box, so worked out only when the list or the day changes.
  const today = new Date().toDateString();
  const secs = useMemo(() => sections(list, folders, collapsed).map((s) => ({ ...s, heads: s.key === 'chats' ? dateHeads(s.items) : [] })), [list, folders, collapsed, today]);
  if (hits) {
    return (
      <div class="history-wrap">
        <SearchBox q={q} setQ={setQ} searchRef={searchRef} onEnter={() => hits[0] && onHit(hits[0], q)} />
        <div class="history" role="region" aria-label="Search results" aria-live="polite">
          {hits.length === 0 ? <p class="small muted pad">No chats on this device match.</p> : <p class="small muted pad">{hits.length} chat{hits.length > 1 ? 's' : ''} found</p>}
          {hits.map((h) => (
            <button key={h.id} class={`hist hit ${h.id === current ? 'cur' : ''}`} onClick={() => onHit(h, q)}>
              <span class="hit-title" dir="auto">{h.title}</span>
              {h.snippet && <span class="hit-snip small muted">{h.inDoc && <b>In {h.inDoc}: </b>}{h.snippet.before}<mark>{h.snippet.match}</mark>{h.snippet.after}</span>}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div class="history-wrap">
      <SearchBox q={q} setQ={setQ} searchRef={searchRef} />
      <nav class="history" aria-label="Chat history">
        {list.length === 0 && <p class="small muted pad">No chats yet. History stays encrypted on this device.</p>}
        {secs.map((s) => (
          <section key={s.key} class="hsec">
            {s.title && (
              <div class="hsec-head">
                <button class="hsec-toggle" aria-expanded={!s.collapsed} onClick={() => toggle(s.key)}>
                  <span class={`chev ${s.collapsed ? '' : 'open'}`}><Icon name="next" size={12} /></span>
                  {renaming === s.key && s.folder
                    ? null
                    : <><span class="hsec-name" dir="auto">{s.title}</span><span class="muted small">{s.items.length}</span></>}
                </button>
                {renaming === s.key && s.folder && <NameInput initial={s.folder.name} label="Folder name" onDone={async (v) => { if (v) await chats.renameFolder(s.folder!.id, v); await done(); }} />}
                {s.folder && renaming !== s.key && (
                  <span class="more-wrap">
                    <button class="more" aria-label={`Options for folder ${s.title}`} aria-expanded={menu === s.key} onClick={(e) => { anchor.current = e.currentTarget; setMenu(menu === s.key ? undefined : s.key); }}><Icon name="dots" size={14} /></button>
                    {menu === s.key && (
                      <RowMenu anchor={anchor.current} title={`Folder ${s.title}`} onClose={closeMenu}>
                        <button role="menuitem" onClick={() => { setMenu(undefined); onNewIn(s.folder!); }}><Icon name="plus" size={13} />New chat in this folder</button>
                        <button role="menuitem" onClick={() => { setMenu(undefined); onInstructions(s.folder!); }}><Icon name="doc" size={13} />Instructions{s.folder.prompt ? '' : ' (none)'}</button>
                        <button role="menuitem" onClick={() => { setMenu(undefined); setRenaming(s.key); }}><Icon name="edit" size={13} />Rename folder</button>
                        <button role="menuitem" class="danger" onClick={async () => { if (confirm(`Delete the folder "${s.title}"? Its chats stay, in the main list.`)) { await chats.removeFolder(s.folder!.id); await done(); } }}><Icon name="cross" size={13} />Delete folder</button>
                      </RowMenu>
                    )}
                  </span>
                )}
              </div>
            )}
            {!s.collapsed && s.items.map((i, n) => (
              <Fragment key={i.id}>
              {s.heads[n] && <p class="hdate small muted">{s.heads[n]}</p>}
              <div class={`hrow ${i.id === current ? 'cur' : ''} ${pressed === i.id ? 'pressed' : ''}`} {...hold(i.id)}>
                {renaming === i.id
                  ? <NameInput initial={i.title} label="Chat title" onDone={async (v) => { if (v) { await chats.rename(i.id, v); onRenamed(i.id, v); } await done(); }} />
                  : (
                    <button class="hist" onClick={() => onOpen(i.id)} aria-current={i.id === current ? 'page' : undefined}>
                      <span dir="auto">{i.title}</span>
                      {i.expiresAt && <span class="small muted" title="Disappearing chat"><Icon name="clock" size={13} /> {timeLeft(i.expiresAt)}</span>}
                    </button>
                  )}
                {renaming !== i.id && (
                  <span class="more-wrap">
                    <button class="more" aria-label={`Options for ${i.title}`} aria-expanded={menu === i.id} onClick={(e) => { anchor.current = e.currentTarget; setMoveFor(undefined); setMenu(menu === i.id ? undefined : i.id); }}><Icon name="dots" size={14} /></button>
                    {menu === i.id && (
                      <RowMenu anchor={anchor.current} title={i.title} onClose={closeMenu}>
                        {moveFor === i.id ? (
                          <>
                            <p class="menu-label small muted">Move to</p>
                            {folders.map((f) => <button key={f.id} role="menuitemradio" aria-checked={i.folder === f.id} onClick={async () => { await chats.setFolder(i.id, f.id); await done(); }}>{i.folder === f.id ? <Icon name="check" size={13} /> : <span class="ico-sp" />}{f.name}</button>)}
                            <button role="menuitemradio" aria-checked={!i.folder} onClick={async () => { await chats.setFolder(i.id, undefined); await done(); }}>{!i.folder ? <Icon name="check" size={13} /> : <span class="ico-sp" />}No folder</button>
                            <button role="menuitem" onClick={async () => { const f = await chats.addFolder(prompt('New folder name') ?? ''); if (f) { await chats.setFolder(i.id, f.id); } await done(); }}><Icon name="plus" size={13} />New folder</button>
                          </>
                        ) : (
                          <>
                            <button role="menuitem" onClick={async () => { await chats.setPinned(i.id, !i.pinned); await done(); }}><Icon name="pin" size={13} />{i.pinned ? 'Unpin' : 'Pin'}</button>
                            <button role="menuitem" onClick={() => setMoveFor(i.id)}><Icon name="folder" size={13} />Move to folder</button>
                            <button role="menuitem" onClick={() => { setMenu(undefined); setRenaming(i.id); }}><Icon name="edit" size={13} />Rename</button>
                            <button role="menuitem" title="A Markdown file made on this device. It is not encrypted." onClick={async () => { setMenu(undefined); await saveText(i.id, modelName); }}><Icon name="doc" size={13} />Save as text (not encrypted)</button>
                            <button role="menuitem" title="Opens the browser's print window, where you can also save a PDF. The printed or saved copy is not encrypted." onClick={() => { setMenu(undefined); onPrint(i.id); }}><Icon name="doc" size={13} />Print or save as PDF (not encrypted)</button>
                            <button role="menuitem" onClick={async () => { setMenu(undefined); await downloadAudit(i.id, i.title); }}><Icon name="check" size={13} />Download audit file</button>
                            <button role="menuitem" class="danger" onClick={async () => { if (confirm(`Delete "${i.title}" from this device? This cannot be undone.${!i.ttl && (await syncInfo()) ? ' Sync is on, so it is deleted on your other devices too.' : ''}`)) { await chats.remove(i.id); onDeleted(i.id); await done(); } }}><Icon name="cross" size={13} />Delete</button>
                          </>
                        )}
                      </RowMenu>
                    )}
                  </span>
                )}
              </div>
              </Fragment>
            ))}
          </section>
        ))}
        {renaming === 'new-folder'
          ? <div class="hrow"><NameInput initial="" label="New folder name" onDone={async (v) => { if (v) await chats.addFolder(v); await done(); }} /></div>
          : list.length > 0 && <button class="link small newfolder" onClick={() => setRenaming('new-folder')}><Icon name="plus" size={12} /> New folder</button>}
      </nav>
    </div>
  );
}

function SearchBox({ q, setQ, searchRef, onEnter }: { q: string; setQ: (s: string) => void; searchRef: { current: HTMLInputElement | null }; onEnter?: () => void }) {
  const tf = useTextField();
  return (
    <div class="search">
      <Icon name="search" size={14} />
      <input ref={searchRef} type="search" dir="auto" {...tf} value={q} placeholder="Search" aria-label="Search chats on this device" aria-keyshortcuts="Control+K Meta+K"
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } else if (e.key === 'Enter') onEnter?.(); }} />
    </div>
  );
}

function NameInput({ initial, label, onDone }: { initial: string; label: string; onDone: (v: string | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [v, setV] = useState(initial);
  const fired = useRef(false);
  const tf = useTextField();
  const finish = (val: string | undefined) => { if (!fired.current) { fired.current = true; onDone(val); } };
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <input ref={ref} class="name-input" {...tf} value={v} aria-label={label} maxLength={80}
      onInput={(e) => setV((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => { if (plainEnter(e)) finish(v.trim() || undefined); else if (e.key === 'Escape') { e.stopPropagation(); finish(undefined); } }}
      onBlur={() => finish(v.trim() && v.trim() !== initial ? v.trim() : undefined)} />
  );
}
