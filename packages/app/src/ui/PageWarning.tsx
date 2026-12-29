// Item 112: warning by the message box while something outside r0 has changed this page (lib/pageWatch.ts).
import { useEffect, useState } from 'preact/hooks';
import { pageChanges, onPageChange, describeChanges } from '../lib/pageWatch.ts';
import { DOCS_BASE } from '../../../attest/src/checkDocs.ts';
import { Icon } from './icons.tsx';
import { localTime } from '../lib/localTime.ts';

export function PageWarning() {
  const [st, setSt] = useState(pageChanges());
  const [open, setOpen] = useState(false);
  useEffect(() => { setSt(pageChanges()); return onPageChange(() => setSt(pageChanges())); }, []);
  if (!st.list.length) return null;
  return (
    <div class="chip notice page-watch" role="status">
      <span><Icon name="alert" size={14} /><span>{describeChanges(st.list)}{' '}
        <button class="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>{' · '}
        <a href={`${DOCS_BASE}security.html#browser-extensions`} target="_blank" rel="noopener">What to do</a>
        {open && <ul class="small page-watch-list">{st.list.map((c) => <li key={c.kind + c.what}>{c.what} <span class="muted">({localTime(c.at)})</span></li>)}</ul>}
        {open && <span class="small muted">A web page cannot see an extension that only reads it. Use a browser profile with no extensions, a private window or the command line for sensitive chats.</span>}
      </span></span>
    </div>
  );
}
