// NIGHT-1q: the device's share sheet for shared answers: offered only where it exists, and what each outcome says.
import { afterEach, describe, expect, it } from 'vitest';
import { canShareLink, canShareFile, shareLink, shareFile, shareNote } from '../src/lib/nativeShare.ts';

const g = globalThis as any, real = Object.getOwnPropertyDescriptor(g, 'navigator');
const setNav = (n: any) => Object.defineProperty(g, 'navigator', { value: n, configurable: true });
afterEach(() => { if (real) Object.defineProperty(g, 'navigator', real); else delete g.navigator; });
const file = new File(['{}'], 'answer.json', { type: 'application/json' });

describe('NIGHT-1q native share', () => {
  it('offers the share sheet only where it exists and canShare agrees', () => {
    setNav({}); expect(canShareLink('https://x.test/#/s/a')).toBe(false); expect(canShareFile(file)).toBe(false);
    setNav({ share: async () => {} }); expect(canShareLink('https://x.test/#/s/a')).toBe(true); expect(canShareFile(file)).toBe(false); // files need canShare
    setNav({ share: async () => {}, canShare: (d: any) => !d.files }); expect(canShareLink('u')).toBe(true); expect(canShareFile(file)).toBe(false);
    setNav({ share: async () => {}, canShare: () => true }); expect(canShareFile(file)).toBe(true); expect(canShareFile(undefined)).toBe(false);
    setNav({ share: async () => {}, canShare: () => { throw new Error('x'); } }); expect(canShareLink('u')).toBe(false); expect(canShareFile(file)).toBe(false);
  });
  it('shares the link or file it is given and reports the outcome', async () => {
    const got: any[] = [];
    setNav({ share: async (d: any) => { got.push(d); } });
    expect(await shareLink('https://x.test/#/s/a', 'T')).toBe('shared');
    expect(await shareFile(file, 'T')).toBe('shared');
    expect(got).toEqual([{ title: 'T', url: 'https://x.test/#/s/a' }, { title: 'T', files: [file] }]);
    setNav({ share: async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); } });
    expect(await shareLink('u', 'T')).toBe('cancelled');
    setNav({ share: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } });
    expect(await shareLink('u', 'T')).toBe('failed');
  });
  it('says nothing after a share or a cancel, and what to do after a failure', () => {
    expect(shareNote('shared', 'link')).toBe(''); expect(shareNote('cancelled', 'file')).toBe('');
    expect(shareNote('failed', 'link')).toBe('Could not open the share sheet. Copy the link instead.');
    expect(shareNote('failed', 'file')).toBe('Could not open the share sheet. Save the file instead.');
  });
});
