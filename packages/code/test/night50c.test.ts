import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runCli } from '../src/cli.ts';
import type { ModelClient } from '../src/agent.ts';
import { Workspace, sameForm } from '../src/tools.ts';
import { shown, allowAnswer, saidYes } from '../src/cli.ts';
const call = (name: string, args: unknown) => ({ id: 'c' + Math.random(), type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
import { safe } from '../src/proof.ts';
import { visible } from '../src/visible.ts';
import { diffLines } from '../src/diff.ts';

describe('NIGHT-50c characters that print as nothing are shown in what the user allows', () => {
  it('a zero-width space in a change is visible in the diff', () => {
    const d = shown(diffLines('if (user == "admin") ok()\n', 'if (user == "adm\u200bin") ok()\n'));
    expect(d).toContain('+if (user == "adm\\u200bin") ok()');
  });
  it('soft hyphen, word joiner, BOM, line separators, fillers and tag characters', () => {
    expect(shown('pass\u00adword')).toBe('pass\\xadword');
    expect(shown('a\u2060b\ufeffc')).toBe('a\\u2060b\\ufeffc');
    expect(shown('a\u2028b\u2029c')).toBe('a\\u2028b\\u2029c');
    expect(shown('a\u3164b\u115fc')).toBe('a\\u3164b\\u115fc');
    expect(shown('ok\u{E0049}\u{E0047}')).toBe('ok\\u{e0049}\\u{e0047}');
    expect(shown('a\u{E0101}b')).toBe('a\\u{e0101}b');
    expect(safe('measurement\u200b')).toBe('measurement\\u200b');
  });
  it('joiners and selectors stay where a script or an emoji needs them', () => {
    for (const s of ['می\u200cخواهم', 'क्\u200dष', '👨\u200d👩\u200d👧', '❤\ufe0f\u200d🔥', '1\ufe0f\u20e3', '☺\ufe0f', '葛\u{E0100}', 'ᠠ\u180b', '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', 'é', 'e\u0301', '日本語　テキスト'])
      expect(visible(s)).toBe(s);
  });
  it('but not between ASCII letters, at the ends or in runs', () => {
    expect(visible('a\u200cb')).toBe('a\\u200cb');
    expect(visible('a\u200db')).toBe('a\\u200db');
    expect(visible('\u200dمی')).toBe('\\u200dمی');
    expect(visible('می\u200c\u200cخ')).toBe('می\\u200c\\u200cخ');
    expect(visible('a\ufe0f')).toBe('a\\ufe0f');
    expect(visible('x\u{E0100}')).toBe('x\\u{e0100}');
    expect(visible('🏴\u{E0067}\u{E0062}')).toBe('🏴\\u{e0067}\\u{e0062}');
  });
  it('in a command every space that is not the plain space is shown, in text it stays', () => {
    expect(shown('rm -rf build\u00a0/', true)).toBe('rm -rf build\\xa0/');
    expect(shown('echo a\u3000b', true)).toBe('echo a\\u3000b');
    expect(shown('a\u00a0b')).toBe('a\u00a0b');
  });
  it('a full-width y from an input method counts as yes, nothing else new does', () => {
    expect(allowAnswer('ｙ')).toBe('yes');
    expect(allowAnswer('ＹＥＳ')).toBe('yes');
    expect(allowAnswer('ｎ')).toBe('no');
    expect(allowAnswer('はい')).toBe('note');
    expect(saidYes('ｙ')).toBe(true);
    expect(saidYes(' y ')).toBe(true);
    expect(saidYes('yy')).toBe(false);
    expect(saidYes(undefined)).toBe(false);
  });
  it('in a Japanese terminal: a file named 設定.txt, an edit that slips in a zero-width space, allowed with ｙ', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n50c-')), f = path.join(d, '設定.txt');
    fs.writeFileSync(f, 'ユーザー = "admin"\n');
    const replies: any[] = [{ content: null, tool_calls: [call('edit_file', { path: '設定.txt', old_text: '"admin"', new_text: '"adm\u200bin"' })] }, { content: '変更しました。', verification: { state: 'verified', provider: 'tinfoil' }, credits: 1 }];
    const m: ModelClient = { async complete() { return replies.shift() ?? { content: 'done' }; } } as any;
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const old = process.env.LANG; process.env.LANG = 'ja_JP.UTF-8';
    try {
      const run = runCli({ root: d, client: m, input, output });
      input.write('管理者の名前を直して\n');
      for (let i = 0; i < 40 && !text.includes('Allow?'); i++) await new Promise((ok) => setTimeout(ok, 25));
      input.write('ｙ\n');
      for (let i = 0; i < 40 && !text.includes('変更しました'); i++) await new Promise((ok) => setTimeout(ok, 25));
      input.write('/quit\n');
      await run;
    } finally { process.env.LANG = old; }
    expect(text).toContain('設定.txt');
    expect(text).toContain('+ユーザー = "adm\\u200bin"');
    expect(text).not.toContain('\u200b');
    expect(fs.readFileSync(f, 'utf8')).toBe('ユーザー = "adm\u200bin"\n');
  });
  it('a name stored decomposed (e + accent, as macOS keeps it) is found when the model sends the composed form', async () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r0n50c-'))), nfd = 're\u0301sume\u0301', nfc = 'r\u00e9sum\u00e9';
    fs.mkdirSync(path.join(d, nfd)); fs.writeFileSync(path.join(d, nfd, `${nfd}.md`), 'hello');
    const ws = new Workspace(d, async () => true);
    expect(await ws.call('read_file', { path: `${nfc}/${nfc}.md` })).toContain('hello');
    expect(sameForm(path.join(d, nfc, 'new.md'))).toBe(path.join(d, nfd, 'new.md'));
    expect(sameForm(path.join(d, 'other.md'))).toBeUndefined();
    // both forms on disk: each name means itself, nothing is guessed
    fs.writeFileSync(path.join(d, `${nfc}.txt`), 'c'); fs.writeFileSync(path.join(d, `${nfd}.txt`), 'd');
    expect(sameForm(path.join(d, `${nfc}.txt`))).toBeUndefined();
    expect(ws.resolve(`${nfd}.txt`)).toBe(path.join(d, `${nfd}.txt`));
  });
});
