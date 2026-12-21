// Item 136 / review 137: pasted text loses invisible Unicode before it reaches a field that is sent to a model (the
// message box, persona prompts). Inserted with execCommand('insertText') so the browser's undo still works and the
// field's own input handler runs; a manual splice is the fallback where that command is unavailable.
import { stripInvisible } from './hiddenText.ts';

export interface PasteCleaned { count: number; removed: string }

export function cleanPaste(e: ClipboardEvent, field: HTMLTextAreaElement | HTMLInputElement, set?: (v: string) => void): PasteCleaned | undefined {
  const t = e.clipboardData?.getData('text/plain');
  if (!t) return undefined;
  const inv = stripInvisible(t, false);
  if (!inv.count) return undefined;
  e.preventDefault();
  let ok = false;
  try { field.focus(); ok = document.execCommand('insertText', false, inv.clean); } catch { ok = false; }
  if (!ok) {
    const a = field.selectionStart ?? field.value.length, b = field.selectionEnd ?? a;
    const next = field.value.slice(0, a) + inv.clean + field.value.slice(b);
    field.value = next;
    set?.(next);
    const at = a + inv.clean.length;
    field.setSelectionRange?.(at, at);
  }
  return { count: inv.count, removed: inv.removed };
}

export function pasteNote(r: PasteCleaned): string {
  const shown = r.removed.slice(0, 160);
  return `Removed ${r.count} invisible character${r.count === 1 ? '' : 's'} from the pasted text${shown.trim() ? ` (${shown}${r.removed.length > 160 ? '…' : ''})` : ''}. Invisible characters can carry instructions you do not see.`;
}
