// Found by the review of 2026-12-21.
import { beforeAll, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { x402Credits, TokenPool } from '../src/agent.ts';
import { API, key, paidGateway } from './paidGateway.ts';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures
let f: typeof fetch, fac: any, payHeaders: string[];
beforeAll(async () => { ({ f, fac, payHeaders } = await paidGateway()); });

describe('more credits than one pack', () => {
  const source = (pool: TokenPool, g = f) => x402Credits({ api: API, fetchImpl: g, privateKey: key, pool });
  it('a request that needs more than one pack, and many at once, get their credits', async () => {
    const big = new TokenPool(); expect(await source(big).take(150)).toHaveLength(150); expect(big.left()).toBe(50);
    const many = new TokenPool(), s = source(many), got = (await Promise.all(Array.from({ length: 150 }, () => s.take(1)))).flat();
    expect(new Set(got).size).toBe(150); expect(many.left()).toBe(50);
  });
});
