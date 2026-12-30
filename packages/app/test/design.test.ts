// Guards the visual system: one tokens file, no stray colours, no gradients or glow, no emojis, banned copy absent.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(APP, p), 'utf8');
function walk(dir: string): string[] {
  return fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
}
const SRC = walk('src').filter((f) => /\.(tsx?|css)$/.test(f));
const UI_TEXT = [...SRC, 'index.html', 'public/manifest.webmanifest'];

describe('design tokens', () => {
  const tokens = read('src/tokens.css');
  it('defines the palette and fonts', () => {
    expect(tokens).toMatch(/--bg:\s*#000000/);
    expect(tokens).toMatch(/--accent:\s*#2fae6a/);
    expect(tokens).toContain("'IBM Plex Sans'");
    expect(tokens).toContain("'IBM Plex Mono'");
  });
  it('self-hosts every font it references, with the licence', () => {
    for (const m of tokens.matchAll(/url\('\/fonts\/([^']+)'\)/g)) expect(fs.existsSync(path.join(APP, 'public/fonts', m[1])), m[1]).toBe(true);
    expect(fs.existsSync(path.join(APP, 'public/fonts/OFL-plex-sans.txt'))).toBe(true);
    expect(fs.existsSync(path.join(APP, 'public/fonts/OFL-plex-mono.txt'))).toBe(true);
  });
  it('colours appear only in tokens.css', () => {
    for (const f of SRC.filter((f) => !f.endsWith('tokens.css'))) {
      const s = read(f);
      const hex = f.endsWith('.css') ? /#[0-9a-fA-F]{3,8}\b/g : /['"`]#[0-9a-fA-F]{3,8}['"`]/g;
      expect(s.match(hex) ?? [], f).toEqual([]);
      expect(s.match(/\brgba?\(\s*\d/g) ?? [], f).toEqual([]);
    }
  });
  it('K1-fix: every face covers Latin Extended (Turkish), Cyrillic and Greek through unicode-range subsets', () => {
    const faces = [...tokens.matchAll(/@font-face \{[^}]*\}/g)].map((m) => m[0]);
    for (const [fam, w] of [['IBM Plex Sans', 400], ['IBM Plex Sans', 500], ['IBM Plex Sans', 600], ['IBM Plex Mono', 400], ['IBM Plex Mono', 500]] as const) {
      const of = faces.filter((f) => f.includes(`'${fam}'`) && f.includes(`font-weight: ${w};`));
      const ranges = of.map((f) => /unicode-range: ([^;]+);/.exec(f)?.[1] ?? '');
      expect(ranges.every(Boolean), `${fam} ${w}`).toBe(true);
      const covers = (cp: number) => ranges.some((r) => r.split(',').some((x) => { const [a, b] = x.trim().slice(2).split('-').map((h) => parseInt(h, 16)); return cp >= a && cp <= (b ?? a); }));
      for (const ch of 'aAçÇğĞıİöÖşŞüÜ' + (fam.endsWith('Sans') ? 'жЖωΩ' : 'жЖ')) expect(covers(ch.codePointAt(0)!), `${fam} ${w} ${ch}`).toBe(true);
    }
  });
  it('K1-fix: answer headings are shown as the model wrote them (no forced capitals: they break Turkish i)', () => {
    for (const rule of read('src/style.css').match(/[^}]*\.md[^{]*\{[^}]*\}/g) ?? []) expect(rule, rule).not.toMatch(/text-transform:\s*uppercase/);
  });
  it('style.css imports the tokens file', () => expect(read('src/style.css')).toContain("@import './tokens.css'"));
});

describe('design rules', () => {
  it('no gradients, no glow shadows', () => {
    for (const f of SRC.filter((f) => f.endsWith('.css'))) {
      const s = read(f);
      expect(s, f).not.toMatch(/gradient\(/);
      expect(s, f).not.toMatch(/text-shadow|drop-shadow/);
      // black windows (owner, 30 Dec): only a 1px inset hairline in a token colour, never a blurred or offset shadow
      for (const m of s.matchAll(/box-shadow:\s*([^;}]+)/g)) expect(m[1].trim(), f).toMatch(/^inset 0 0 0 1px var\(--[\w-]+\)$/);
    }
  });
  it('no emojis or pictographs in UI text', () => {
    // K1-wen (owner): the trade card uses the arrow sign → (U+2192, a text arrow in IBM Plex, no emoji form); every
    // other arrow stays out.
    const re = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{2190}-\u{2191}\u{2193}-\u{21FF}]/u;
    for (const f of UI_TEXT) expect(read(f).match(re)?.[0], f).toBeUndefined();
  });
  it('no banned product phrases in display copy', () => {
    for (const f of UI_TEXT) {
      // The v1 wallet signing text is a key-derivation constant kept byte-identical to unlock vaults made before
      // 2026-12-19; new vaults sign the v2 text, which must pass this check.
      const s = read(f).replace(/export const WALLET_MESSAGE_V1 = .*\n/, '');
      expect(s, f).not.toMatch(/private (ai|chat)\b/i);
    }
  });
});

// APP-look: the new look's rules that a file can show (docs/design.md, Rules).
describe('APP-look rules', () => {
  const tokens = read('src/tokens.css');
  const look = read('src/look.css');
  const style = read('src/style.css');
  // forced colours and print draw their own frames on purpose: leave those blocks out
  const noSpecial = (css: string) => { let out = css; for (;;) { const i = out.search(/@media[^{]*(forced-colors|print)[^{]*\{/); if (i < 0) return out; let d = 0, j = out.indexOf('{', i); for (; j < out.length; j++) { if (out[j] === '{') d++; else if (out[j] === '}' && --d === 0) break; } out = out.slice(0, i) + out.slice(j + 1); } };
  const split = (sel: string) => { const out: string[] = []; let d = 0, cur = ''; for (const c of sel) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c; } out.push(cur.trim()); return out; };
  const rules = (css: string) => [...noSpecial(css.replace(/\/\*[\s\S]*?\*\//g, '')).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  it('--edge is transparent in the standard look', () => expect(tokens).toMatch(/--edge:\s*transparent;/));
  it('surfaces and corners have their tokens', () => {
    for (const [k, v] of Object.entries({ '--side': '#0b0b0b', '--box': '#111111', '--sheet': '#151515', '--own': '#181818', '--tile': '#1b1b1b', '--tile-2': '#212121', '--focus': '#dcdad2', '--mut': '#8f8f8f', '--mut-s': '#9a9a9a', '--primary': '#ffffff' }))
      expect(tokens, k).toMatch(new RegExp(`${k}:\\s*${v}\\b`));
    for (const [k, v] of Object.entries({ '--r-box': 28, '--r-panel': 24, '--r-own': 22, '--radius-lg': 18 })) expect(tokens, k).toMatch(new RegExp(`${k}:\\s*${v}px`));
  });
  it('look.css is loaded after style.css', () => {
    const main = read('src/main.tsx');
    expect(main.indexOf("./look.css")).toBeGreaterThan(main.indexOf("./style.css"));
  });
  it('focus rings are --focus, not green', () => {
    const f = rules(look).find((r) => r.sel === ':focus-visible');
    expect(f?.body).toMatch(/var\(--focus\)/);
  });
  it('green only for checks on this device: in look.css only the line, the receipt and check results use it', () => {
    const green = rules(look).filter((r) => /var\(--(accent|ok)\)/.test(r.body)).map((r) => r.sel);
    // (the intro's right point turns green with the light on the checked machine: the owner's intro, app-look/intro)
    for (const sel of green) expect(sel, sel).toMatch(/receipt-act\.r-ok|k-ok|compare-result\.ok|share-verdict\.verified|i2-line \.g\.on|ck-ic\.ok|mdot\.ok|sl-word\.ok/);
  });
  it('no borders on the chat screens: box, own message, notices, sheets and tools are surfaces', () => {
    // the last rule in the cascade (style.css, then look.css) that sets a border on each of them sets none
    for (const sel of ['.box', '.user-text', '.sheet', '.tools', '.notices .chip', '.banner']) {
      const set = [...rules(style), ...rules(look)].filter((x) => !x.sel.startsWith('@') && split(x.sel).includes(sel) && /(^|;|\s)border:/.test(x.body));
      const last = set.at(-1);
      // none, or the --edge that is transparent unless Increase contrast asks for one
      if (last) expect(last.body, sel).toMatch(/(^|;|\s)border:\s*(0|none\b|var\(--bw\) solid var\(--edge\))/);
    }
  });
  it('Plex 400 and 500 only: every heavier rule in style.css is brought back to 500 in look.css', () => {
    const heavy = rules(style).filter((r) => /font(-weight)?:\s*(600|700|bold)\b/.test(r.body)).flatMap((r) => split(r.sel));
    const five = rules(look).filter((r) => /font-weight:\s*500/.test(r.body)).flatMap((r) => split(r.sel));
    for (const s of heavy) expect(five, s).toContain(s);
    expect(five).toContain('b'); expect(five).toContain('strong');
    expect(look).not.toMatch(/font(-weight)?:\s*(600|700|bold)\b/);
  });
});
