// PHALA-relay2: words about IP addresses and the relay stay honest everywhere (a drift test). The strongest sentence
// allowed is "our relay can't log your IP with your chats"; never that r0 (or "we") never sees it. Where the enclave
// relay is described, the sentence on who opens the connection is there word for word.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ENCLAVE_RELAY_WORDS } from '../src/lib/relayChoice.ts';

const REPO = join(__dirname, '../../..');
const PAGES = join(process.env.HOME ?? '', 'work/site/docs-src/pages');
const files = (dir: string, ext: RegExp): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p, ext) : ext.test(f) ? [p] : [];
});

export const WHO_OPENS = "Phala's gateway opens this connection, so Phala's network sees your IP address. A web page cannot see which certificate it got. The SDK and the command line can, and they check it.";
const STRONGEST = "can't log your IP address with your chats";
/** Claims that go further than r0 can prove. */
const FORBIDDEN: RegExp[] = [
  // REVIEW-D: the owner's line "r0 does not see your IP address with your chats" is allowed, only with that qualifier
  /\b(we|r0|r0's servers?)\s+(never|do(es)? not|don't|can't|cannot)\s+see\s+(your|the|any)\s+IP(?! address with your chats)/i,
  /\b(we|r0|r0's \w+|the gateway|our \w+)\s+never\s+sees?\s+(your|the|any)\s+IP/i,
  /\bno r0 server sees\b/i,
  /\br0's servers do not\)/i, // a split sentence: "Phala sees your IP address, the relay and r0's servers do not)"
  /\b(the relay|r0's servers?) (and r0's servers? )?(do|does) not\b[^.]{0,20}\bIP/i,
  /\bIP[- ]hiding\b/i,
  /\bhides? your IP\b/i,
  /\b(we|r0)\s+(never|cannot|can't)\s+(know|learn|log)\s+(your|the)\s+IP/i,
  /\bnobody (sees|can see) your IP/i,
  /\bprivate (AI|chat)\b/i,
];

function texts(): [string, string][] {
  const list = [
    join(REPO, 'README.md'), join(REPO, 'docs/site-copy.md'), join(REPO, 'docs/relay.md'), join(REPO, 'packages/cli/sdk/README.md'),
    ...files(join(REPO, 'packages/app/src'), /\.tsx?$/),
    ...(existsSync(PAGES) ? files(PAGES, /\.md$/) : []),
  ];
  return list.filter(existsSync).map((p) => [p.replace(REPO + '/', ''), readFileSync(p, 'utf8')]);
}

describe('relay words', () => {
  it('no claim goes further than "our relay can\'t log your IP with your chats"', () => {
    const bad: string[] = [];
    for (const [p, t] of texts()) for (const re of FORBIDDEN) {
      const m = re.exec(t.replace(/\s+/g, ' '));
      // the rule itself, quoted in this kind of comment, is allowed
      // the wallet sign-in text is frozen (the key to old chat history comes from its signature)
      if (m && m[0] === 'private chat' && t.includes("'r0 private chat\\n\\nSign to unlock")) continue;
      if (m && !/never that r0 never sees it|Never "we never see/.test(t.slice(Math.max(0, t.indexOf(m[0]) - 80), t.indexOf(m[0]) + 80))) bad.push(`${p}: "${m[0]}"`);
    }
    expect(bad).toEqual([]);
  });

  it('the app\'s words for the enclave relay say who opens the connection, the strongest claim, and the limits', () => {
    expect(ENCLAVE_RELAY_WORDS).toContain(WHO_OPENS);
    expect(ENCLAVE_RELAY_WORDS).toContain("Our relay " + STRONGEST);
    expect(ENCLAVE_RELAY_WORDS).toMatch(/Opening the app and free credits reach r0 directly/);
    expect(ENCLAVE_RELAY_WORDS).toMatch(/r0 could match requests to them by time/);
    expect(ENCLAVE_RELAY_WORDS).toContain("A model's check goes through the relay in use.");
    expect(ENCLAVE_RELAY_WORDS).toContain('The public Base node mainnet.base.org sees your IP address whenever your device checks the relay');
  });

  it('REVIEW-D: the line where people pick the relay, and the check on a clock', async () => {
    const { ENCLAVE_RELAY_LINE, RELAY_CLOCK_MS } = await import('../src/lib/relayChoice.ts');
    expect(ENCLAVE_RELAY_LINE).toBe('Phala sees your IP address and not your message; r0 does not see your IP address with your chats. Only the SDK and the command line can check that the connection ends inside the enclave.');
    expect(ENCLAVE_RELAY_WORDS).toMatch(/when the app opens, every 9 minutes while it is open and when the page comes back after that, never because of a message\.$/);
    expect(RELAY_CLOCK_MS).toBe(9 * 60_000); // REVIEW-E: the words say every 9 minutes
    expect(readFileSync(join(REPO, 'packages/app/src/ui/Settings.tsx'), 'utf8')).toContain('{ENCLAVE_RELAY_LINE}');
  });

  it('every place that describes the enclave relay has the same sentences', () => {
    const where = [join(REPO, 'README.md'), join(REPO, 'docs/site-copy.md'), ...(existsSync(PAGES) ? [join(PAGES, '11b-relay-kit.md')] : [])];
    for (const p of where) {
      const t = readFileSync(p, 'utf8').replace(/\s+/g, ' ');
      expect(t, p).toContain(WHO_OPENS);
      expect(t, p).toContain(STRONGEST);
      expect(t, p).toMatch(/(free credits)[^.]*reach r0 directly/);
      expect(t, p).toMatch(/r0 could match requests to people by their time/);
      // REVIEW-E: the public Base node sees the IP address at each relay check; a model's check goes through the relay in use
      expect(t, p).toContain('The public Base node mainnet.base.org sees your IP address whenever your device checks the relay');
      expect(t, p).toContain("A model's check goes through the relay in use.");
    }
  });
});
