// REVIEW-D: the relay check does not take Base from r0 alone.
import { describe, it, expect } from 'vitest';
import { twoSources, callOf, TWO_SOURCES_DIFFER } from '../src/twoSources.ts';

describe('two sources for Base', () => {
  it('eth_call and eth_getCode must match a public node; logs come from r0 only', async () => {
    const asked: string[] = [];
    const r0 = async (m: string) => { asked.push('r0 ' + m); return m === 'eth_getLogs' ? [] : '0xABC'; };
    const pub = async (m: string) => { asked.push('pub ' + m); return '0xabc'; };
    const read = twoSources(r0, pub);
    expect(await callOf(read)('0x' + '1'.repeat(40), '0x8da5cb5b')).toBe('0xABC');
    expect(await read('eth_getCode', ['0x' + '1'.repeat(40), 'latest'])).toBe('0xABC');
    expect(await read('eth_getLogs', [{}])).toEqual([]);
    expect(asked).toEqual(['r0 eth_call', 'pub eth_call', 'r0 eth_getCode', 'pub eth_getCode', 'r0 eth_getLogs']);
  });
  it('a different answer, or a public node that does not answer, fails the read', async () => {
    const read = twoSources(async () => '0x01', async () => '0x02');
    await expect(read('eth_call', [])).rejects.toThrow(TWO_SOURCES_DIFFER);
    const down = twoSources(async () => '0x01', async () => { throw new Error('fetch failed'); });
    await expect(down('eth_getCode', [])).rejects.toThrow(/a public Base node did not answer \(fetch failed\)/);
  });
});
