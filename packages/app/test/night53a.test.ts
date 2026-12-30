import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as backup from '../src/lib/backup.ts';

// NIGHT-53a: a passphrase typed with Show on (a text field) gets the phone keyboard's changes: a capital first letter,
// curly quotes, long dashes, the space after a word suggestion. The restore field hides the text, so the same keys
// give the plain form and the backup did not open ('Wrong passphrase').
const FAST = { N: 2 ** 14, r: 8, p: 1 };
const data: backup.BackupData = { exportedAt: '2026-12-29T00:00:00Z', chats: [], index: [], folders: [], personas: [] };
const sealed = async (p: string) => JSON.stringify(await backup.seal(data, p, { kdf: FAST }));

describe('NIGHT-53a: a backup passphrase as a phone may have written it', () => {
  it('opens a file saved with a capital first letter when typed in small letters', async () => {
    const r = await backup.openFile(await sealed('Correct horse battery'), 'correct horse battery');
    expect(r.data.chats).toEqual([]);
    expect(r.form).toBe('a capital first letter');
  });
  it('opens a file saved with smart punctuation (curly apostrophe, long dash) when typed plain', async () => {
    const r = await backup.openFile(await sealed('Don\u2019t \u2014 forget the dog'), "don't -- forget the dog");
    expect(r.form).toMatch(/capital first letter and curly quotes/);
  });
  it('opens a file saved plain when the passphrase comes back curly from a notes app', async () => {
    const r = await backup.openFile(await sealed("it's my dog's name"), 'it\u2019s my dog\u2019s name');
    expect(r.form).toBe('straight quotes and dashes');
  });
  it('opens a file saved with the space a word suggestion adds', async () => {
    const r = await backup.openFile(await sealed('Correct horse battery '), 'correct horse battery');
    expect(r.form).toMatch(/space at the end/);
  });
  it('the passphrase as typed comes first and says nothing; a wrong one still fails, naming what was tried', async () => {
    const f = await sealed('correct horse battery');
    expect((await backup.openFile(f, 'correct horse battery')).form).toBeUndefined();
    await expect(backup.openFile(f, 'correct horse batterz')).rejects.toThrow(/Wrong passphrase.*capital first letter/);
  });
  it('tries at most 6 other forms, never the same one twice', () => {
    const forms = backup.phoneForms("don't -- 'quote' \"x\" ");
    expect(forms.length).toBeLessThanOrEqual(6);
    expect(new Set(forms.map(([f]) => f)).size).toBe(forms.length);
    expect(backup.phoneForms('2345-abcd').map(([f]) => f)).toContain('2345-abcd ');
  });
  it('the passphrase and code fields turn off the keyboard changes and take Return', () => {
    const read = (f: string) => readFileSync(new URL('../src/ui/' + f, import.meta.url), 'utf8');
    const line = (src: string, id: string) => src.split('\n').find((l) => l.includes(`id="${id}"`)) ?? '';
    for (const [f, id] of [['Backup.tsx', 'bk-pass'], ['Backup.tsx', 'bk-open'], ['Credits.tsx', 'credit-code'], ['Settings.tsx', 'sync-code'], ['Account.tsx', 'import-key'], ['ShieldPanel.tsx', 'sh-inv-code']] as const) {
      const l = line(read(f), id);
      expect(l, id).toContain('{...CODE_FIELD}');
      expect(l, id).toMatch(/enterkeyhint=/);
      if (id !== 'sh-inv-code') expect(l, id).toMatch(/e\.key === 'Enter'/); // the invite field is in a form
    }
  });
});

describe('NIGHT-53a: autocorrect reaches WebKit', () => {
  it('no field passes autocorrect as a lowercase key (Preact drops it on WebKit, or sets a boolean on Chromium)', async () => {
    const { readdirSync } = await import('node:fs');
    const dir = new URL('../src/', import.meta.url);
    const files = ['lib/typing.ts', ...readdirSync(new URL('ui/', dir)).filter((f) => f.endsWith('.tsx')).map((f) => 'ui/' + f)];
    const bad = files.filter((f) => /\bautocorrect\s*[:=]/.test(readFileSync(new URL(f, dir), 'utf8').replace(/\/\/.*$/gm, '')));
    expect(bad).toEqual([]);
  });
});
