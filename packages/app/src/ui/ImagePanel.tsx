// P6g: "Image" tool. The prompt is encrypted on this device to the checked image-model enclave; the picture comes back
// sealed and is shown and saved from this device only. Not stored in the chat. U-unfinished: the pictures of a chat stay
// in this tab until they are removed, so closing the tool or making another one does not lose one that was paid for.
import { useTextField } from './useTyping.ts';
import { plainEnter } from '../lib/shortcuts.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { nCredits, providerName, type Config } from '../lib/api.ts';
import { imageModel, generateImage, MAX_PROMPT } from '../lib/imagegen.ts';
import { Select } from './Select.tsx';
import { Icon } from './icons.tsx';
import { GuardPanel } from './GuardPanel.tsx';
import { keptFor, keep, drop } from '../lib/unfinished.ts';
import { scan, redact, guardEnabled, type Finding } from '../lib/promptGuard.ts';

interface Shot { url: string; type: string; prompt: string; size: string }
/** What the tool holds for one chat. `draw`: the tool on screen, when it is open. */
interface Room { prompt: string; size: string; shots: Shot[]; busy: boolean; err: string; draw?: () => void }
export const MAX_SHOTS = 12;

function roomFor(chat: string, size: string): Room {
  const key = 'images:' + chat;
  let r = keptFor<Room>(key);
  if (!r) { const made: Room = { prompt: '', size, shots: [], busy: false, err: '' }; r = made; keep(key, made, () => { for (const s of made.shots) URL.revokeObjectURL(s.url); made.shots = []; }); }
  return r;
}

export function ImagePanel({ cfg, chat, incognito, disabled, onSpent, onClose }: { cfg: Config; chat: string; incognito: boolean; disabled?: boolean; onSpent: () => void; onClose: () => void }) {
  const tf = useTextField();
  const m = imageModel(cfg);
  const [room] = useState(() => roomFor(chat, m?.sizes[0] ?? ''));
  const [, setN] = useState(0);
  const [found, setFound] = useState<Finding[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const change = (x: Partial<Room>) => { Object.assign(room, x); room.draw?.(); };
  useEffect(() => {
    room.draw = () => setN((n) => n + 1);
    room.draw();
    return () => { room.draw = undefined; if (incognito) drop('images:' + chat); }; // nothing of an incognito chat stays
  }, []);
  if (!m) return null;
  const { prompt, size, busy, err, shots } = room;
  const setPrompt = (p: string) => change({ prompt: p });
  const demo = m.provider.startsWith('r0-demo');
  async function go(force = false) {
    if (!m || room.busy) return;
    const f = !force && guardEnabled() ? scan(prompt) : [];
    setFound(f);
    if (f.length) return; // nothing leaves the device until the user picks an option
    change({ busy: true, err: '' });
    try {
      const r = await generateImage(cfg, m, prompt, { size, incognito });
      if (keptFor('images:' + chat) !== room) return; // locked, wiped or an incognito chat that was left
      const old = room.shots.slice(MAX_SHOTS - 1);
      for (const s of old) URL.revokeObjectURL(s.url);
      change({ shots: [{ url: URL.createObjectURL(new Blob([r.bytes as BlobPart], { type: r.type })), type: r.type, prompt: r.prompt, size: r.size }, ...room.shots.slice(0, MAX_SHOTS - 1)] });
    } catch (x: any) { change({ err: x.message }); }
    finally { change({ busy: false }); onSpent(); }
  }
  function save(s: Shot) {
    const a = document.createElement('a');
    a.href = s.url; a.download = `r0-image-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${s.type.split('/')[1]}`; a.click();
  }
  const remove = (s: Shot) => { URL.revokeObjectURL(s.url); change({ shots: room.shots.filter((x) => x !== s) }); box.current?.focus(); };
  return (
    <div class="chip doc-chip image-gen" role="group" aria-label="Generate an image">
      <span class="image-gen-body">
        <span class="small muted">{m.name} at {providerName(cfg, m.provider)}, {nCredits(m.credits)} per image. {demo
          ? 'Demo mode: a simulator on r0\'s server draws a colour pattern and could read the prompt. Do not use real prompts.'
          : 'The prompt is encrypted on this device to the model\'s checked enclave; r0 cannot read it or see the image. Images are not saved in the chat: they stay in this tab until you close or lock r0, so download the ones you want to keep.'}</span>
        <textarea ref={box} class="image-prompt" {...tf} rows={2} maxLength={MAX_PROMPT} value={prompt} placeholder="Describe the image" aria-label="Image description" disabled={busy}
          onInput={(e) => { setPrompt((e.target as HTMLTextAreaElement).value); setFound([]); }}
          onKeyDown={(e) => { if (plainEnter(e)) { e.preventDefault(); void go(); } }} />
        <span class="row image-gen-actions">
          <Select label="Image size" value={size} disabled={busy} onChange={(v) => change({ size: String(v) })} options={m.sizes.map((s) => ({ value: s, label: s.replace('x', ' × ') }))} />
          <button class="btn small image-go" disabled={busy || disabled || !prompt.trim()} onClick={() => go()}>{busy ? 'Generating…' : 'Generate image'}</button>
        </span>
        {found.length > 0 && <GuardPanel image guard={{ msg: found, doc: [] }} incognito={incognito} demo={demo} onRemoveDoc={() => {}}
          onRedact={() => { setPrompt(redact(prompt, found)); setFound([]); box.current?.focus(); }}
          onEdit={() => { const f = found[0]; setFound([]); box.current?.focus(); box.current?.setSelectionRange(f.start, f.end); }}
          onSend={() => { void go(true); }} />}
        {err && <span class="small warn-text" role="alert">{err}</span>}
        {shots.map((s) => (
          <span class="image-out" key={s.url}>
            <img src={s.url} alt={`Generated image: ${s.prompt.slice(0, 200)}`} class="image-result" />
            <span class="row"><button class="btn small image-save" onClick={() => save(s)}>Download</button><button class="link small" onClick={() => remove(s)}>Remove</button><span class="small muted">{s.size.replace('x', ' × ')} · made from your description; check it before you share it.</span></span>
          </span>
        ))}
      </span>
      <button class="x" onClick={onClose} aria-label="Close image tool" disabled={busy && incognito}><Icon name="close" size={14} /></button>
    </div>
  );
}
