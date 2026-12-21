// Pins and folders. Stored only inside the encrypted vault (chat index entries + a folder list); r0 never sees them.
import type { ChatIndexItem } from './chats.ts';

export interface Folder { id: string; name: string; /** last add, rename or change of instructions (sync keeps the newer) */ at?: string;
  /** U-folderprompt: instructions every new chat started in this folder begins with */ prompt?: string }
/** A folder from outside this vault (sync, backup). */
export const validFolder = (f: any): f is Folder => typeof f?.id === 'string' && f.id.length <= 100 && typeof f.name === 'string' && f.name.length <= 200 && (f.at === undefined || typeof f.at === 'string') && (f.prompt === undefined || (typeof f.prompt === 'string' && f.prompt.length <= 100_000));
export interface Section { key: string; title: string; folder?: Folder; items: ChatIndexItem[]; collapsed: boolean }

export const MAX_FOLDER_NAME = 40;
export function cleanName(s: string): string { return s.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_NAME); }

/** Pinned first, then one section per folder (alphabetical), then unfiled chats. Newest first inside each. */
export function sections(idx: ChatIndexItem[], folders: Folder[], collapsed: Set<string> = new Set()): Section[] {
  const byNew = (a: ChatIndexItem, b: ChatIndexItem) => b.updatedAt.localeCompare(a.updatedAt);
  const known = new Set(folders.map((f) => f.id));
  const out: Section[] = [];
  const pinned = idx.filter((i) => i.pinned).sort(byNew);
  if (pinned.length) out.push({ key: 'pinned', title: 'Pinned', items: pinned, collapsed: collapsed.has('pinned') });
  for (const f of [...folders].sort((a, b) => a.name.localeCompare(b.name))) {
    const items = idx.filter((i) => !i.pinned && i.folder === f.id).sort(byNew);
    out.push({ key: 'f:' + f.id, title: f.name, folder: f, items, collapsed: collapsed.has('f:' + f.id) });
  }
  const rest = idx.filter((i) => !i.pinned && (!i.folder || !known.has(i.folder))).sort(byNew);
  if (rest.length || !out.length) out.push({ key: 'chats', title: folders.length || pinned.length ? 'Chats' : '', items: rest, collapsed: collapsed.has('chats') });
  return out;
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }); // one for all: making it is slow
/** U-manychats: the heading a chat belongs under in the unfiled list, by calendar days on this device. */
export function dateGroup(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Older';
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / 86400_000; // local calendar day, safe across clock changes
  const ago = day(now) - day(d);
  if (ago <= 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  if (ago <= 7) return 'Previous 7 days';
  if (ago <= 30) return 'Previous 30 days';
  return MONTH.format(d);
}
/** One heading per row that starts a new group, undefined for the others; none at all when every chat is in one group. */
export function dateHeads(items: Pick<ChatIndexItem, 'updatedAt'>[], now = new Date()): (string | undefined)[] {
  const g = items.map((i) => dateGroup(i.updatedAt, now));
  return new Set(g).size < 2 ? g.map(() => undefined) : g.map((x, i) => (x === g[i - 1] ? undefined : x));
}

/** Index entry for a saved chat, keeping the pin and folder the user set on the previous entry. */
export function upsertIndex(idx: ChatIndexItem[], entry: Omit<ChatIndexItem, 'pinned' | 'folder'>): ChatIndexItem[] {
  const prev = idx.find((x) => x.id === entry.id);
  const next: ChatIndexItem = { ...entry };
  if (prev?.pinned) next.pinned = true;
  if (prev?.folder) next.folder = prev.folder;
  return [...idx.filter((x) => x.id !== entry.id), next];
}
