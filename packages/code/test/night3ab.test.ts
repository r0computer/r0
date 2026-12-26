// NIGHT-3ab: UTF-16 text files are read (converted); binary files are named with what they are and their size.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, utf16Text, binaryText } from '../src/tools.ts';

const ws = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3ab-')); return { d, w: new Workspace(d, async () => true) }; };
const le = (t: string, bom = true) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(t, 'utf16le')]);

describe('NIGHT-3ab', () => {
  it('UTF-16 with and without a byte order mark, both byte orders', () => {
    expect(utf16Text(le('héllo\r\nworld'))).toBe('héllo\r\nworld');
    expect(utf16Text(le('plain ascii text here', false))).toBe('plain ascii text here');
    const be = Buffer.from(le('BE text', false)); be.swap16();
    expect(utf16Text(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe('BE text');
    expect(utf16Text(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]))).toBeUndefined();
    expect(utf16Text(Buffer.concat([Buffer.from('first line\n'), Buffer.alloc(5000)]))).toBeUndefined();
  });
  it('read_file shows UTF-16 text converted, with line ranges, and says it will not change it', async () => {
    const { d, w } = ws();
    fs.writeFileSync(path.join(d, 'out.txt'), le('Directory: C:\\\\app\r\n\r\nMode  Name\r\n-a--- app.js\r\n'));
    const r = String(await w.call('read_file', { path: 'out.txt' }));
    expect(r).toMatch(/^\(out\.txt is UTF-16 text, shown converted; r0 code does not change UTF-16 files: convert it to UTF-8 first, or write a new file\)\nDirectory: C:/);
    expect(r).toMatch(/-a--- app\.js/);
    expect(String(await w.call('read_file', { path: 'out.txt', start_line: 3, end_line: 4 }))).toMatch(/\n3: Mode  Name\n4: -a--- app\.js$/);
  });
  it('binary files are named', async () => {
    const { d, w } = ws();
    fs.writeFileSync(path.join(d, 'logo.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), Buffer.alloc(3000)]));
    expect(await w.call('read_file', { path: 'logo.png' })).toBe('logo.png is a PNG image (3 KB), not text: r0 code reads text files only. Nothing was read.');
    expect(binaryText('a.db', Buffer.from('SQLite format 3\0xxxx', 'latin1'), 2 * 1024 * 1024)).toBe('a.db is an SQLite database (2.0 MB), not text: r0 code reads text files only. Nothing was read.');
    expect(binaryText('x.pdf', Buffer.from('%PDF-1.7\n\0'), 500)).toMatch(/is a PDF document \(500 bytes\)/);
    expect(binaryText('x.zip', Buffer.from('PK\x03\x04\0\0', 'latin1'), 2048)).toMatch(/is a ZIP archive/);
    expect(binaryText('x.bin', Buffer.from([1, 2, 0, 4]), 4)).toMatch(/is a binary file \(4 bytes\)/);
  });
});
