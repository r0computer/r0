// U-import: Settings > Your data. Reads a ChatGPT or Claude export on this device and adds the chats to the encrypted vault.
import { useState } from 'preact/hooks';
import { FilePick } from './FilePick.tsx';
import { importId, readExport, SOURCE_NAME, type Found } from '../lib/importChats.ts';
import * as chats from '../lib/chats.ts';
import { info } from '../lib/sync.ts';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export function ImportChats({ model, onChanged }: { model: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Found & { big: boolean }>();
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  async function read(f: File) {
    setErr(''); setMsg(''); setFound(undefined); setBusy('Reading on this device…');
    try {
      const x = await readExport(f, model);
      // Encrypted sync holds 25 MB on r0's server; more than that stays on this device.
      setFound({ ...x, big: !!(await info()) && x.chats.reduce((n, c) => n + JSON.stringify(c).length, 0) > 15_000_000 });
    } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  }
  async function add() {
    if (!found) return;
    setErr(''); setBusy('Adding…');
    try {
      const sent = (await info())?.state.sent ?? {};
      const r = await chats.addImported(found.chats, `From ${SOURCE_NAME[found.source]}`, (c, n) => importId(found.source, c.id, n), (id) => !!sent['chat:' + id]?.d, (n) => setBusy(`Adding ${n} of ${found.chats.length}…`));
      setMsg(`${plural(r.added, 'chat')} added${r.added ? ` to the folder "From ${SOURCE_NAME[found.source]}"` : ''}${r.already ? `; ${r.already} already here` : ''}. You can delete the export file now: it is not encrypted.`);
      setFound(undefined); onChanged();
    } catch (e: any) { setErr(e.message); onChanged(); } finally { setBusy(''); }
  }
  return (
    <div class="backup import-chats">
      <div class="row"><button class="btn ghost" aria-expanded={open} onClick={() => { setOpen(!open); setErr(''); setMsg(''); setFound(undefined); }}>Import from ChatGPT or Claude</button></div>
      {open && <div class="backup-form">
        <p class="small">Ask ChatGPT or Claude for your data export in their settings. They send a .zip file; choose it here. It is read on this device, the text goes into your encrypted history, and nothing is uploaded.</p>
        <FilePick label="Choose export file" accept=".zip,.json,application/zip,application/json" onFile={read} />
        {found && <>
          <p class="small">{found.chats.length ? `${plural(found.chats.length, 'chat')} from ${SOURCE_NAME[found.source]}.` : `No chats with text in this ${SOURCE_NAME[found.source]} export.`}{found.skipped ? ` ${plural(found.skipped, 'entry').replace('entrys', 'entries')} without text left out.` : ''} Pictures, other versions of edited messages, and reasoning are not included. These answers did not come through r0, so they have no checks and no receipt.</p>
          {found.big && <p class="small">This is a lot of text. Encrypted sync holds up to 25 MB, so your other devices may not get all of it.</p>}
          {!!found.chats.length && <button class="btn" disabled={!!busy} onClick={add}>Add {plural(found.chats.length, 'chat')}</button>}
        </>}
        {busy && <p class="small" role="status">{busy}</p>}
      </div>}
      {err && <p class="error" role="alert">{err}</p>}
      {msg && <p class="small note-ok" role="status">{msg}</p>}
    </div>
  );
}
