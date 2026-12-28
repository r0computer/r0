// Settings: back up to an encrypted file and restore from one (moved out of App.tsx so the backup code, scrypt and
// the file reader load only when Settings opens).
import { useEffect, useState } from 'preact/hooks';
import { cachedConfig, nCredits, type Config } from '../lib/api.ts';
import * as credits from '../lib/credits.ts';
import * as backup from '../lib/backup.ts';
import * as chats from '../lib/chats.ts';
import * as personas from '../lib/personas.ts';
import * as memory from '../lib/memory.ts';
import { FilePick } from './FilePick.tsx';
import { sizeLabel } from '../lib/download.ts';

export function Backup({ onChanged }: { onChanged: () => void }) {
  const cfg = cachedConfig();
  const [mode, setMode] = useState<'' | 'save' | 'restore'>('');
  const [pass, setPass] = useState('');
  const [show, setShow] = useState(false);
  const [withCredits, setWithCredits] = useState(false);
  const [bal, setBal] = useState(0);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [file, setFile] = useState<{ name: string; text: string; kind: 'encrypted' | 'plain' }>();
  const [sBal, setSBal] = useState(0);
  // U-savefile: the file is saved by a tap on a real link after encrypting. Encrypting takes seconds, after which the
  // browser no longer counts the first tap (Safari then refused or asked, and the old 5 s link was gone).
  const [ready, setReady] = useState<{ url: string; name: string; size: number; summary: string; saved?: boolean }>();
  const drop = () => setReady((r) => { if (r) URL.revokeObjectURL(r.url); return undefined; });
  useEffect(() => drop, []);
  // S1g: bought Shielded credits go into the backup with the Verified ones (their own key; never synced, like Verified credits)
  const shieldedSnap = (c: Config) => c.shielded?.creditKey ? credits.shielded.snapshot(c) : Promise.resolve(undefined);
  useEffect(() => { if (cfg) { credits.spendable(cfg).then(setBal).catch(() => {}); if (cfg.shielded?.creditKey) credits.shielded.balance(cfg).then(setSBal).catch(() => {}); } }, [mode]);
  const progress = (what: string) => (p: number) => setBusy(`${what} ${Math.round(p * 100)}%`);
  const reset = () => { setPass(''); setShow(false); setFile(undefined); setErr(''); drop(); };
  async function save() {
    const problem = backup.passphraseProblem(pass);
    if (problem) { setErr(problem); return; }
    setErr(''); setMsg('');
    try {
      setBusy('Collecting…');
      const src = { ...(await chats.backupSource()), addresses: await (await import('../lib/addressBook.ts')).list(), memories: await memory.list() };
      const data = backup.pick({ ...src, connections: withCredits ? await (await import('../lib/connect.ts')).list() : undefined, credits: withCredits && cfg ? await credits.snapshot(cfg) : undefined, shieldedCredits: withCredits && cfg ? await shieldedSnap(cfg) : undefined }, withCredits);
      const { skipped, ...body } = data;
      const f = await backup.seal(body, pass, { onProgress: progress('Encrypting') });
      const blob = new Blob([JSON.stringify(f)], { type: 'application/json' });
      const summary = `${body.chats.length} chat${body.chats.length === 1 ? '' : 's'}${body.credits ? `, ${nCredits(body.credits.tokens.length)}` : ''}${body.shieldedCredits ? `, ${body.shieldedCredits.tokens.length} Shielded credit${body.shieldedCredits.tokens.length === 1 ? '' : 's'}` : ''}${skipped ? `; ${skipped} disappearing chat${skipped === 1 ? '' : 's'} left out` : ''}`;
      setPass(''); setShow(false); setMode(''); drop();
      setReady({ url: URL.createObjectURL(blob), name: `r0-backup-${new Date().toISOString().slice(0, 10)}.r0backup.json`, size: blob.size, summary });
    } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  }
  async function restore() {
    if (!file || !cfg) return;
    setErr(''); setMsg('');
    try {
      setBusy('Opening…');
      const data = await backup.open(file.text, pass, progress('Unlocking'));
      const book = await import('../lib/addressBook.ts');
      const src = { ...(await chats.backupSource()), addresses: await book.list(), memories: await memory.list(), removed: { folders: await chats.removedFolders(), personas: await personas.removedIds(), addresses: await book.removedIds(), memories: await memory.removedIds() } };
      const conn = await import('../lib/connect.ts');
      const m = backup.merge({ ...src, connections: await conn.list(), credits: await credits.snapshot(cfg), shieldedCredits: await shieldedSnap(cfg) }, data, cfg.issuerKey, Date.now(), cfg.shielded?.creditKey ?? '');
      await chats.applyRestore(m);
      if (m.newAddresses) await book.addEntries(m.newAddresses);
      if (m.newMemories) await memory.addEntries(m.newMemories);
      if (m.newConnections) await conn.addEntries(m.newConnections);
      if (m.tokens?.length) m.report.credits = await credits.importTokens(cfg, m.tokens);
      if (m.shieldedTokens?.length) m.report.shielded = await credits.shielded.importTokens(cfg, m.shieldedTokens);
      setMsg('Restored: ' + backup.describe(m.report));
      reset(); setMode(''); onChanged();
    } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  }
  return (
    <div class="backup">
      <div class="row">
        <button class="btn ghost" aria-expanded={mode === 'save'} onClick={() => { reset(); setMsg(''); setMode(mode === 'save' ? '' : 'save'); }}>Back up (encrypted file)</button>
        <button class="btn ghost" aria-expanded={mode === 'restore'} onClick={() => { reset(); setMsg(''); setMode(mode === 'restore' ? '' : 'restore'); }}>Restore from a backup</button>
      </div>
      {mode === 'save' && <div class="backup-form">
        <p class="small">The file is encrypted on this device with a passphrase you choose (scrypt, then AES-256-GCM). r0 never sees the file or the passphrase, and cannot recover either.</p>
        <label class="small" for="bk-pass">Passphrase (at least {backup.MIN_PASSPHRASE} characters)</label>
        <input id="bk-pass" class="input mono" type={(show ? 'text' : 'password') as 'text'} autocomplete="new-password" spellcheck={false} value={pass} onInput={(e) => { setPass((e.target as HTMLInputElement).value); setErr(''); }} />
        <div class="row">
          <button class="btn ghost" onClick={() => setShow(!show)} aria-pressed={show}>{show ? 'Hide' : 'Show'}</button>
          <button class="btn ghost" onClick={() => { setPass(backup.generatePassphrase()); setShow(true); setErr(''); }}>Generate a passphrase</button>
        </div>
        {show && pass && <p class="small muted">Write this passphrase down or keep it in a password manager before you continue.</p>}
        {bal + sBal > 0 && <label class="check"><input type="checkbox" checked={withCredits} onChange={(e) => setWithCredits((e.target as HTMLInputElement).checked)} />
          Include my {bal ? `${bal} unspent credit${bal === 1 ? '' : 's'}` : ''}{bal && sBal ? ' and ' : ''}{sBal ? `${sBal} Shielded credit${sBal === 1 ? '' : 's'}` : ''}. Each credit works once: if you spend the same credit on two devices, the second use is refused.</label>}
        <button class="btn" disabled={!!busy} onClick={save}>{busy || 'Encrypt backup'}</button>
      </div>}
      {mode === 'restore' && <div class="backup-form">
        <p class="small">Choose an r0 backup file. Chats you do not have here are added; a chat on both keeps the newer copy. Nothing on this device is deleted.</p>
        <FilePick label="Choose backup file" accept="application/json,.json" onFile={async (f) => {
          setErr('');
          if (f.size > 200_000_000) { setErr('This file is too large to be an r0 backup.'); return; }
          const text = await f.text(); const kind = backup.kindOf(text);
          if (!kind) { setErr('This is not an r0 backup file.'); setFile(undefined); return; }
          setFile({ name: f.name, text, kind });
        }} />
        {file?.kind === 'encrypted' && <>
          <label class="small" for="bk-open">Passphrase for {file.name}</label>
          <input id="bk-open" class="input mono" type="password" autocomplete="current-password" spellcheck={false} value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter') restore(); }} />
        </>}
        {file?.kind === 'plain' && <p class="small muted">{file.name} is a readable (not encrypted) export. It will be added to your encrypted history here; you can then delete the file.</p>}
        {file && <button class="btn" disabled={!!busy || (file.kind === 'encrypted' && !pass)} onClick={restore}>{busy || 'Restore'}</button>}
      </div>}
      {ready && <div class="backup-form">
        <p class="small" role="status">{ready.saved ? `Backup file handed to your browser: ${ready.summary}. If it is not in your downloads, save it again.` : `Encrypted backup ready: ${ready.summary}.`}</p>
        <a class="btn" href={ready.url} download={ready.name} onClick={() => setReady({ ...ready, saved: true })}>{ready.saved ? 'Save again' : 'Save backup file'} ({sizeLabel(ready.size)})</a>
        <p class="small muted">Keep the passphrase: without it nobody, including r0, can open the file.</p>
      </div>}
      {err && <p class="error" role="alert">{err}</p>}
      {msg && <p class="small note-ok" role="status">{msg}</p>}
    </div>
  );
}
