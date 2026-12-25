// NIGHT-1m: Copy in browsers without the clipboard API or where it refuses (in-app browsers): the older way, then a note.
import { describe, it, expect, afterEach } from 'vitest';
import { writeClip, legacyCopy, onCopyFailed, browserClipEnv, COPY_BLOCKED } from '../src/lib/clipboard.ts';

const g = globalThis as any;
const saved = { nav: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), doc: g.document };
function setNav(clipboard: unknown) { Object.defineProperty(globalThis, 'navigator', { value: { clipboard }, configurable: true, writable: true }); }
function fakeDoc(copyOk: boolean | 'throw') {
  const copied: string[] = []; const nodes: any[] = [];
  const doc: any = {
    activeElement: null,
    body: { appendChild: (n: any) => { nodes.push(n); n.parent = true; } },
    createElement: () => {
      const n: any = { value: '', style: {}, attrs: {} as Record<string, string>, selected: false };
      n.setAttribute = (k: string, v: string) => { n.attrs[k] = v; };
      n.select = () => { n.selected = true; }; n.setSelectionRange = () => {};
      n.remove = () => { n.parent = false; };
      return n;
    },
    execCommand: (c: string) => {
      if (copyOk === 'throw') throw new Error('no');
      const sel = nodes.find((n) => n.parent && n.selected);
      if (c === 'copy' && copyOk && sel) { copied.push(sel.value); return true; }
      return false;
    },
  };
  g.document = doc;
  return { copied, nodes };
}
afterEach(() => {
  if (saved.nav) Object.defineProperty(globalThis, 'navigator', saved.nav); else delete g.navigator;
  g.document = saved.doc;
});

describe('NIGHT-1m copy fallback', () => {
  it('clipboard API works: used, no fallback', async () => {
    const got: string[] = []; const d = fakeDoc(true);
    setNav({ writeText: async (t: string) => { got.push(t); } });
    await writeClip('hi');
    expect(got).toEqual(['hi']); expect(d.copied).toEqual([]);
  });
  it('no clipboard API: the older way copies, and leaves nothing in the page', async () => {
    const d = fakeDoc(true); setNav(undefined);
    await writeClip('answer text');
    expect(d.copied).toEqual(['answer text']);
    expect(d.nodes.every((n) => !n.parent)).toBe(true);
    expect(d.nodes[0].attrs.readonly).toBe('');
  });
  it('clipboard API refuses: the older way copies', async () => {
    const d = fakeDoc(true); setNav({ writeText: async () => { throw new Error('NotAllowedError'); } });
    await writeClip('x');
    expect(d.copied).toEqual(['x']);
  });
  it('both fail: throws and tells the app once', async () => {
    fakeDoc(false); setNav({ writeText: async () => { throw new Error('NotAllowedError'); } });
    let n = 0; const off = onCopyFailed(() => n++);
    await expect(writeClip('x')).rejects.toThrow();
    off();
    await expect(writeClip('x')).rejects.toThrow();
    expect(n).toBe(1);
    expect(COPY_BLOCKED).toMatch(/Press and hold/);
    expect(COPY_BLOCKED).not.toMatch(/browser's|private/i);
  });
  it('execCommand throwing counts as a failure; no document at all too', async () => {
    fakeDoc('throw'); expect(legacyCopy('x')).toBe(false);
    g.document = undefined; expect(legacyCopy('x')).toBe(false);
  });
  it('the timed clear never uses the older way and never shows the note', async () => {
    const d = fakeDoc(true); setNav(undefined);
    let n = 0; const off = onCopyFailed(() => n++);
    await expect(browserClipEnv().write('')).rejects.toThrow();
    off();
    expect(n).toBe(0); expect(d.copied).toEqual([]);
  });
});
