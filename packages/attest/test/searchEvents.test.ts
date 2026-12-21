import { describe, it, expect } from 'vitest';
import { SearchReader } from '../src/searchEvents.ts';

const mark = (o: object) => `\n<tinfoil-event>${JSON.stringify({ type: 'tinfoil.web_search_call', item_id: 'w1', ...o })}</tinfoil-event>\n`;
const action = { type: 'search', query: 'jane@example.org hiking' };
const full = 'Before.' + mark({ status: 'in_progress', action }) + mark({ status: 'completed', action, sources: [{ url: 'https://a.example/x', title: ' A\npage ' }, { url: 'javascript:alert(1)', title: 'bad' }], pii: { masked: true, redacted_query: 'hiking', redactions: [] } }) + 'After < b and <tin foil.';

describe('U-websearch: search records inside the answer', () => {
  it('takes markers out and keeps the text, wherever the pieces are cut', () => {
    for (let cut = 0; cut <= full.length; cut++) {
      const r = new SearchReader();
      const text = r.push(full.slice(0, cut)) + r.push(full.slice(cut)) + r.push('', true);
      expect(text, `cut at ${cut}`).toBe('Before.After < b and <tin foil.');
      expect(r.use()).toEqual({ queries: [{ asked: action.query, sent: 'hiking', ok: true }], sources: [{ url: 'https://a.example/x', title: 'A page' }] });
    }
    const r = new SearchReader(); // one character at a time
    expect([...full].map((c) => r.push(c)).join('') + r.push('', true)).toBe('Before.After < b and <tin foil.');
  });
  it('a marker that never ends stays text; broken or foreign ones are dropped; a failed search says so', () => {
    const a = new SearchReader();
    expect(a.push('x\n<tinfoil-event>{"type"') + a.push('', true)).toBe('x\n<tinfoil-event>{"type"');
    const b = new SearchReader();
    expect(b.push('x<tinfoil-event>not json</tinfoil-event>y<tinfoil-event>{"type":"other"}</tinfoil-event>z', true)).toBe('xyz');
    expect(b.use()).toEqual({ queries: [], sources: [] });
    const c = new SearchReader();
    c.push(mark({ status: 'failed', action, error: { code: 'pii_check_unavailable' } }), true);
    expect(c.use().queries).toEqual([{ asked: action.query, ok: false }]);
  });
  it('limits what a hostile stream can store', () => {
    const r = new SearchReader();
    for (let i = 0; i < 100; i++) r.push(mark({ item_id: `w${i}`, status: 'completed', action: { type: 'search', query: 'q'.repeat(5000) }, sources: [{ url: `https://s${i}.example/`, title: 't'.repeat(5000) }] }));
    const u = r.use();
    expect(u.queries).toHaveLength(50); expect(u.sources).toHaveLength(30);
    expect(u.queries[0]).toEqual({ asked: 'q'.repeat(5000), ok: true }); expect(u.queries[49].cut).toBe(true); expect(JSON.stringify(u.queries).length).toBeLessThan(130_000); expect(u.sources[0].title).toHaveLength(200);
  });
  it('the words that left are kept whole, or the record says that they are not', () => {
    const ev = (id: string, q: string, red?: string) => `<tinfoil-event>${JSON.stringify({ type: 'tinfoil.web_search_call', item_id: id, status: 'completed', action: { type: 'search', query: q }, ...(red !== undefined ? { pii: { redacted_query: red } } : {}) })}</tinfoil-event>`;
    const r = new SearchReader(), long = 'word '.repeat(150) + 'PRIVATE END', huge = 'x'.repeat(10_001);
    r.push(ev('a', long, long) + ev('b', huge), true);
    expect(r.use().queries[0]).toEqual({ asked: long, sent: long, ok: true });
    expect(r.use().queries[1].cut).toBe(true); expect(r.use().more).toBeUndefined();
    const m = new SearchReader(); m.push(Array.from({ length: 60 }, (_, i) => ev(`q${i}`, 'w')).join('') + ev('q59', 'w'), true);
    expect(m.use().queries).toHaveLength(50); expect(m.use().more).toBe(10);
  });
});
