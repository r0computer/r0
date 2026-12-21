// U-export: a chat as a Markdown file, made on this device. Pure text; no receipts, keys or credits in it.
import { docsOf, imagesOf } from './msgDocs.ts';
import type { Chat, Msg } from './chats.ts';
import { stripInvisible } from './hiddenText.ts';

const when = (iso: string) => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : iso);
const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const CHECK: Record<string, string> = { verified: 'enclave verified by this device', degraded: 'enclave partly verified by this device', demo: 'demo mode, not private', failed: 'enclave not verified' };

function answer(m: Msg, name: (id?: string) => string, title: string): string {
  const head = `## ${title}${m.model ? `: ${one(name(m.model))}` : ''}\n\n*${when(m.at)}${m.verify ? `, ${CHECK[m.verify.state] ?? one(m.verify.state)}` : ''}*\n`;
  const notes = [
    m.error ? `*No complete answer: ${one(m.error)}*` : '', m.stopped ? '*Stopped before the end.*' : '', m.cut ? '*Ended early at the length limit.*' : '',
    m.search?.queries.length ? `*Searched the web for: ${m.search.queries.map((q) => `"${one(q.sent ?? q.asked)}"${q.cut ? ' (longer; cut)' : ''}`).join(', ')}${m.search.more ? ` and ${m.search.more} more` : ''}*` : '',
    m.search?.sources.length ? `Sources:\n${m.search.sources.map((s) => `- ${one(s.title) || 'Untitled'}: <${s.url}>`).join('\n')}` : '',
  ].filter(Boolean);
  return [head, stripInvisible(m.content).clean, ...notes].filter(Boolean).join('\n\n').replace(/\n{4,}/g, '\n\n\n');
}

export function chatText(c: Chat, name: (id?: string) => string = (x) => x ?? '', now = new Date()): string {
  const out = [`# ${one(c.title)}`, `*Saved from r0 on ${when(now.toISOString())}. This file is not encrypted.*`];
  if (c.persona?.prompt) out.push(`## Instructions\n\n${c.persona.prompt}`);
  if (c.memory?.length) out.push(`## Memory notes sent with this chat\n\n${c.memory.map((x) => `- ${one(x.text)}`).join('\n')}`);
  for (const m of c.messages) {
    if (m.role === 'user') {
      const files = [...docsOf(m).map((d) => `*Attached: ${one(d.name)} (its text is not in this file)*`), ...imagesOf(m).map((i) => `*Attached picture: ${one(i.name)} (not in this file)*`)].filter(Boolean);
      out.push([`## You`, `*${when(m.at)}*`, ...files, m.content].filter(Boolean).join('\n\n'));
    } else {
      out.push(answer(m, name, 'Answer'));
      if (m.alt) out.push(answer(m.alt, name, 'Second answer'));
    }
  }
  return out.join('\n\n') + '\n';
}

/** A file name from the title in any script; characters that file systems refuse are dropped. */
export function chatFileName(title: string): string {
  const t = title.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `${[...t].slice(0, 40).join('').replace(/-+$/, '') || 'chat'}.md`;
}
