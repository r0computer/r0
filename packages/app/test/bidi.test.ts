// U-rtl: each block of an answer reads in the direction of its first strong letter; code and formulas never decide.
import { describe, expect, it } from 'vitest';
import { blockDir, blocksDir, dirOf } from '../src/lib/bidi.ts';
import { parseMarkdown } from '../src/lib/markdown.ts';

const dirs = (md: string) => parseMarkdown(md).map(blockDir);

describe('dirOf', () => {
  it('finds the first strong letter of every right-to-left script r0 users write in', () => {
    expect(dirOf('مرحبا بالعالم')).toBe('rtl'); // Arabic
    expect(dirOf('שלום עולם')).toBe('rtl'); // Hebrew
    expect(dirOf('سلام دنیا')).toBe('rtl'); // Persian
    expect(dirOf('ہیلو')).toBe('rtl'); // Urdu
    expect(dirOf('ܫܠܡܐ')).toBe('rtl'); // Syriac
    expect(dirOf('ދިވެހި')).toBe('rtl'); // Thaana
    expect(dirOf('ߒߞߏ')).toBe('rtl'); // N'Ko
    expect(dirOf('𞤀𞤣𞤤𞤢𞤥')).toBe('rtl'); // Adlam (outside the BMP)
    expect(dirOf('ﻣﺮﺣﺒﺎ')).toBe('rtl'); // Arabic presentation forms
  });
  it('reads left-to-right scripts as ltr', () => {
    for (const s of ['Hello', 'Привет', 'Γειά', '你好', 'こんにちは', '안녕', 'नमस्ते', 'สวัสดี', 'Ünïcödé']) expect(dirOf(s), s).toBe('ltr');
  });
  it('lets digits, punctuation, emoji and spaces pass to the first letter', () => {
    expect(dirOf('  1. (2024) — 😀 مرحبا Hello')).toBe('rtl');
    expect(dirOf('42, "Hello" مرحبا')).toBe('ltr');
    expect(dirOf('123 + 456 = 579 ?!')).toBeUndefined();
    expect(dirOf('')).toBeUndefined();
  });
  it('is stable across calls (global regex state)', () => {
    for (let i = 0; i < 3; i++) { expect(dirOf('abc')).toBe('ltr'); expect(dirOf('אבג')).toBe('rtl'); }
  });
});

describe('blockDir on answers', () => {
  it('decides per paragraph and heading', () => {
    expect(dirs('## عنوان\n\nمرحبا، كيف حالك؟\n\nThe second paragraph is English.\n\n12345')).toEqual(['rtl', 'rtl', 'ltr', undefined]);
  });
  it('skips inline code and formulas at the start of a paragraph', () => {
    expect(dirs('`npm install` ثم شغّل البرنامج')).toEqual(['rtl']);
    expect(dirs('$x^2 + y$ هي المعادلة')).toEqual(['rtl']);
    expect(dirs('**`code`** [רשימה](https://example.com) here')).toEqual(['rtl']);
  });
  it('code blocks, rules and display formulas have no direction of their own', () => {
    expect(dirs('```js\nconst مرحبا = 1\n```\n\n---\n\n$$x^2+1$$')).toEqual([undefined, undefined, undefined]);
  });
  it('a list takes its first item with letters; items and quotes decide by their content', () => {
    const [list] = parseMarkdown('- 1\n- عنصر\n- item');
    expect(blockDir(list)).toBe('rtl');
    if (list.t !== 'list') throw new Error('not a list');
    expect(list.items.map(blocksDir)).toEqual([undefined, 'rtl', 'ltr']);
    expect(dirs('> ציטוט\n> quote')).toEqual(['rtl']);
    expect(dirs('- [x] משימה')).toEqual(['rtl']);
  });
  it('a table takes its first cell with letters', () => {
    expect(dirs('| # | الاسم |\n|---|---|\n| 1 | Ali |')).toEqual(['rtl']);
    expect(dirs('| # | 2 |\n|---|---|\n| 1 | Name |')).toEqual(['ltr']);
  });
});
