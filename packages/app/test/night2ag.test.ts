// NIGHT-2ag: a phone clock minutes off stops a purchase before the wallet asks; refusals of the time window say why.
import { afterEach, describe, expect, it } from 'vitest';
import { clockSkewSeconds, forgetServerDate, noteServerDate, payClockRefusal } from '../src/lib/deviceClock.ts';
import { plainBuyError } from '../src/lib/buyError.ts';

const server = Date.parse('2026-12-28T12:00:00Z');
afterEach(() => forgetServerDate());

describe('NIGHT-2ag device clock', () => {
  it('unknown without a readable Date header, or after a slow answer', () => {
    noteServerDate(null, 0, 10);
    expect(clockSkewSeconds()).toBeUndefined();
    noteServerDate(new Date(server).toUTCString(), server, server + 20_000);
    expect(clockSkewSeconds()).toBeUndefined();
    expect(payClockRefusal()).toBeUndefined();
  });
  it('a clock 12 minutes slow is stopped before the wallet asks', () => {
    const dev = server - 12 * 60_000;
    noteServerDate(new Date(server).toUTCString(), dev - 100, dev + 100, 1000);
    expect(clockSkewSeconds(dev + 5000, 6000)).toBe(721); // Date has whole seconds: +0.5 s
    expect(payClockRefusal(clockSkewSeconds(dev + 5000, 6000))).toBe('The clock on this device is about 12 minutes slow, so a payment signed now would arrive already expired. Set the date and time on this device to automatic, reload r0, then buy again. Nothing was signed or paid.');
  });
  it('a clock 15 minutes fast is stopped; 2 minutes either way is not', () => {
    expect(payClockRefusal(-900)).toMatch(/^The clock on this device is about 15 minutes fast, so the payment service would refuse/);
    expect(payClockRefusal(120)).toBeUndefined();
    expect(payClockRefusal(-120)).toBeUndefined();
    expect(payClockRefusal(201)).toMatch(/about 3 minutes slow/);
    expect(payClockRefusal(200)).toBeUndefined();
    expect(payClockRefusal(-541)).toMatch(/fast/);
  });
  it('a clock fixed since the app loaded is not refused (monotonic estimate)', () => {
    const dev = server - 12 * 60_000;
    noteServerDate(new Date(server).toUTCString(), dev, dev, 1000);
    // the user set the clock right; 60 s later on the monotonic clock
    expect(clockSkewSeconds(server + 60_000, 61_000)).toBe(1);
    expect(payClockRefusal(clockSkewSeconds(server + 60_000, 61_000))).toBeUndefined();
  });
  it('a phone that slept (monotonic clock stopped) is not taken for a fast clock', () => {
    noteServerDate(new Date(server).toUTCString(), server, server, 1000);
    // two hours later on the wall clock, the monotonic clock counted 10 s
    expect(clockSkewSeconds(server + 7_200_000, 11_000)).toBe(1);
  });
});

describe('NIGHT-2ag refused time windows', () => {
  it("r0's own words, not 'payment invalid: expired'", () => {
    expect(plainBuyError('payment invalid: expired', 'test')).toBe('The payment arrived already expired: the clock on this device is probably slow. Set the date and time to automatic, reload r0, then buy again. Nothing was paid.');
    expect(plainBuyError('payment invalid: expired', 'main', 30)).toMatch(/clock on this device is probably slow/);
    expect(plainBuyError('payment invalid: not valid yet', 'test')).toMatch(/clock on this device is probably fast/);
    expect(plainBuyError('payment invalid: valid for too long', 'main')).toMatch(/clock on this device is probably fast/);
  });
  it('a wallet that took longer than the 5 minutes', () => {
    expect(plainBuyError('payment invalid: expired', 'test', 420)).toBe('The wallet took 7 minutes to sign, and a signed payment is good for 5 minutes. Nothing was paid: buy again and approve in the wallet within 5 minutes.');
    expect(plainBuyError('payment invalid: invalid_exact_evm_payload_authorization_valid_before', 'test', 330)).toMatch(/^The wallet took 6 minutes/);
  });
});
