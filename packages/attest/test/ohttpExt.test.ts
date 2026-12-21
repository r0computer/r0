// Item 85: key lifetimes in the binary format of draft-schinazi-httpbis-ohttp-ext-key-config-00.
import { describe, it, expect } from 'vitest';
import { generateServerKey, generateXWingServerKey } from '../src/ohttp.ts';
import { serializeExtKeyConfigList, parseExtKeyConfigList, lifetimeProblem, lifetimeFor, varint } from '../src/ohttpExt.ts';
import { concat, bytesToHex, hexToBytes } from '../src/bytes.ts';

const u16 = (n: number) => Uint8Array.of(n >> 8, n & 0xff);
const wrap = (body: Uint8Array) => concat(u16(body.length), body);

describe('extended OHTTP key configs', async () => {
  const x = await generateServerKey(17), q = generateXWingServerKey(16);
  it('round-trips both KEMs with NOT_BEFORE and EXPIRATION', () => {
    const list = parseExtKeyConfigList(serializeExtKeyConfigList([{ config: q.config, notBefore: 1766102400, expiration: 1766793600 }, { config: x.config }]));
    expect(list.map((k) => bytesToHex(k.raw))).toEqual([bytesToHex(q.config), bytesToHex(x.config)]);
    expect(list[0]).toMatchObject({ notBefore: 1766102400, expiration: 1766793600 });
    expect(list[1].expiration).toBeUndefined();
    expect(list[0].config.keyId).toBe(16);
  });
  it('skips unknown KEMs and unknown extensions (including the reserved test ids), accepts non-minimal varints', () => {
    const unknownKem = wrap(concat(Uint8Array.of(9), u16(0x0012), new Uint8Array(40), u16(4), u16(1), u16(1)));
    const grease = concat(varint(0x29 * 3 + 0x17), varint(3), Uint8Array.of(1, 2, 3));
    const nonMinimal = concat(Uint8Array.of(0x40, 0x00), Uint8Array.of(0x40, 0x08), Uint8Array.of(0xc0, 0, 0, 0, 0x69, 0x45, 0x67, 0x00)); // EXPIRATION as 2-byte id and 8-byte value
    const known = wrap(concat(x.config, grease, nonMinimal));
    const list = parseExtKeyConfigList(concat(unknownKem, known));
    expect(list).toHaveLength(1);
    expect(list[0].expiration).toBe(0x69456700);
  });
  it('discards the whole list on any encoding error', () => {
    const good = serializeExtKeyConfigList([{ config: x.config, expiration: 5 }]);
    const bad = [
      good.slice(0, -1), // truncated
      concat(good, Uint8Array.of(0)), // dangling length byte
      wrap(concat(x.config, varint(0), varint(2), Uint8Array.of(5, 0))), // value with extra data
      wrap(concat(x.config, varint(0), varint(4), Uint8Array.of(5))), // extension past its config
      wrap(concat(x.config, varint(0), varint(1), Uint8Array.of(5), varint(0), varint(1), Uint8Array.of(6))), // repeated
      wrap(concat(x.config.slice(0, 35), u16(0))), // no cipher suites
      wrap(concat(x.config.slice(0, 35), u16(6), new Uint8Array(6))), // suites not a multiple of 4
      wrap(x.config.slice(0, 20)), // public key cut
    ];
    for (const b of bad) expect(() => parseExtKeyConfigList(concat(good, b))).toThrow();
  });
  it('lifetime checks allow 5 minutes of clock skew', () => {
    const k = parseExtKeyConfigList(serializeExtKeyConfigList([{ config: x.config, notBefore: 1000, expiration: 2000 }]))[0];
    expect(lifetimeProblem(k, 1500)).toBeUndefined();
    expect(lifetimeProblem(k, 701)).toBeUndefined();
    expect(lifetimeProblem(k, 699)).toMatch(/not valid before/);
    expect(lifetimeProblem(k, 2299)).toBeUndefined();
    expect(lifetimeProblem(k, 2300)).toMatch(/relay key 17 expired at 1970-01-01 00:33 UTC/);
  });
  it('finds a key by its exact bytes and refuses a key the list lacks', () => {
    const hex = bytesToHex(serializeExtKeyConfigList([{ config: q.config, expiration: 9 }]));
    expect(lifetimeFor(hex, q.config, hexToBytes).expiration).toBe(9);
    expect(() => lifetimeFor(hex, x.config, hexToBytes)).toThrow(/missing/);
    expect(() => lifetimeFor(hex.slice(0, -2), q.config, hexToBytes)).toThrow();
  });
});

describe('review 85a', async () => {
  const x = await generateServerKey(17);
  it('skips unknown extensions with 62-bit ids, and refuses a length past the config', () => {
    const maxId = Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff); // 2^62 - 1
    const ok = wrap(concat(x.config, maxId, varint(2), Uint8Array.of(1, 2), varint(0), varint(1), Uint8Array.of(7)));
    expect(parseExtKeyConfigList(ok)[0].expiration).toBe(7);
    const hugeLen = wrap(concat(x.config, varint(0x30), Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)));
    expect(() => parseExtKeyConfigList(hugeLen)).toThrow(/past/);
  });
});
