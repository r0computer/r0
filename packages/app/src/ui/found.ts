// U-searchjump: a search result opens at the message that matched, with the words marked. The marks are drawn by the
// browser (CSS highlights) and change nothing in the page; without that feature only the message itself is marked.
import { useLayoutEffect, useState } from 'preact/hooks';
import { findAll } from '../lib/search.ts';

export interface Found { chat: string; msg: number; terms: string[] }
const NAME = 'r0-found';
const supported = () => typeof Highlight !== 'undefined' && !!(globalThis as any).CSS?.highlights;

/** The places of the words in the visible text under `el`. */
function places(el: Element, terms: string[]): Range[] {
  const out: Range[] = [];
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode() as Text | null; n && out.length < 500; n = w.nextNode() as Text | null) {
    if (n.parentElement?.closest('button, .msg-actions')) continue;
    for (const [a, b] of findAll(n.data, terms)) { const r = document.createRange(); r.setStart(n, a); r.setEnd(n, b); if (r.getClientRects().length) out.push(r); }
  }
  return out;
}

/** `show` scrolls the list to a position. The mark goes when another chat is opened or the chat goes on. */
export function useFound(chat: { id: string; messages: unknown[] }, list: { current: HTMLElement | null }, show: (top: number) => void) {
  const [found, setFound] = useState<Found & { count?: number }>();
  const here = found?.chat === chat.id ? found : undefined;
  useLayoutEffect(() => {
    if (!here) return;
    const el = list.current?.querySelectorAll(':scope > .msg:not(.no-reply)')[here.msg], box = list.current;
    if (!el || !box) return;
    const own = places(el, here.terms);
    if (supported()) (CSS as any).highlights.set(NAME, new Highlight(...[...box.querySelectorAll(':scope > .msg')].flatMap((m) => (m === el ? own : places(m, here.terms)))));
    const go = () => {
      const r = (own[0] ?? el).getBoundingClientRect(), b = box.getBoundingClientRect();
      show(box.scrollTop + r.top - b.top - (own.length ? box.clientHeight / 3 : 12));
    };
    go();
    const t = requestAnimationFrame(go); // the box below may have changed its height with the chat
    return () => { cancelAnimationFrame(t); if (supported()) (CSS as any).highlights.delete(NAME); };
  }, [here]);
  useLayoutEffect(() => { if (found && (found.chat !== chat.id || (found.count !== undefined && found.count !== chat.messages.length))) setFound(undefined); }, [chat.id, chat.messages.length]);
  return { msg: here?.msg, mark: (f: Found, count: number) => setFound({ ...f, count }), clear: () => setFound(undefined) };
}
