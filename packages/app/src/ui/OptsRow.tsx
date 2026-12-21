// The row of pills under the message box. When some do not fit, an arrow at the edge shows that there are more.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';

export function OptsRow({ children }: { children: ComponentChildren }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const look = () => { const r = row.current; if (r) setMore(r.scrollWidth - r.clientWidth - r.scrollLeft > 8); };
  useEffect(look); // the pills change with the chat and the model
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !row.current) return;
    const o = new ResizeObserver(look); o.observe(row.current);
    return () => o.disconnect();
  }, []);
  const go = () => { const r = row.current; r?.scrollBy({ left: r.clientWidth * 0.7, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  return (
    <div class="opts-wrap">
      <div ref={row} class="row small muted ttl opts-row" role="group" aria-label="Chat options" onScroll={look}>{children}</div>
      {/* Not a Tab stop: with a keyboard every pill is reached directly and scrolls into view. */}
      {more && <button type="button" class="opts-more" tabIndex={-1} aria-label="Show more chat options" onClick={go}><Icon name="next" size={14} /></button>}
    </div>
  );
}
