/** NIGHT-1ac: the end of an answer, said to screen readers (VoiceOver, TalkBack) through the polite status region: the
 *  message list is not a live region (an answer read word by word as it streams would drown everything else), so a
 *  blind user heard nothing when it was done. Only that it ended and from which model, never its text. */
export function endedText(last: { role?: string; error?: unknown; model?: string; content?: string } | undefined, name: (id?: string) => string = (id) => id ?? ''): string {
  if (!last || last.role !== 'assistant') return 'The answer stopped before it began.';
  if (last.error) return 'The answer stopped. The reason is shown below the message.';
  const words = (last.content ?? '').trim().split(/\s+/).filter(Boolean).length;
  return `Answer ready${last.model ? ` from ${name(last.model)}` : ''}, ${words.toLocaleString('en-US')} ${words === 1 ? 'word' : 'words'}.`;
}
