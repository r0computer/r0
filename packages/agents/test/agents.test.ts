import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { pick, liveOffered, reflow, quota, refused, safeLink, showing, when, type DemoState } from '../src/demo.ts';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const md = fs.readFileSync(new URL('../public/agent.md', import.meta.url), 'utf8');
const run = (id: number, ok = true) => ({ id, startedAt: '2026-12-22T15:00:00Z', endedAt: '2026-12-22T15:00:09Z', ok, model: 'm', steps: [] });
const ADDRESSES = ['0x036CbD53842c5426634e7929541eC2318f3dCF7e', '0xd3a062b3753Cda79375A11cb62444FE7aC0890a3', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5'];
const base: DemoState = { network: 'Base Sepolia (testnet)', limit: 5, used: 1, canRun: true };

describe('agents.r0.computer (X7)', () => {
  it('says which run is shown and how many live runs are left', () => {
    expect(when('2026-12-22T15:04:09Z')).toBe('22 Dec 2026, 15:04 UTC');
    expect(when('nonsense')).toBe('an unknown time');
    expect(showing({ ...base, last: run(3) }, 'replay')).toBe('Replay of the last real run, 22 Dec 2026, 15:00 UTC.');
    expect(showing({ ...base, latest: run(4, false) }, 'latest')).toMatch(/^No complete run yet\. This is the latest try/);
    expect(showing(undefined, 'replay')).toMatch(/could not be loaded/);
    expect(quota(base)).toBe('4 of 5 live runs left today. Each one pays 0.10 test USDC on Base Sepolia.');
    expect(quota({ ...base, limit: 20, used: 2, left: 18, perVisitor: 3 })).toBe('18 of 20 live runs left today, at most 3 per visitor. Each one pays 0.10 test USDC on Base Sepolia.');
    expect(quota({ ...base, used: 5, canRun: false, why: 'daily_limit' })).toMatch(/used up/);
    expect(quota({ ...base, canRun: false, why: 'not_set_up' })).toMatch(/once the example agent is set up/);
    expect(refused(429, { error: 'Today is done.' })).toBe('Today is done.');
    expect(refused(500, {})).toBe('The live run could not start.');
  });
  it('shows a run going on first, then the last good run, never a failed try first (X7-polish)', () => {
    expect(pick({ ...base, current: run(5) as any, last: run(3) }).mode).toBe('live');
    expect(pick({ ...base, last: run(3), latest: run(4, false) })).toMatchObject({ mode: 'replay', run: { id: 3 } });
    expect(pick({ ...base, latest: run(4, false) })).toEqual({ mode: 'none' });
    expect(pick(base).mode).toBe('none');
    expect(showing(base, 'none')).toMatch(/^The steps the example agent takes\. A recorded run shows here soon\.$/);
    // "Run it live" only once a run went through (wallet funded), or while one is going on
    expect(liveOffered(base)).toBe(false);
    expect(liveOffered({ ...base, latest: run(4, false) })).toBe(false);
    expect(liveOffered({ ...base, last: run(3) })).toBe(true);
    expect(liveOffered({ ...base, current: run(5) as any })).toBe(true);
    expect(liveOffered({ ...base, last: run(3), why: 'not_set_up' })).toBe(false);
    expect(liveOffered(undefined)).toBe(false);
  });
  it('opens only Basescan (testnet) and the receipt checker', () => {
    expect(safeLink('https://sepolia.basescan.org/tx/0xabc')).toBe(true);
    expect(safeLink('https://proof.r0.computer/check')).toBe(true);
    for (const bad of ['https://basescan.org/tx/0x1', 'javascript:alert(1)', 'https://sepolia.basescan.org.evil.example/x', 'https://proof.r0.computer/"><x', 5]) expect(safeLink(bad)).toBe(false);
  });
  it('talks only to the API and loads nothing from elsewhere; the switch works without JavaScript', () => {
    expect(html).toContain("default-src 'none'"); expect(html).toContain('connect-src https://api.r0.computer;');
    for (const m of html.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)="([^"]+)"/g)) expect(m[1]).toMatch(/^\/(src|assets)\/|^\/agent\.md$/);
    expect(html).toMatch(/href="#human"[^>]*aria-current="page"/); expect(html).toContain('href="#agent"');
    expect(html.indexOf('id="agent"')).toBeLessThan(html.indexOf('id="human"')); // :target ~ needs this order
    expect(html).toContain('Read https://agents.r0.computer/agent.md and set yourself up.');
  });
  it('agent.md keeps the safety rules and is plain English', () => {
    expect(md).toMatch(/Ask your human before you create a wallet, and again before you fund one/);
    expect(md).toMatch(/Never put a private key or a recovery phrase into a chat/);
    expect(md).toMatch(/Stay on Base Sepolia, the test network, unless your human said in plain words that you may pay real USDC/);
    expect(md).toMatch(/remote servers inside hardware enclaves/);
    expect(md).not.toMatch(/private (AI|chat)/i);
    expect(md).not.toMatch(/[^\x00-\x7f]/); // plain ASCII, no Turkish or other special characters
    // no key-shaped values in the examples; the only addresses are the payment values and the report example (AGENTS-PAGE)
    expect(md).not.toMatch(/0x[0-9a-fA-F]{41,}/);
    for (const m of md.matchAll(/0x[0-9a-fA-F]{40}/g)) expect(ADDRESSES).toContain(m[0]);
  });
  it('reflows agent.md for the screen: paragraphs and list items join, code and headings stay (X7-polish)', async () => {
    const fs = await import('node:fs');
    const md = fs.readFileSync(new URL('../public/agent.md', import.meta.url), 'utf8'), r = reflow(md);
    expect(reflow('# T\n\nOne line\nand its rest.\n\n1. Item\n   goes on.\n2. Next\n\n    code  line\n\n    more code\nAfter.')).toBe('# T\n\nOne line and its rest.\n\n1. Item goes on.\n2. Next\n\n    code  line\n\n    more code\nAfter.');
    // every code line and heading of the real file is kept exactly; no word is lost
    for (const l of md.split('\n')) if (/^ {4}|^#/.test(l)) expect(r.split('\n')).toContain(l);
    expect(r.replace(/\s+/g, ' ')).toBe(md.replace(/\s+/g, ' '));
    expect(r).toContain('Ask your human before you create a wallet, and again before you fund one. Say what it is for and how much it may hold.');
    expect(r.split('\n').length).toBeLessThan(md.split('\n').length);
  });

  it('the shelf: four items, prices and payment values from the code, the same commands on the page and in agent.md (AGENTS-PAGE)', async () => {
    const { PRICES } = await import('../../gateway/src/x402Prices.ts');
    const { PACKS } = await import('../../gateway/src/x402.ts') as any;
    const pay = fs.readFileSync(new URL('../../attest/src/payCheck.ts', import.meta.url), 'utf8');
    const pin = (n: string) => pay.match(new RegExp(`export const ${n} = '([^']*)'`))![1];
    const usd = (p: string) => p.replace(/^\$/, '');
    const p100 = (PACKS as any[]).find((p) => p.id === 'p100');
    const want = { credits: usd(p100.price), check: usd(PRICES.check.price), notary: usd(PRICES.notary.price), report: usd(PRICES.report.price) };
    for (const [id, price] of Object.entries(want)) {
      const li = html.match(new RegExp(`<li id="buy-${id}">([\\s\\S]*?)</li>`))![1];
      expect(li).toContain(`<span class="price">${price} USDC</span>`);
      const ex = li.match(/<code id="ex-[a-z]+">([^<]+)<\/code>/)![1];
      expect(md.split('\n').map((l) => l.trim())).toContain(ex);          // the same command in agent.md
      expect(ex).toMatch(/^node r0\.mjs (chat|buy (check|notary|report)) .*--key-file wallet\.key/);
      expect(li).toMatch(/Check the result[^<]*<code>node r0\.mjs verify/);
    }
    expect(md).toMatch(/Credits for verified models, 0\.10 for 100/); expect(want.credits).toBe('0.10');
    expect(md).toContain(`Machine check of an AI enclave, ${want.check}.`);
    expect(md).toContain(`Timestamp for one hash, ${want.notary}.`);
    expect(md).toContain(`Report on one Base address, ${want.report}.`);
    // the payee and the token named exactly, as the SDK pins them; test network said on both
    for (const v of [pin('R0_PAY_TO'), pin('PAY_ASSET')]) { expect(html).toContain(v); expect(md).toContain(v); }
    expect(html).toContain('eip155:84532'); expect(md).toContain('eip155:84532');
    expect(html).toMatch(/<span class="tag">Base mainnet and test network<\/span>/);
    expect(md).toMatch(/## Buy one job \(the x402 shelf\)/);
    // X402-open (after the owner's MAIN2 GO, 2026-12-26): the mainnet payee, token, network and routes are named exactly
    // as the SDK pins them, on the page and in agent.md
    expect(pin('R0_MAIN_PAY_TO')).toBe('0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5');
    for (const v of [pin('R0_MAIN_PAY_TO'), pin('MAIN_ASSET'), 'eip155:8453', '/api/check/base', '/api/notary/base', '/api/report/base', '/api/credits/base/buy/p100']) { expect(html).toContain(v); expect(md).toContain(v); }
    expect(md).toMatch(/## Real USDC on Base/); expect(md).toContain("network: 'base'"); expect(md).toContain('--network base');
    expect(html + md).toMatch(/10 USD per payment and per paying wallet/);
  });
  it('the shelf commands are ones the CLI knows (AGENTS-PAGE)', () => {
    const cli = fs.readFileSync(new URL('../../cli/src/r0.ts', import.meta.url), 'utf8');
    for (const c of ["cmd === 'buy'", "cmd === 'verify-check'", "cmd === 'verify-notary'", "cmd === 'verify-report'", "'check', 'notary', 'report'", "flags['key-file']", 'flags.out', 'flags.file']) expect(cli).toContain(c);
    expect(cli).toMatch(/flags\.receipt|flags\['receipt'\]/);
  });
});
