// U-memory sheet: the user's notes (list, write, edit, delete, delete all, off). Everything stays in the encrypted vault.
import { useEffect, useState } from 'preact/hooks';
import { useTextField } from './useTyping.ts';
import * as memory from '../lib/memory.ts';
import type { Folder } from '../lib/organize.ts';
import { folders as folderList } from '../lib/chats.ts';
import { scan, describe as describeFindings } from '../lib/promptGuard.ts';
import { Icon } from './icons.tsx';
import { Select } from './Select.tsx';
import { cleanPaste, pasteNote } from '../lib/paste.ts';
import { keptFor, keep, drop } from '../lib/unfinished.ts';

export type Draft = { id?: string; text: string; folder?: string; fromMessage?: boolean };

export function MemorySheet({ seed, onChanged }: { seed?: Draft; onChanged?: () => void }) {
  const tf = useTextField();
  const [items, setItems] = useState<memory.Memory[]>();
  const [on, setOnState] = useState<boolean>(); // undefined until read: never show a state that is not stored
  const [folders, setFolders] = useState<Folder[]>([]);
  // U-unfinished: text not saved yet survives a stray tap that closes the sheet (dropped at lock and wipe)
  const [draft, setDraftState] = useState<Draft | undefined>(() => seed ?? keptFor<Draft>('memory'));
  const [again] = useState(() => !seed && !!keptFor<Draft>('memory'));
  const setDraft = (d?: Draft) => { setDraftState(d); if (d && d.text) keep('memory', d); else drop('memory'); };
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [pasted, setPasted] = useState('');
  const load = async () => { setItems(await memory.list()); setOnState(await memory.isOn()); setFolders(await folderList().catch(() => [])); };
  useEffect(() => { void load().catch((e) => setErr(e.message)); }, []);
  useEffect(() => { if (seed) keep('memory', seed); }, []);
  const folderName = (id?: string) => (id ? folders.find((f) => f.id === id)?.name ?? 'a deleted folder' : '');
  const where = [{ value: '', label: 'All chats' }, ...folders.map((f) => ({ value: f.id, label: `Chats in ${f.name}` }))];

  async function save() {
    if (!draft) return;
    const e = memory.validate(draft.text);
    if (e) { setErr(e); return; }
    try {
      await memory.save({ id: draft.id, text: draft.text, folder: draft.folder });
      setDraft(undefined); setErr(''); setMsg(draft.id ? 'Note changed.' : 'Note saved.'); await load(); onChanged?.();
    } catch (x: any) { setErr(x.message); }
  }
  async function del(m: memory.Memory) {
    if (!confirm(`Delete this note?\n\n${m.text}\n\nChats that already started with it keep their copy.`)) return;
    await memory.remove(m.id); setMsg('Note deleted.'); await load(); onChanged?.();
  }
  async function delAll() {
    if (!confirm('Delete every memory note on this device? If sync is on, they are deleted on your other devices too. Chats that already started with a note keep their copy.')) return;
    const n = await memory.removeAll(); setMsg(`${n} note${n === 1 ? '' : 's'} deleted.`); await load(); onChanged?.();
  }
  async function toggle(v: boolean) { await memory.setOn(v); setOnState(v); onChanged?.(); }

  if (draft) {
    const found = scan(draft.text), n = memory.clean(draft.text).length;
    return (
      <div class="persona-form memory-form">
        {again && <p class="small callout" role="status">This is the text you had not saved yet.</p>}
        {draft.fromMessage && <p class="small muted">From your message. Shorten it to the fact you want models to know; nothing is saved until you press Save.</p>}
        <label for="mt">Note</label>
        <textarea id="mt" rows={4} {...tf} value={draft.text} aria-describedby="mt-help"
          onPaste={(e) => { const r = cleanPaste(e, e.currentTarget as HTMLTextAreaElement, (v) => setDraft({ ...draft, text: v })); setPasted(r ? pasteNote(r) : ''); }}
          onInput={(e) => { setDraft({ ...draft, text: (e.target as HTMLTextAreaElement).value }); setErr(''); }} />
        {pasted && <p class="small callout" role="status">{pasted}</p>}
        <p id="mt-help" class={`small ${n > memory.MAX_TEXT ? 'warn' : 'muted'}`}>{n} / {memory.MAX_TEXT} characters. For example: "I am vegetarian" or "Answer in British English."</p>
        <label for="mf">Use in</label>
        <Select id="mf" label="Use in" value={draft.folder ?? ''} onChange={(v) => setDraft({ ...draft, folder: v || undefined })} options={where} />
        {found.length > 0 && <p class="small warn" role="status"><Icon name="alert" size={12} /> This note looks like it contains {describeFindings(found)}. It is sent, encrypted, with new chats whose first question matches it.</p>}
        {err && <p class="error" role="alert">{err}</p>}
        <div class="row-btns">
          <button class="btn" onClick={save}>Save note</button>
          <button class="btn ghost" onClick={() => { setDraft(undefined); setErr(''); }}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div class="memory">
      <p class="small muted">Notes you want models to know, such as where you live or how you like answers. When you start a chat, this device picks the notes that match your first question (at most {memory.PICK}) and sends them with it, encrypted like your messages. Only you write them: r0 never saves a note from a model's answer, a document or a web search. Not used in incognito or disappearing chats.</p>
      {on !== undefined && <label class="memory-on small"><input type="checkbox" checked={on} onChange={(e) => void toggle((e.target as HTMLInputElement).checked)} /> Use memory in new chats</label>}
      {on === false && <p class="small muted" role="status">Memory is off: your notes are kept, and none is sent.</p>}
      <div class="row-btns">
        <button class="btn" onClick={() => { setMsg(''); setDraft({ text: '' }); }}><Icon name="plus" size={14} />New note</button>
      </div>
      {msg && <p class="small" role="status">{msg}</p>}
      {err && <p class="error" role="alert">{err}</p>}
      {items === undefined ? <p class="small muted">Loading…</p> : items.length === 0 ? <p class="small muted">No notes yet. Write one here, or use <Icon name="memory" size={12} /> Remember this under one of your messages.</p> : (
        <>
          <ul class="personas memories">
            {items.map((m) => (
              <li key={m.id} class="persona">
                <div class="persona-main">
                  <p class="small memory-text">{m.text}</p>
                  {m.folder && <p class="small memory-folder">Only in {folderName(m.folder)}</p>}
                </div>
                <div class="persona-acts">
                  <button class="link" onClick={() => { setMsg(''); setDraft({ id: m.id, text: m.text, folder: m.folder }); }} aria-label={`Edit the note: ${m.text.slice(0, 60)}`}>Edit</button>
                  <button class="link danger" onClick={() => void del(m)} aria-label={`Delete the note: ${m.text.slice(0, 60)}`}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
          <button class="btn ghost danger" onClick={() => void delAll()}>Delete all notes</button>
        </>
      )}
      <p class="small muted">Stored only in your encrypted history on this device; encrypted sync and backups carry them, panic wipe erases them. A chat keeps the notes it started with, and you can leave them out there.</p>
    </div>
  );
}
