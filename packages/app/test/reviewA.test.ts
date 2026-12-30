// REVIEW-A: payment sentences, receipt words and built screen-reader labels must not drift from the truth again.
// An outside reviewer found the credits sheet saying "Test network only ... Mainnet is switched off" right above
// "Buy with real USDC on Base", docs saying payments stay on Base Sepolia after 26 December 2026, a receipt sheet
// claiming more than a bare receipt shows, and the onboarding card label "What the your device sees".
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DENIALS, PAY_TRUTH, testBuyWords, walletWords } from '../src/lib/payWords.ts';
import { OVERCLAIMS, RECEIPT_WORDS, EVIDENCE_GONE } from '../../attest/src/receiptWords.ts';
import { HOPS, SEES_LABEL } from '../src/lib/onboarding.ts';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const SITE = path.resolve(ROOT, '../site');

/** The live switch: production runs with R0_MAIN2 '1' in ecosystem.config.cjs (tools/main2-off.sh stops sales without
 *  a deploy, but the texts follow the deployed switch). */
const main2On = /R0_MAIN2:\s*'1'/.test(fs.readFileSync(path.join(ROOT, 'ecosystem.config.cjs'), 'utf8'));

function walk(dir: string, ok: (f: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'test' || e.name.startsWith('.')) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, ok, out); else if (ok(f)) out.push(f);
  }
  return out;
}
const text = (f: string) => /\.(md|html|py|ts|tsx|json)$/.test(f);
/** Everything a user or developer reads: app strings, docs, READMEs, the pages r0 serves. */
const corpus = [
  path.join(ROOT, 'README.md'), path.join(ROOT, 'SECURITY.md'),
  ...walk(path.join(ROOT, 'docs'), (f) => f.endsWith('.md') && !f.includes(`${path.sep}research${path.sep}`)),
  ...walk(path.join(ROOT, 'packages/app/src'), text),
  ...walk(path.join(ROOT, 'packages/agents'), text),
  ...walk(path.join(ROOT, 'packages/apihome'), text),
  ...walk(path.join(ROOT, 'packages/proof'), text),
  ...walk(path.join(ROOT, 'packages/cli/sdk'), (f) => f.endsWith('.md')),
  ...walk(path.join(SITE, 'docs-src'), (f) => f.endsWith('.md')),
  ...(fs.existsSync(path.join(SITE, 'content.py')) ? [path.join(SITE, 'content.py')] : []),
];
function hits(res: RegExp[]) {
  const out: string[] = [];
  for (const f of corpus) {
    if (/(payWords|receiptWords)\.ts$/.test(f)) continue; // the patterns and the off-state words themselves
    const s = fs.readFileSync(f, 'utf8');
    for (const re of res) { const m = s.match(re); if (m) out.push(`${path.relative(ROOT, f)}: "${m[0]}"`); }
  }
  return out;
}

describe('REVIEW-A payment sentences follow the config', () => {
  it('the denial patterns catch the sentences the reviewer found', () => {
    const found = [
      'Test network only: payments use test USDC, no real money. Mainnet is switched off.',
      'Payments and credits stay on Base Sepolia (test USDC).',
      'Credit purchases run on Base Sepolia (test USDC); the Base mainnet purchase path is built and switched off.',
      'Payments and credits are still on Base Sepolia (test USDC).',
      'Currently on the Base Sepolia **testnet**, so no real money is involved yet.',
    ];
    for (const s of found) expect(DENIALS.some((re) => re.test(s)), s).toBe(true);
    expect(DENIALS.some((re) => re.test(PAY_TRUTH))).toBe(false);
  });
  it.runIf(main2On)('while real sales are on, no app string or doc denies them', () => {
    expect(corpus.length).toBeGreaterThan(50);
    expect(hits(DENIALS)).toEqual([]);
  });
  it('the credits sheet words match the switch', () => {
    const on = testBuyWords(true), off = testBuyWords(false);
    expect(on.title).toMatch(/^Test/);
    expect(DENIALS.some((re) => re.test(on.title + ' ' + on.note))).toBe(false);
    expect(off.note).not.toMatch(/real USDC/i);
    expect(off.note).not.toMatch(/switched off/i); // nothing about mainnet while it is off: only the test words
    expect(walletWords(true)).toMatch(/real USDC on Base/);
    expect(walletWords(false)).not.toMatch(/real USDC/);
  });
  it.runIf(main2On)('the credits sheet puts the real purchase above the test one', () => {
    // APP-look screens: the credits sheet lives in Credits.tsx; the real tiles come first, test money is a row below.
    const credits = fs.readFileSync(path.join(ROOT, 'packages/app/src/ui/Credits.tsx'), 'utf8');
    const first = credits.slice(credits.indexOf('<h3 class="sgroup">'));
    expect(first).toMatch(/main2On \? 'Buy with USDC on Base'/);
    expect(first.indexOf('cr-tile')).toBeGreaterThan(0);
    expect(first.indexOf('cr-tile')).toBeLessThan(first.indexOf("'Try it with test money'"));
    expect(credits.indexOf('<MainCredits')).toBeGreaterThan(0);
  });
});

describe('REVIEW-A receipt words', () => {
  it('no page or doc says a bare receipt proves the model and enclave', () => {
    expect(hits(OVERCLAIMS)).toEqual([]);
  });
  it('the sheet says what rests on r0, and when the evidence is gone', () => {
    expect(RECEIPT_WORDS).toMatch(/relies on r0/);
    expect(RECEIPT_WORDS).toMatch(/not the text/);
    expect(EVIDENCE_GONE).toMatch(/no longer kept/);
    expect(OVERCLAIMS.some((re) => re.test(RECEIPT_WORDS))).toBe(false);
  });
});

describe('REVIEW-A built screen-reader labels', () => {
  it('every onboarding card has a written-out label with no doubled article', () => {
    for (const h of HOPS) {
      expect(SEES_LABEL[h.id], h.id).toMatch(/^What .+ sees$/);
      expect(SEES_LABEL[h.id]).not.toMatch(/\b(the|a|an) (your|my|the|a|an)\b/i);
    }
    expect(SEES_LABEL.device).toBe('What your device sees');
  });
  it('no label in the app is built as "the " + a name', () => {
    const bad = walk(path.join(ROOT, 'packages/app/src/ui'), (f) => f.endsWith('.tsx'))
      .flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/aria-label=\{`[^`]*\b(the|a|an) \$\{[^`]*`\}/g)].map((m) => `${path.basename(f)}: ${m[0]}`));
    expect(bad).toEqual([]);
  });
});
