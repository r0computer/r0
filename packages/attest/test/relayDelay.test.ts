// PHALA-relay2: the delay contract's published code hash stays in step everywhere, and the words for its state.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { RELAY_DELAY_CODEHASH } from '../src/relayEnclave.ts';
import { relayChangedLine, relayWaitingLines, isPhalaOrigin } from '../src/relayWords.ts';
import { DELAY_CODE } from './fakeRelayChain.mjs';

const root = path.resolve(__dirname, '../../..');

describe('R0RelayDelay code hash', () => {
  it('the runtime fixture hashes to the constant devices compare, and the foundry test names the same hash', () => {
    expect(Buffer.from(keccak_256(Buffer.from(DELAY_CODE, 'hex'))).toString('hex')).toBe(RELAY_DELAY_CODEHASH);
    const t = fs.readFileSync(path.join(root, 'contracts/test/R0RelayDelay.t.sol'), 'utf8');
    expect(t.match(new RegExp('0x' + RELAY_DELAY_CODEHASH, 'g'))?.length).toBe(2);
  });
  it('when forge has built the contracts here, the fixture is their runtime code', () => {
    const out = path.join(root, 'contracts/out/R0RelayDelay.sol/R0RelayDelay.json');
    if (!fs.existsSync(out)) return; // the foundry test above compares it on every contracts build
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).deployedBytecode.object.slice(2)).toBe(DELAY_CODE);
  });
});

describe('words for the delay contract', () => {
  it('"Relay code last changed 3 January 2027" and the waiting lines in UTC', () => {
    expect(relayChangedLine({ contract: '0x', lastChanged: 1_798_934_400, waiting: [], changes: [] })).toBe('Relay code last changed 3 January 2027');
    expect(relayChangedLine(undefined)).toBeUndefined();
    const w = relayWaitingLines({ contract: '0x', waiting: [{ hash: 'aa', readyAt: 1_799_157_600, tx: '0xab', source: 'https://github.com/r0computer/r0' }], changes: [{ what: "A move of r0's app contract to a new owner", readyAt: 1_799_157_600 + 90 }] });
    expect(w).toEqual([
      { text: 'New relay code is waiting. It can start on 5 January, 14:00 UTC', tx: '0xab', source: 'https://github.com/r0computer/r0' },
      { text: "A move of r0's app contract to a new owner is waiting. It can happen on 5 January, 14:01 UTC" },
    ]);
  });
  it('only Phala addresses (or this machine) count as the relay', () => {
    for (const u of ['https://0123abcd-8080.dstack-base-prod7.phala.network', 'https://0123abcd-8443s.dstack-base-prod7.phala.network']) expect(isPhalaOrigin(u)).toBe(true);
    for (const u of ['https://relay.r0.computer', 'https://phala.network', 'https://x.phala.network.evil.com', 'http://a.phala.network', 'https://evilphala.network', 'https://a.phala.network/path', 'http://127.0.0.1:8080', undefined])
      expect(isPhalaOrigin(u)).toBe(false);
    expect(isPhalaOrigin('http://127.0.0.1:8080', true)).toBe(true);
  });
});
