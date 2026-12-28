// TG-link: our Telegram moved to t.me/r0_computer; the old name's account is gone, so anyone could take it while our
// pages still sent people there. Every t.me address in this repository must be ours, and the hand-written footers list
// exactly the links of packages/attest/src/social.json (the app menu and the docs footer read that file).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import LINKS from '../../attest/src/social.json';

const root = path.resolve(__dirname, '../../..');
const TELEGRAM = 'https://t.me/r0_computer';
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n')
  .filter((f) => f && /\.(ts|tsx|mjs|js|cjs|html|md|json|css|py|sh|txt|yml|yaml)$/.test(f) && !f.includes('node_modules/'));

describe('TG-link: social links', () => {
  it('the list holds GitHub, X and the new Telegram address', () => {
    expect(LINKS.map((l) => l.href)).toEqual(['https://github.com/r0computer', 'https://x.com/r0computer', TELEGRAM]);
  });
  it('no file points to any other t.me (or telegram.me) address', () => {
    const bad: string[] = [];
    for (const f of files) {
      const p = path.join(root, f);
      if (!fs.existsSync(p) || fs.statSync(p).size > 5_000_000) continue;
      const t = fs.readFileSync(p, 'utf8');
      for (const m of t.matchAll(/(?:https?:\/\/)?(?:t|telegram)\.me\/[A-Za-z0-9_+/-]*/g)) if (m[0].replace(/^http:/, 'https:').replace(/^(?!https)/, 'https://').replace(/\/$/, '') !== TELEGRAM) bad.push(`${f}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
  });
  it('every hand-written footer links each of our social addresses', () => {
    for (const f of ['packages/proof/index.html', 'packages/proof/check/index.html', 'packages/apihome/index.html']) {
      const t = fs.readFileSync(path.join(root, f), 'utf8');
      const footer = t.slice(t.lastIndexOf('<footer'));
      for (const l of LINKS) expect(footer, `${f} lacks ${l.name}`).toContain(`href="${l.href}"`);
    }
  });
});
