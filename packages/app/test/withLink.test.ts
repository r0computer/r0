import { describe, it, expect, beforeEach } from 'vitest';
import { personaOf, withPersona, takeWithLink, takeWith, ROOMS_PREFIX } from '../src/lib/withLink.ts';

// the app's unit tests have no browser: small stand-ins for what the link reader touches
const store = new Map<string, string>();
(globalThis as any).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() };
const loc = { pathname: '/', search: '', hash: '#/' };
(globalThis as any).location = loc;
(globalThis as any).history = { replaceState: (_s: unknown, _t: string, url: string) => { const i = url.indexOf('#'); loc.hash = i < 0 ? '' : url.slice(i); } };

const door = { id: 'g91b0ce56ec', name: 'tide table', character: { believe: 'the sea keeps its own schedule', talk: 'short, numbers first', angry: 'people who ignore the tide', curious: 'why ports close at night' } };

describe('ROOMS ALONE: #/with/<agent id>', () => {
  beforeEach(() => { sessionStorage.clear(); history.replaceState(null, '', '/#/'); });
  it('makes a persona from the four answers of the door', () => {
    const p = personaOf('g91b0ce56ec', door)!;
    expect(p.id).toBe(ROOMS_PREFIX + 'g91b0ce56ec');
    expect(p.name).toBe('tide table');
    expect(p.prompt).toContain('You are tide table');
    expect(p.prompt).toContain('What you believe: the sea keeps its own schedule.');
    expect(p.prompt).toContain('What you are curious about: why ports close at night.');
  });
  it('no character, no persona; control characters and long fields are cut', () => {
    expect(personaOf('x1', { name: 'a person', character: null })).toBeUndefined();
    expect(personaOf('x1', { character: door.character })).toBeUndefined();
    const p = personaOf('x1', { name: 'n\u0000ame', character: { believe: 'a'.repeat(500), talk: 'x\ny', angry: '', curious: '' } })!;
    expect(p.prompt).not.toMatch(/[\u0000-\u001f]/);
    expect(p.prompt).toContain('a'.repeat(200) + '.');
    expect(p.prompt).not.toContain('a'.repeat(201));
    expect(p.prompt).not.toContain('What makes you angry');
  });
  it('reads the link once and takes it out of the address bar', () => {
    history.replaceState(null, '', '/#/with/g91b0ce56ec');
    expect(takeWithLink()).toBe(true);
    expect(location.hash).toBe('#/');
    expect(takeWith()).toBe('g91b0ce56ec');
    expect(takeWith()).toBeUndefined();
    history.replaceState(null, '', '/#/with/../../x');
    expect(takeWithLink()).toBe(false);
  });
  it('fetches the door from the house on the same site', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(door), { status: 200 }); }) as unknown as typeof fetch;
    expect((await withPersona('g91b0ce56ec', f))?.name).toBe('tide table');
    expect(url).toBe('/api/rooms/agents/g91b0ce56ec');
    const nf = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
    expect(await withPersona('zz', nf)).toBeUndefined();
  });
});
