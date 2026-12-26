// Keyboard shortcuts. One table drives both the handler and the help sheet. "Mod" is Cmd on Apple devices, Ctrl elsewhere.
export type Action = 'panic' | 'search' | 'send' | 'newline' | 'stop' | 'newChat' | 'focus' | 'editLast' | 'copyLast' | 'regenerate' | 'models' | 'help';

export interface Shortcut { action: Action; keys: string; label: string; when?: string }

export const SHORTCUTS: Shortcut[] = [
  { action: 'send', keys: 'Enter', label: 'Send message', when: 'in the message box' },
  { action: 'newline', keys: 'Shift+Enter', label: 'New line', when: 'in the message box' },
  { action: 'stop', keys: 'Esc', label: 'Stop the answer, or cancel editing' },
  { action: 'editLast', keys: 'ArrowUp', label: 'Edit your last message', when: 'in an empty message box' },
  { action: 'newChat', keys: 'Mod+Shift+O', label: 'New chat' },
  { action: 'search', keys: 'Mod+K', label: 'Search chats on this device' },
  { action: 'focus', keys: '/', label: 'Focus the message box' },
  { action: 'copyLast', keys: 'Mod+Shift+C', label: 'Copy the last answer' },
  { action: 'regenerate', keys: 'Mod+Shift+E', label: 'Regenerate the last answer' },
  { action: 'models', keys: 'Mod+Shift+M', label: 'Open the model list' },
  { action: 'panic', keys: 'Mod+Shift+X', label: 'Panic wipe (press twice)' },
  { action: 'help', keys: '?', label: 'Show keyboard shortcuts' },
];

/** Enter pressed to finish the field, not to confirm a word in a Japanese, Chinese or Korean input method. Safari reports that
 *  key press after the word is finished (isComposing false) and marks it only with key code 229. */
export const plainEnter = (e: { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }): boolean => e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

/** NIGHT-1n: a phone or tablet with only its on-screen keyboard. That keyboard has no Shift+Enter, so if Return sent the
 *  message a phone user could never write a line break; there Return makes a new line and the Send button sends, as
 *  in phone messaging apps. A hardware keyboard (or mouse, trackpad) attached counts as a desktop. */
export const touchKeyboardOnly = (mm: (q: string) => { matches: boolean } = (q) => globalThis.matchMedia?.(q) ?? { matches: false }): boolean =>
  mm('(hover: none) and (pointer: coarse)').matches && !mm('(any-pointer: fine)').matches;
/** Enter that sends from a message box: plain Enter on a desktop; on a touch-only device only Ctrl/Cmd+Enter. */
export const sendEnter = (e: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number }, touchOnly = touchKeyboardOnly()): boolean =>
  plainEnter(e) && (!touchOnly || !!e.ctrlKey || !!e.metaKey);

/** A key press that belongs to a word still being written in a Japanese, Chinese or Korean input method (or, in Safari,
 *  the Enter that just finished it). */
export const composing = (e: { isComposing?: boolean; keyCode?: number }): boolean => !!e.isComposing || e.keyCode === 229;

/** Keys that r0's own handlers act on and that an input method also uses: Enter and Space pick a word, the arrows move
 *  through the word list, Escape drops it. */
const IME_KEYS = new Set(['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ']);

/** U-ime: before any other key handler, hide those keys from the app while a word is being composed, so Escape cancels
 *  the word instead of stopping the answer, closing a sheet or cancelling an edit, and Enter or an arrow in a search
 *  field picks the word instead of a model or a chat. Capture phase on the window runs before every element handler;
 *  the browser and the input method still get the key (nothing is prevented). */
export function installImeGuard(w: Pick<EventTarget, 'addEventListener'>): void {
  w.addEventListener('keydown', (e) => {
    const k = e as KeyboardEvent;
    if (IME_KEYS.has(k.key) && composing(k)) k.stopImmediatePropagation();
  }, true);
}

export const isApple = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function display(keys: string, apple = isApple()): string {
  return keys.replace('Mod', apple ? 'Cmd' : 'Ctrl').replace('ArrowUp', 'Up');
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** Global shortcuts (not the message-box ones, which the textarea handles itself). */
/** The letter of a Mod shortcut. On a Russian, Greek, Hebrew, Arabic or other non-Latin layout Ctrl+K gives key 'л' (or
 *  'κ', 'ל' ...), so the physical key (code 'KeyK') names the letter instead, as browsers do for their own Ctrl shortcuts.
 *  A Latin layout keeps its own letter (Dvorak, AZERTY: the letter printed on the key, not its US position). */
export function letter(e: { key: string; code?: string }): string {
  const k = e.key.toLowerCase();
  if (/^[a-z]$/.test(k)) return k;
  return e.code && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : k;
}

export function globalAction(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: EventTarget | null }, apple = isApple()): Action | undefined {
  const mod = apple ? e.metaKey : e.ctrlKey;
  if (e.key === 'Escape') return 'stop';
  if (mod && !e.shiftKey && !e.altKey && letter(e) === 'k') return 'search';
  if (mod && e.shiftKey && !e.altKey) {
    const k = letter(e);
    if (k === 'o') return 'newChat';
    if (k === 'c') return typing(e.target) && hasSelection() ? undefined : 'copyLast';
    if (k === 'e') return 'regenerate';
    if (k === 'm') return 'models';
    if (k === 'x') return 'panic';
  }
  if (!mod && !e.altKey && !typing(e.target)) {
    if (e.key === '/') return 'focus';
    if (e.key === '?') return 'help';
  }
  return undefined;
}

function hasSelection(): boolean {
  try { return !!getSelection()?.toString(); } catch { return false; }
}
