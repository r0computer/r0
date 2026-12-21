import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CHECK_DOC, ANSWER_DOC, checkDoc, answerDoc, checkWhy } from '../src/checkDocs.ts';
import EXPLAIN from '../src/checkExplain.json' with { type: 'json' };

const ROOT = join(__dirname, '../..');
const PAGES = join(process.env.HOME ?? '', 'work/site/docs-src/pages');
const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

/** Every anchor the docs build makes: page slug + heading slugs (same rule as build_docs.py). */
function anchors() {
  const out = new Set<string>();
  for (const f of readdirSync(PAGES)) {
    const text = readFileSync(join(PAGES, f), 'utf8');
    const slug = /^slug:\s*(\S+)/m.exec(text)?.[1];
    if (!slug) continue;
    for (const m of text.matchAll(/^#{2,4}\s+(.+)$/gm)) out.add(`${slug}.html#${slugify(m[1])}`);
  }
  return out;
}

describe('check docs links', () => {
  // The docs sources live next to this repository (~/work/site); elsewhere this one check is skipped.
  it.skipIf(!existsSync(PAGES))('every link points at a heading that exists in the docs', () => {
    const have = anchors();
    expect(have.size).toBeGreaterThan(20);
    for (const [id, a] of [...Object.entries(CHECK_DOC), ...Object.entries(ANSWER_DOC)]) expect(have.has(a), `${id} -> ${a}`).toBe(true);
  });

  it('every check id the code produces has a docs link', () => {
    const src = [...files(join(ROOT, 'attest/src')), ...files(join(ROOT, 'app/src/lib')), ...files(join(ROOT, 'cli/src'))];
    const ids = new Set<string>();
    for (const f of src) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\badd\(\s*'([a-z0-9-]+)',\s*['A-Z`]/g)) ids.add(m[1]);
      for (const m of s.matchAll(/\bid: '([a-z0-9-]+)',\s*label:/g)) ids.add(m[1]);
    }
    expect(ids.size).toBeGreaterThan(30);
    expect([...ids].filter((id) => !checkDoc(id))).toEqual([]);
    const rows = new Set([...readFileSync(join(ROOT, 'app/src/lib/messagePanel.ts'), 'utf8').matchAll(/\bid: '([a-z0-9-]+)',\s*title:/g)].map((m) => m[1]));
    expect(rows.size).toBeGreaterThan(8);
    expect([...rows].filter((id) => !answerDoc(id))).toEqual([]);
  });

  it('unknown and prototype ids get no link', () => {
    expect(checkDoc('nope')).toBeUndefined();
    expect(checkDoc('constructor')).toBeUndefined();
    expect(answerDoc('__proto__')).toBeUndefined();
    expect(checkDoc('intel')).toBe('https://docs.r0.computer/verify.html#check-intel-signature');
    expect(checkDoc('debug')).toBe('https://docs.r0.computer/verify.html#check-debug-mode');
    expect(checkDoc('keys-ext-log')).toBe('https://docs.r0.computer/cli.html#check-the-relay-keys'); // not explained: old link
  });
});

describe('U-explain: one docs section and a plain why for each check', () => {
  const all = EXPLAIN.groups.flatMap((g) => g.checks);
  it('anchors are fragments of the form check-..., one per check (demo and simulated share one)', () => {
    for (const c of all) expect(c.anchor).toMatch(/^check-[a-z0-9-]+$/);
    const byAnchor = new Map<string, string[]>();
    for (const c of all) byAnchor.set(c.anchor, [...(byAnchor.get(c.anchor) ?? []), c.id]);
    expect([...byAnchor.values()].filter((ids) => ids.length > 1)).toEqual([['demo', 'simulated']]);
    for (const c of all) expect(checkDoc(c.id)).toBe(`https://docs.r0.computer/verify.html#${c.anchor}`);
  });
  it('each why is one or two plain sentences', () => {
    for (const c of all) {
      expect(checkWhy(c.id)).toBe(c.why);
      expect(c.why.split(/(?<=[.!?])\s+(?=[A-Z])/).length, c.id).toBeLessThanOrEqual(2);
      expect(c.why.length, c.id).toBeLessThan(260);
      expect(c.why).not.toMatch(/private (AI|chat)|[çğışöüÇĞİŞÖÜ]/i);
    }
    expect(checkWhy('constructor')).toBeUndefined();
  });
});

describe('errors that stop a send link to the docs (item 78)', async () => {
  const { errorDoc, DOCS_BASE } = await import('../src/checkDocs.ts');
  const { strictRefusal } = await import('../../app/src/lib/strict.ts');
  const { NRAS_KEY_REQUIRED } = await import('../src/nvidia.ts');
  const samples = [
    "r0 sent a new relay key that failed the public key log check (x), so the message was not sent",
    "r0 sent a new relay key that could not be checked against its public key log (y), so nothing was sent. Try again.",
    NRAS_KEY_REQUIRED,
    strictRefusal({ state: 'degraded', checks: [{ id: 'gpu', label: 'GPUs', status: 'warn', by: '' }] } as any)!,
    'Enclave verification failed, so nothing was sent. Open the badge for details.',
    'You are out of credits. Get free daily credits or buy more in Credits.',
    'This model is not offered: r0 only sends to open models in attested enclaves.',
    'answer stream was cut off',
  ];
  it('each of r0\'s own stop messages gets a link, and every link is a real docs section', () => {
    const have = existsSync(PAGES) ? anchors() : undefined;
    for (const m of samples) {
      const u = errorDoc(m);
      expect(u, m).toMatch(/^https:\/\/docs\.r0\.computer\/[a-z-]+\.html#[a-z0-9-]+$/);
      if (have) expect(have.has(u!.slice(DOCS_BASE.length)), u).toBe(true);
    }
  });
  it('other text (for example a provider message) gets no link', () => {
    expect(errorDoc('upstream said: rate limited')).toBeUndefined();
    expect(errorDoc(undefined)).toBeUndefined();
  });
});
