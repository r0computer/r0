// U-filepick: a file field in r0's own words. The browser's file input writes its button and its status in the device
// language, so the input is only visually hidden (it keeps the focus, the keyboard and the screen reader name) and the
// label next to it is the button. A file can also be dropped on the box.
import { useState } from 'preact/hooks';

let next = 0;
export function FilePick({ label, accept, onFile, primary }: { label: string; accept: string; onFile: (f: File) => unknown; /** APP-rest: the one white button of a page */ primary?: boolean }) {
  const [id] = useState(() => `fp-${++next}`);
  const [status, setStatus] = useState('No file chosen');
  const [over, setOver] = useState(false);
  const take = async (f?: File) => {
    if (!f) return;
    // a dropped folder, or a file that is gone by now, cannot be read
    try { await f.slice(0, 1).arrayBuffer(); } catch { setStatus('This file could not be read'); return; }
    setStatus(f.name); await onFile(f);
  };
  const files = (e: DragEvent) => !!e.dataTransfer?.types?.includes('Files');
  return (
    <div class={'filepick' + (over ? ' over' : '')}
      onDragOver={(e) => { if (files(e)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { if (files(e)) { e.preventDefault(); e.stopPropagation(); setOver(false); void take(e.dataTransfer?.files?.[0]); } }}>
      <input type="file" id={id} class="sr-only" accept={accept} aria-describedby={id + '-s'}
        onChange={(e) => { const i = e.target as HTMLInputElement, f = i.files?.[0]; void take(f); i.value = ''; }} />
      <label for={id} class={primary ? "btn" : "btn ghost"}>{label}</label>
      <span id={id + '-s'} class="filepick-status" role="status"><bdi>{status}</bdi></span>
      <span class="filepick-hint" aria-hidden="true">or drop it here</span>
    </div>
  );
}
