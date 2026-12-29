import { describe, it, expect } from 'vitest';
import { relaySeen } from '../src/lib/relaySeen.ts';
import { relayView } from '../../attest/src/client.ts';

describe('what the relay saw', () => {
  it('summarises sizes and duration in plain words', () => {
    const v = relayView({ requestBytes: 3192, chunks: [32, 52, ...Array(112).fill(532), 19], startedAt: 0, lastAt: 4321 });
    expect(v.pieces[0]).toEqual({ size: 532, count: 112 });
    expect(v.responseBytes).toBe(32 + 52 + 112 * 532 + 19);
    expect(relaySeen(v)).toBe('What the relay saw (it also sees your IP address; r0 runs this relay and also the gateway, so keeping your IP address apart from your messages relies on r0. An independent relay: soon): your request as 3,192 bytes, padded to a size class, and the answer as encrypted pieces (112 of 532 bytes, 1 of 52 bytes, 1 of 32 bytes and 1 of 19 bytes; 59,687 bytes in all) over 4.3 seconds. It could read neither.');
  });
  it('one kind of piece, short answers, and bad or missing data', () => {
    expect(relaySeen({ requestBytes: 2168, responseBytes: 532, pieces: [{ size: 532, count: 1 }], ms: 200 })).toMatch(/pieces \(1 of 532 bytes; 532 bytes in all\) in under a second\./);
    expect(relaySeen(undefined)).toBeUndefined();
    expect(relaySeen({ requestBytes: 2168, responseBytes: 532, pieces: [{ size: 532, count: 1 }], ms: 200 }, 'Example Relays')).toMatch(/^What the relay saw \(it also sees your IP address; this relay is run by Example Relays, not r0\)/);
    expect(relaySeen({ requestBytes: 1, responseBytes: 1, pieces: [], ms: 1 })).toBeUndefined();
    expect(relaySeen({ requestBytes: 1, responseBytes: 1, pieces: [{ size: -1, count: 1 }], ms: 1 } as any)).toBeUndefined();
    expect(relaySeen({ requestBytes: NaN, responseBytes: 1, pieces: [{ size: 1, count: 1 }], ms: 1 })).toBeUndefined();
  });
});

describe('steady pace wording (item 64)', () => {
  const v = { requestBytes: 2048, responseBytes: 5120, pieces: [{ size: 532, count: 10 }], ms: 900 };
  it('says the pace hid timing only when the gateway said it paced', () => {
    expect(relaySeen({ ...v, paced: true })).toMatch(/It could read neither\. The answer came at a steady pace, with padding while the model was quiet, so the relay could not see when words were written\.$/);
    expect(relaySeen({ ...v, paceCut: true })).toMatch(/started at a steady pace, but it was so long that the padding budget ran out before the end, so for the rest the relay could see roughly when words were written\.$/); // review 96b
    expect(relaySeen(v)).toMatch(/It could read neither\.$/);
    expect(relaySeen({ ...v, paced: 'yes' as any })).toMatch(/It could read neither\.$/);
  });
});

describe('length class wording (item 65)', () => {
  const v = { requestBytes: 2048, responseBytes: 6144, pieces: [{ size: 532, count: 12 }], ms: 900 };
  it('mentions the class only when the gateway said so, before the pace sentence', () => {
    expect(relaySeen({ ...v, lengthClass: true, paced: true })).toMatch(/It could read neither\. The answer's total size was rounded up to a size class \(at most 1\.5 times its length\)\. The answer came at a steady pace/);
    expect(relaySeen(v)).not.toMatch(/size class \(at most/);
  });
});

describe('forward secrecy wording (item 84)', () => {
  const v = { requestBytes: 4096, responseBytes: 6144, pieces: [{ size: 532, count: 12 }], ms: 900 };
  it('says the answer key was erased only when the answer came forward-secret', () => {
    expect(relaySeen({ ...v, pfs: true, paced: true })).toMatch(/could not see when words were written\. The answer was encrypted to a key made on this device for this message and erased once the answer was open, so a later theft of r0's relay key cannot open a recording of it\.$/);
    expect(relaySeen(v)).not.toMatch(/erased/);
    expect(relaySeen({ ...v, pfs: 'yes' as any })).not.toMatch(/erased/);
  });
});

describe('U-speed2: Standard pace wording', () => {
  it('says what Standard hides and what it shows', () => {
    const v = { requestBytes: 2048, responseBytes: 5120, pieces: [{ size: 532, count: 10 }], ms: 900 };
    expect(relaySeen({ ...v, paced: true, paceMode: 'standard' })).toMatch(/It could read neither\. The answer came with padding while the model was quiet \(Standard\), so the relay could not see single words, pauses or when the model was thinking; it could see when the model wrote fast and when the answer ended\.$/);
    expect(relaySeen({ ...v, paceMode: 'standard' } as any)).not.toMatch(/Standard/); // only when the gateway said it paced
  });
  it('PHALA-relay: an answer through the enclave relay says who sees the address', () => {
    const v = { requestBytes: 3192, responseBytes: 59687, pieces: [{ size: 532, count: 112 }], ms: 4300, via: 'enclave' as const };
    expect(relaySeen(v)).toBe("What the relay saw (it runs in an enclave at Phala Cloud and r0 deploys it; Phala's network sees your IP address, and our relay can't log it with your chats): your request as 3,192 bytes, padded to a size class, and the answer as encrypted pieces (112 of 532 bytes; 59,687 bytes in all) over 4.3 seconds. It could read neither.");
    expect(relaySeen({ ...v, via: 'r0' })).toMatch(/^What the relay saw \(it also sees your IP address; r0 runs this relay/);
  });
});
