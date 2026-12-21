// P6g: "Image" tool. The prompt is encrypted on this device to the checked image-model enclave; the picture comes back
// sealed and is shown and saved from this device only. Not stored in the chat.
import { plainEnter } from '../lib/shortcuts.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { providerName, type Config } from '../lib/api.ts';
import { imageModel, generateImage, MAX_PROMPT } from '../lib/imagegen.ts';
import { Select } from './Select.tsx';
import { Icon } from './icons.tsx';
import { GuardPanel } from './GuardPanel.tsx';
import { scan, redact, guardEnabled, type Finding } from '../lib/promptGuard.ts';

export function ImagePanel({ cfg, incognito, disabled, onSpent, onClose }: { cfg: Config; incognito: boolean; disabled?: boolean; onSpent: () => void; onClose: () => void }) {
  const m = imageModel(cfg);
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState(m?.sizes[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Finding[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const [err, setErr] = useState('');
  const [out, setOut] = useState<{ url: string; type: string; prompt: string; size: string; blob: Blob }>();
  useEffect(() => () => { if (out) URL.revokeObjectURL(out.url); }, [out]);
  if (!m) return null;
  const demo = m.provider.startsWith('r0-demo');
  async function go(force = false) {
    if (!m || busy) return;
    const f = !force && guardEnabled() ? scan(prompt) : [];
    setFound(f);
    if (f.length) return; // nothing leaves the device until the user picks an option
    setBusy(true); setErr('');
    try {
      const r = await generateImage(cfg, m, prompt, { size, incognito });
      const blob = new Blob([r.bytes as BlobPart], { type: r.type });
      setOut({ url: URL.createObjectURL(blob), type: r.type, prompt: r.prompt, size: r.size, blob });
    } catch (x: any) { setErr(x.message); }
    finally { setBusy(false); onSpent(); }
  }
  function save() {
    if (!out) return;
    const a = document.createElement('a');
    a.href = out.url; a.download = `r0-image-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${out.type.split('/')[1]}`; a.click();
  }
  return (
    <div class="chip doc-chip image-gen" role="group" aria-label="Generate an image">
      <span class="image-gen-body">
        <span class="small muted">{m.name} at {providerName(cfg, m.provider)}, {m.credits} credits per image. {demo
          ? 'Demo mode: a simulator on r0\'s server draws a colour pattern and could read the prompt. Do not use real prompts.'
          : 'The prompt is encrypted on this device to the model\'s checked enclave; r0 cannot read it or see the image. The image is not saved in the chat: download it to keep it.'}</span>
        <textarea ref={box} class="image-prompt" rows={2} maxLength={MAX_PROMPT} value={prompt} placeholder="Describe the image" aria-label="Image description" disabled={busy}
          onInput={(e) => { setPrompt((e.target as HTMLTextAreaElement).value); setFound([]); }}
          onKeyDown={(e) => { if (plainEnter(e)) { e.preventDefault(); void go(); } }} />
        <span class="row image-gen-actions">
          <Select label="Image size" value={size} disabled={busy} onChange={(v) => setSize(String(v))} options={m.sizes.map((s) => ({ value: s, label: s.replace('x', ' × ') }))} />
          <button class="btn small image-go" disabled={busy || disabled || !prompt.trim()} onClick={() => go()}>{busy ? 'Generating…' : 'Generate image'}</button>
        </span>
        {found.length > 0 && <GuardPanel image guard={{ msg: found, doc: [] }} incognito={incognito} demo={demo} onRemoveDoc={() => {}}
          onRedact={() => { setPrompt(redact(prompt, found)); setFound([]); box.current?.focus(); }}
          onEdit={() => { const f = found[0]; setFound([]); box.current?.focus(); box.current?.setSelectionRange(f.start, f.end); }}
          onSend={() => { void go(true); }} />}
        {err && <span class="small warn-text" role="alert">{err}</span>}
        {out && (
          <span class="image-out">
            <img src={out.url} alt={`Generated image: ${out.prompt.slice(0, 200)}`} class="image-result" />
            <span class="row"><button class="btn small image-save" onClick={save}>Download</button><span class="small muted">{out.size.replace('x', ' × ')} · made from your description; check it before you share it.</span></span>
          </span>
        )}
      </span>
      <button class="x" onClick={onClose} aria-label="Close image tool" disabled={busy}><Icon name="close" size={14} /></button>
    </div>
  );
}
