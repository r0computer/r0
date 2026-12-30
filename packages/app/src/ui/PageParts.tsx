// APP-rest (owner, 30 December): the pages behind the menu (How it works, Verify a receipt, Verify this app, Status)
// show at first sight only what somebody came for; today's words stand one tap deeper, word for word, in a sheet
// opened from a row. The addresses stay (#/how, #/verify, #/integrity, #/status); a link can also open one row
// directly with a second part, e.g. #/integrity/keylog (the key log feed links there).
import { useLayoutEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Sheet } from './Sheet.tsx';
import { Rows, type SRow } from './Rows.tsx';

/** The row named by the address (#/<page>/<row>), if it is one of `ids`. */
export function rowFromHash(page: string, ids: string[]): string {
  const m = new RegExp(`^#/${page}/([a-z0-9-]+)`).exec(location.hash);
  return m && ids.includes(m[1]) ? m[1] : '';
}

/** Which row's sheet is open. Starts from the address and follows it when a link changes it while the page is open.
 *  The address then goes back to the page itself (#/<page>): on a touch screen a sheet adds a history entry and steps
 *  back when it closes, which would land on #/<page>/<row> again and open the row again. A reload shows the page. */
export function usePageRow(page: string, ids: string[]): [string, (id: string) => void] {
  const [open, setOpen] = useState(() => rowFromHash(page, ids));
  // a layout effect: it runs before the sheet's own history entry is added (that waits for a timer), so the entry under
  // it already has the page's address
  useLayoutEffect(() => {
    const f = () => { const r = rowFromHash(page, ids); if (r) { setOpen(r); history.replaceState(history.state, '', `#/${page}`); } };
    f(); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f);
  }, [page]);
  return [open, setOpen];
}

/** The rows of a page and the sheet of the open one. `pages` gives each row's title and today's words. */
export function PageRows({ rows, pages, open, setOpen }: { rows: SRow[]; pages: Record<string, { title: string; body: () => ComponentChildren }>; open: string; setOpen: (id: string) => void }) {
  const p = open ? pages[open] : undefined;
  return <>
    <div class="page-rows"><Rows rows={rows} open={setOpen} /></div>
    {p && <Sheet title={p.title} onClose={() => setOpen('')}><div class="page-sheet">{p.body()}</div></Sheet>}
  </>;
}

/** The line people know from the chat: you read it, r0 can't, the machine reads it. Not a button here. */
export function PageLine({ them = 'the machine' }: { them?: string }) {
  return (
    <div class="bigline k-ok page-line">
      <div class="line-btn" role="img" aria-label={`You read it. r0 can't. ${them.replace(/^./, (x) => x.toUpperCase())} reads it.`}>
        <span class="line-track" aria-hidden="true"><span class="rail" /><span class="dot you" /><span class="dot them" /></span>
        <span class="line-cols" aria-hidden="true">
          <span><strong>you</strong><span>read it</span></span>
          <span><strong>r0</strong><span>can’t</span></span>
          <span><strong>{them}</strong><span>reads it</span></span>
        </span>
      </div>
    </div>
  );
}
