// Personas sheet: list, create, edit, delete. Everything stays in the encrypted vault on this device.
import { useState } from 'preact/hooks';
import { useTextField } from './useTyping.ts';
import * as personas from '../lib/personas.ts';
import { scan, describe as describeFindings } from '../lib/promptGuard.ts';
import { Icon } from './icons.tsx';
import { cleanPaste, pasteNote } from '../lib/paste.ts';

type Draft = { id?: string; name: string; prompt: string };

export function PersonasSheet({ list, current, onUse, onChanged }: { list: personas.Persona[]; current?: string; onUse: (p: personas.Persona) => void; onChanged: () => Promise<void> }) {
  const tf = useTextField();
  const [draft, setDraft] = useState<Draft>();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pasted, setPasted] = useState('');
  const mine = list.filter((p) => !p.builtin);
  const builtins = list.filter((p) => p.builtin);

  async function save() {
    if (!draft) return;
    const e = personas.validate(draft.name, draft.prompt);
    if (e) { setErr(e); return; }
    setBusy(true);
    try { await personas.save(draft); await onChanged(); setDraft(undefined); setErr(''); }
    catch (x: any) { setErr(x.message); }
    finally { setBusy(false); }
  }
  async function del(p: personas.Persona) {
    if (!confirm(`Delete the persona "${p.name}"? Chats that used it keep their copy.`)) return;
    await personas.remove(p.id); await onChanged();
  }

  if (draft) {
    const found = scan(draft.prompt);
    return (
      <div class="persona-form">
        <label for="pn">Name</label>
        <input id="pn" {...tf} value={draft.name} maxLength={40} onInput={(e) => setDraft({ ...draft, name: (e.target as HTMLInputElement).value })} />
        <label for="pp">Instructions for the model</label>
        <textarea id="pp" rows={8} {...tf} value={draft.prompt} aria-describedby="pp-help" onPaste={(e) => { const r = cleanPaste(e, e.currentTarget as HTMLTextAreaElement, (v) => setDraft({ ...draft, prompt: v })); setPasted(r ? pasteNote(r) : ''); }} onInput={(e) => setDraft({ ...draft, prompt: (e.target as HTMLTextAreaElement).value })} />
        {pasted && <p class="small callout" role="status">{pasted}</p>}
        <p id="pp-help" class="small muted">{draft.prompt.length} / {personas.MAX_PERSONA_PROMPT} characters. Sent at the start of each chat that uses this persona, encrypted like your messages. Stored only on this device.</p>
        {found.length > 0 && <p class="small warn" role="status"><Icon name="alert" size={12} /> These instructions look like they contain {describeFindings(found)}. They are sent with every message of chats that use this persona.</p>}
        {err && <p class="error" role="alert">{err}</p>}
        <div class="row-btns">
          <button class="btn" onClick={save} disabled={busy}>Save persona</button>
          <button class="btn ghost" onClick={() => { setDraft(undefined); setErr(''); }}>Cancel</button>
        </div>
      </div>
    );
  }

  const row = (p: personas.Persona) => (
    <li key={p.id} class={`persona ${p.id === current ? 'on' : ''}`}>
      <div class="persona-main">
        <b>{p.name}</b>{p.builtin && <span class="small muted"> · built in</span>}{p.id === current && <span class="small muted"> · in use</span>}
        <p class="small muted persona-prompt">{p.prompt}</p>
      </div>
      <div class="persona-acts">
        <button class="link" onClick={() => onUse(p)} aria-label={`Use ${p.name} in a new chat`}>Use</button>
        {p.builtin
          ? <button class="link" onClick={() => setDraft({ name: `${p.name} (copy)`, prompt: p.prompt })} aria-label={`Copy and edit ${p.name}`}>Copy and edit</button>
          : <>
              <button class="link" onClick={() => setDraft({ id: p.id, name: p.name, prompt: p.prompt })} aria-label={`Edit ${p.name}`}>Edit</button>
              <button class="link danger" onClick={() => del(p)} aria-label={`Delete ${p.name}`}>Delete</button>
            </>}
      </div>
    </li>
  );

  return (
    <div>
      <p class="small muted">A persona is a set of instructions sent to the model at the start of a chat. Yours are stored on this device (and synced, encrypted, if sync is on), inside the encrypted history. A chat keeps the instructions it started with.</p>
      <button class="btn" onClick={() => setDraft({ name: '', prompt: '' })}><Icon name="plus" size={14} />New persona</button>
      <h3>Yours</h3>
      {mine.length ? <ul class="personas">{mine.map(row)}</ul> : <p class="small muted">None yet.</p>}
      <h3>Built in</h3>
      <ul class="personas">{builtins.map(row)}</ul>
    </div>
  );
}
