/** NIGHT-1ac: the end of an answer, said to screen readers (VoiceOver, TalkBack) through the polite status region: the
 *  message list is not a live region (an answer read word by word as it streams would drown everything else), so a
 *  blind user heard nothing when it was done. Only that it ended and from which model, never its text.
 *  NIGHT-1am: it also says the answer's verdict (the words on its checks button), which a sighted user sees in green
 *  or yellow under the answer; a screen reader user had to go looking for it. */
export function endedText(last: { role?: string; error?: unknown; model?: string; content?: string } | undefined, name: (id?: string) => string = (id) => id ?? '', verdict?: string): string {
  if (!last || last.role !== 'assistant') return 'The answer stopped before it began.';
  if (last.error) return 'The answer stopped. The reason is shown below the message.';
  const words = (last.content ?? '').trim().split(/\s+/).filter(Boolean).length;
  const v = verdict?.trim().replace(/[.\s]*$/, '');
  return `Answer ready${last.model ? ` from ${name(last.model)}` : ''}, ${words.toLocaleString('en-US')} ${words === 1 ? 'word' : 'words'}.${v ? ` ${v}.` : ''}`;
}

/** NIGHT-1am: the heading of each message, for screen readers only. Phone screen readers move by heading (VoiceOver
 *  rotor, TalkBack reading controls); the chat had one heading, "r0 chat", so a blind user could not jump from answer
 *  to answer and a question ran into the text before it. */
export function msgHeading(m: { role?: string; model?: string; alt?: unknown }, name: (id?: string) => string = (id) => id ?? ''): string {
  if (m.role === 'user') return 'Your message';
  if (m.alt) return 'Two answers';
  return m.model ? `Answer from ${name(m.model)}` : 'Answer';
}
