// U-device (owner): visible texts say "device" when they mean the user's own machine; "browser" only where the browser
// itself is meant (its settings, extensions, wallet, download or print window, what it supports). This check fails when
// a sentence about where r0's work happens ("checked in your browser", "your browser encrypts") comes back.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PKG = path.join(__dirname, '..', '..');
const SITE = path.join(PKG, '..', '..', 'site'); // ~/work/site: not in every checkout (the public repository has no site)

/** Phrases that put r0's work or the user's data "in the browser". */
const BAD: RegExp[] = [
  /\b(?:in|on|inside|from|by|within) (?:your|this|the user's|their) browser\b(?!['’]s| (?:wallet|extension|profile|settings?|window|tab|maker|history|cache|storage|policy|feature|engine))/i,
  /\b(?:your|this) browser (?:checks?|checked|checking|verif(?:y|ies|ied)|asks?|asked|encrypts?|encrypted|decrypts?|decrypted|hides?|hid|computes?|computed|compares?|compared|accepts?|accepted|runs?|ran|keeps?|kept|stores?|stored|reads?|redoes|sends?|sent|signs?|signed|knows?|holds?|unlocks?|derives?|parses?|transcribes?)\b/i,
  /\bin[- ]browser\b/i,
  /\bleaves? (?:your|this) browser\b/i,
  /['"`]your browser['"`]/,
];
/** Exact texts that keep the word on purpose. */
const KEEP: string[] = [
  // NIGHT-1al: the literal name of the menu item in social apps' own browsers
  'choose Open in browser',
  // signed to derive the vault key: changing a byte would lock every wallet-locked history out
  'This signature never leaves your browser and costs nothing.',
  // the browser itself: what it can open or read, its own settings, its offline copy, its wallet extension
  'could not be read in this browser', 'r0 also follows the text size set in your browser', 'this browser keeps the current one',
  'is not available in this browser', 'No browser wallet found in this browser',
  // NIGHT-2l: the wallet extension is in one browser, and the vault is stored per browser (another browser has none)
  'No wallet found in this browser', 'The history stays only in this browser',
  'the text size set in your browser', 'your browser asks to save data', 'Set by your browser and the web server',
  'a web page in your browser cannot use', 'installed from your browser menu',
];

function visible(file: string): string[] {
  const s = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.json') || file.endsWith('.md') || file.endsWith('.py') || file.endsWith('.html')) return s.split('\n');
  // ts/tsx: drop comments (line and block), keep strings and JSX text
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1'));
}
function files(dir: string, ext: RegExp): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name), ext)) : ext.test(e.name) ? [path.join(dir, e.name)] : []));
}
function hits(list: string[]): string[] {
  const out: string[] = [];
  for (const f of list) visible(f).forEach((line, i) => {
    let l = line;
    for (const k of KEEP) l = l.split(k).join('');
    for (const re of BAD) { const m = re.exec(l); if (m) out.push(`${path.relative(PKG, f)}:${i + 1}: ${m[0]}`); }
  });
  return out;
}

describe('U-device: "device", not "browser", for the user\'s own machine', () => {
  it('app and the checks it shows', () => {
    expect(hits([...files(path.join(PKG, 'app', 'src'), /\.(tsx?|json)$/), ...files(path.join(PKG, 'attest', 'src'), /\.(tsx?|json)$/), ...files(path.join(PKG, 'proof', 'src'), /\.(tsx?|json)$/)])).toEqual([]);
  });
  it('site and docs (when the site folder is there)', () => {
    expect(hits([...files(path.join(SITE, 'docs-src'), /\.md$/), ...files(SITE, /^content\.py$/).slice(0, 1), ...files(path.join(SITE, 'pages-static'), /\.html$/)])).toEqual([]);
  });
  it('the check finds what it is for', () => {
    const t = (s: string) => BAD.some((re) => re.test(s));
    for (const s of ['Everything is checked in your browser.', 'Your browser checks the enclave first.', 'kept in this browser only', "by: 'your browser'", 'nothing leaves your browser', 'runs in-browser'])
      expect(t(s), s).toBe(true);
    for (const s of ['Connect your browser wallet', 'Allow it in the browser to use voice input.', "Open the browser's print window", 'This browser cannot record audio.', 'set in your browser settings', 'Backup file handed to your browser', 'Use a browser profile with no extensions'])
      expect(t(s), s).toBe(false);
  });
});
