// APP-look: a tool that is on shows in the box row as a chip with a cross (first load; the Tools panel itself loads
// when the plus is first pressed, or earlier when the browser is idle).
import { Icon } from './icons.tsx';

/** A tool that is on, in the box row: its name and a cross that turns it off. */
export function ToolChip({ label, off, offLabel, disabled }: { label: string; off: () => void; offLabel: string; disabled?: boolean }) {
  return (
    <span class="tool-chip"><span class="tool-chip-label">{label}</span>
      <button class="tool-chip-x" onClick={off} aria-label={offLabel} title={offLabel} disabled={disabled}><Icon name="close" size={14} /></button>
    </span>
  );
}
