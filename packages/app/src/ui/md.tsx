// Renders model output from the markdown AST (lib/markdown.ts) as VNodes. Never uses innerHTML, so an answer cannot
// inject markup. Links open in a new tab without a referrer; images are shown as links and never loaded.
import { useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { parseMarkdown, type Block, type Inline } from '../lib/markdown.ts';
import { highlight, langOf } from '../lib/highlight.ts';
import { Icon } from './icons.tsx';
import { Formula } from './Math.tsx';
import { copyChatText, COPY_NOTE, writeClip } from '../lib/clipboard.ts';
import { askToOpen } from '../lib/linkCheck.ts';
import { blockDir, blocksDir, inlineDir } from '../lib/bidi.ts';

export async function copyText(text: string): Promise<boolean> {
  try { await writeClip(text); return true; } catch { return false; }
}
/** Chat content (answers, code): may be cleared later when the user asked for it (Settings). */
export const copyChat = copyChatText;

function Inl({ n }: { n: Inline[] }): any {
  return n.map((x, i) => {
    switch (x.t) {
      case 'text': return x.v;
      case 'br': return <br key={i} />;
      case 'math': return <Formula key={i} tex={x.v} src={x.src} display={x.display} />;
      case 'code': return <code key={i} class={/\S{33}/.test(x.v) ? 'long' : undefined}>{x.v}</code>;
      case 'strong': return <strong key={i}><Inl n={x.c} /></strong>;
      case 'em': return <em key={i}><Inl n={x.c} /></em>;
      case 'del': return <del key={i}><Inl n={x.c} /></del>;
      case 'sub': return <sub key={i}><Inl n={x.c} /></sub>;
      case 'sup': return <sup key={i}><Inl n={x.c} /></sup>;
      // Item 128: a click asks first (LinkSheet); the href stays so the address can be read and copied.
      case 'link': return <a key={i} href={x.href} target="_blank" rel="noopener noreferrer nofollow" title={x.href} class={x.c[0]?.t === 'text' && /\S{33}/.test(x.c[0].v) ? 'long' : undefined}
        onClick={(e) => { e.preventDefault(); askToOpen(x.href); }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); askToOpen(x.href); } }}><Inl n={x.c} /></a>;
    }
  });
}

export function CodeBlock({ code, lang, open }: { code: string; lang: string; open?: boolean }) {
  const [copied, setCopied] = useState(false);
  const toks = useMemo(() => highlight(code, lang), [code, lang]);
  const label = lang || 'text';
  return (
    <div class="codeblock" dir="ltr">
      <div class="code-head">
        <span class="mono">{label}{open ? ' · writing…' : ''}</span>
        <button class="code-copy" onClick={async () => { if (await copyChat(code)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }} aria-label={lang ? `Copy ${lang} code` : 'Copy code'} title={COPY_NOTE}>
          <Icon name={copied ? 'check' : 'copy'} size={13} />{copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre tabIndex={0} aria-label={lang ? `${lang} code` : 'Code'}><code class={langOf(lang) ? `lang-${langOf(lang)}` : ''}>{toks.map((t, i) => (t.k ? <span key={i} class={`tk-${t.k}`}>{t.v}</span> : t.v))}</code></pre>
    </div>
  );
}

function Blk({ b, tight }: { b: Block; tight?: boolean }): any {
  switch (b.t) {
    case 'p': return tight ? <Inl n={b.c} /> : <p dir={inlineDir(b.c)}><Inl n={b.c} /></p>;
    case 'h': { const H = `h${Math.min(6, b.level + 2)}` as any; return <H class="mdh" dir={inlineDir(b.c)}><Inl n={b.c} /></H>; } // h3..h6 inside a message
    case 'code': return <CodeBlock code={b.v} lang={b.lang} open={b.open} />;
    case 'quote': return <blockquote dir={blocksDir(b.c)}><Blocks bs={b.c} /></blockquote>;
    case 'hr': return <hr />;
    case 'math': return <Formula tex={b.v} src={b.src} display />;
    case 'list': {
      const tightList = b.items.every((it) => it.length <= 1);
      const items = b.items.map((it, i) => {
        const done = b.tasks?.[i];
        return <li key={i} dir={blocksDir(it)} class={done === undefined ? undefined : 'task'}>{done !== undefined && <span class="task-box" role="img" aria-label={done ? 'Done:' : 'To do:'}>{done && <Icon name="check" size={11} />}</span>}<Blocks bs={it} tight={tightList} /></li>;
      });
      const dir = blockDir(b); // the list's side (markers, indent) follows its first item with letters
      return b.ordered ? <ol dir={dir} start={b.start !== 1 ? b.start : undefined}>{items}</ol> : <ul dir={dir}>{items}</ul>;
    }
    case 'table': return (
      <div class="table-wrap" tabIndex={0} dir={blockDir(b)}>
        <table>
          <thead><tr>{b.head.map((c, i) => <th key={i} dir={inlineDir(c)} style={b.align[i] ? { textAlign: b.align[i] } : undefined}><Inl n={c} /></th>)}</tr></thead>
          <tbody>{b.rows.map((r, j) => <tr key={j}>{b.head.map((_, i) => <td key={i} dir={r[i] ? inlineDir(r[i]) : undefined} style={b.align[i] ? { textAlign: b.align[i] } : undefined}>{r[i] ? <Inl n={r[i]} /> : null}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
}

function Blocks({ bs, tight }: { bs: Block[]; tight?: boolean }): any {
  return bs.map((b, i) => <Blk key={i} b={b} tight={tight && b.t === 'p'} />);
}

/** U-longchat: a finished message is parsed once, not on every key press; while an answer is written, blocks that did
 *  not change keep their VNode, which Preact then skips. So only the block being written is drawn again. */
export function Markdown({ text, children }: { text: string; children?: ComponentChildren }) {
  const drawn = useRef<{ key: string; node: any }[]>([]);
  const body = useMemo(() => {
    drawn.current = parseMarkdown(text).map((b, i) => {
      const key = JSON.stringify(b), before = drawn.current[i];
      return before?.key === key ? before : { key, node: <Blk key={i} b={b} /> };
    });
    return drawn.current.map((x) => x.node);
  }, [text]);
  return <div class="md">{body}{children}</div>;
}
