// AGENTS-PAGE: `r0 chat --key-file` pays with blind credits bought over x402 (it used to ignore the flag and use the
// free tier). Real gateway code in this process, pretend facilitator (no money), throwaway key.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/r0.ts';
import { paidGateway, API, key } from './paidGateway.ts';

describe('r0 chat with a test wallet key (AGENTS-PAGE)', () => {
  it('--key-file buys one pack, answers on standard output, notes on standard error, keeps the rest in --pool', async () => {
    const g = await paidGateway();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0chatpaid-'));
    fs.writeFileSync(path.join(dir, 'wallet.key'), key, { mode: 0o600 });
    const pool = path.join(dir, 'credits.json'), rf = path.join(dir, 'answer.json');
    const out: string[] = [], err: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s: any) => { err.push(String(s)); return true; });
    let code: number;
    try { code = await main(['chat', '--key-file', path.join(dir, 'wallet.key'), '--pool', pool, '--receipt', rf, '--api', API, '--no-pace', 'What is a Merkle tree?'], (s) => out.push(s), g.f); }
    finally { spy.mockRestore(); }
    expect(code).toBe(0);
    expect(g.fac.calls.filter((c) => c[0] === 'settle')).toHaveLength(1);            // one pack, one payment
    expect(err.join('')).toMatch(/bought 100 credits with x402 on Base Sepolia/);
    expect(out.join('\n')).not.toMatch(/bought|credits:/);                           // the answer stays clean
    expect(out.join('\n')).toContain(`receipt saved to ${rf}`);
    const left = JSON.parse(fs.readFileSync(pool, 'utf8'));
    expect(JSON.stringify(left).length).toBeGreaterThan(100);                          // unspent credits kept
    expect(err.join('') + out.join('')).not.toContain(key.slice(2));                  // the key is never printed
  });
  it('a bad key file or a missing pool file sends nothing; without any of them chat stays on the free tier', async () => {
    const g = await paidGateway();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0chatpaid-'));
    fs.writeFileSync(path.join(dir, 'empty.key'), '', { mode: 0o600 });
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s: any) => { lines.push(String(s)); return true; });
    try {
      expect(await main(['chat', '--key-file', path.join(dir, 'empty.key'), '--api', API, 'hi'], (s) => lines.push(s), g.f)).toBe(2);
      expect(lines.join('\n')).toMatch(/must hold only a hex private key/);
      expect(await main(['chat', '--pool', path.join(dir, 'none.json'), '--api', API, 'hi'], (s) => lines.push(s), g.f)).toBe(2);
      expect(lines.join('\n')).toMatch(/none\.json does not exist: no credits there\. Nothing was sent\./);
      expect(g.fac.calls).toEqual([]);
      expect(await main(['chat', '--api', API, '--no-pace', 'hi'], (s) => lines.push(s), g.f)).toBe(0); // free tier, as before
      expect(g.fac.calls).toEqual([]);
    } finally { spy.mockRestore(); }
  });
});
