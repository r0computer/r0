// Item 128: the confirmation shown before a link from an answer opens.
import { useEffect, useState } from 'preact/hooks';
import { Fragment } from 'preact';
import { Sheet } from './Sheet.tsx';
import { describeLink, linkTexts, onLinkRequest, visible } from '../lib/linkCheck.ts';
import { copyChat } from './md.tsx';

export function LinkSheet() {
  const [href, setHref] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => onLinkRequest((h) => { setHref(h); setCopied(false); }), []);
  if (!href) return null;
  const v = describeLink(href, linkTexts());
  const close = () => setHref(undefined);
  if (!v) return null;
  const open = () => { window.open(v.href, '_blank', 'noopener,noreferrer'); close(); };
  return (
    <Sheet title="Open this link?" onClose={close}>
      <div class="link-check">
        {v.scheme === 'mailto'
          ? <p>This starts an e-mail to <strong class="mono">{v.to}</strong>.</p>
          : <p>This opens <strong class="mono">{visible(v.hostView?.idn ? v.hostView.unicode + (v.host.slice(v.hostView.ascii.length) || '') : v.host)}</strong>{v.hostView?.idn ? <> (sent as <span class="mono">{v.host}</span>)</> : null}{v.scheme === 'http' ? ' without encryption (http)' : ''}, a site outside r0. The model wrote this link; r0 does not check where it leads.</p>}
        {v.hostView?.lookalike && <p class="callout" role="alert">The site name may be a lookalike: {v.hostView.lookalike}. It may not be the site whose name it resembles.</p>}
        {v.level === 'strong' && (
          <p class="callout" role="alert">This link carries words or numbers from this conversation: <span class="mono">{v.carried.join(', ')}</span>. Opening it sends them to {v.scheme === 'mailto' ? 'that address' : v.host}. A document or web text in the chat may have asked the model to write such a link.</p>
        )}
        {v.level === 'weak' && <p class="small">The link mentions a word from this chat (<span class="mono">{v.carried[0]}</span>), which is often just the topic.</p>}
        {v.invisible && <p class="callout" role="alert">This link holds invisible characters (shown below as [hidden: …] or \u{'{'}…{'}'}). They can carry text you do not see to the site.</p>}
        {v.userinfo && <p class="callout" role="alert">The link holds a user name or password (<span class="mono">{visible(v.userinfo)}</span>) that the site can receive.</p>}
        {(v.path && v.path !== '/') || v.query.length || v.fragment ? (
          <dl class="link-parts">
            {v.path && v.path !== '/' && <><dt>Path</dt><dd class="mono">{visible(v.path)}</dd></>}
            {v.query.map(([k, val], i) => <Fragment key={i}><dt>{visible(k) || '(value)'}</dt><dd class="mono">{visible(val)}</dd></Fragment>)}
            {v.fragment && <><dt>After #</dt><dd class="mono">{visible(v.fragment)}</dd></>}
          </dl>
        ) : <p class="small muted">The link carries nothing after the site name.</p>}
        <p class="small muted">Words (5 letters or more) and numbers from your messages, documents and persona are found only when written plainly; short words and encoded text are not recognised. Opening the link also shows that site your IP address.</p>
        <div class="row">
          <button class="btn" onClick={open}>Open</button>
          <button class="btn ghost" onClick={async () => setCopied(await copyChat(v.href))}>{copied ? 'Copied' : 'Copy link'}</button>
          <button class="btn ghost" onClick={close}>Cancel</button>
        </div>
      </div>
    </Sheet>
  );
}
