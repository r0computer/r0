// SA-fields: every text field in the app turns off the browser's spell check and form history. Enhanced spell check
// (Chrome) and Microsoft Editor (Edge) send a field's text to their servers; textareas spell-check by default.
// Fields that hold prose use useTextField() ({...tf}, follows the Settings choice); code-like fields use CODE_FIELD.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FIELD } from '../src/lib/typing.ts';

const dir = join(__dirname, '../src/ui');
const OK = /\{\.\.\.tf\}|\{\.\.\.CODE_FIELD\}|spellcheck=\{false\}|type="(checkbox|radio|file|range|color|hidden)"/;

describe('text fields (SA-fields)', () => {
  it('every <input> and <textarea> in the UI is covered', () => {
    const bad: string[] = [];
    let seen = 0;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.tsx'))) {
      const s = readFileSync(join(dir, f), 'utf8');
      for (const m of s.matchAll(/<(input|textarea)\b/g)) {
        const rest = s.slice(m.index!, m.index! + 1500);
        const end = rest.search(/\/>|<\/textarea/);
        const tag = end > 0 ? rest.slice(0, end) : rest;
        seen++;
        if (!OK.test(tag)) bad.push(`${f}:${s.slice(0, m.index).split('\n').length} ${tag.slice(0, 70)}`);
      }
    }
    expect(seen).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });
  it('code-like fields never spell-check, whatever the Settings choice', () => {
    expect(CODE_FIELD).toMatchObject({ spellcheck: false, writingsuggestions: 'false', autocomplete: 'off', autocorrect: false, autocapitalize: 'off' });
  });
});
