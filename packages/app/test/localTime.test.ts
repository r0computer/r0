// NIGHT-50a: on a phone set to Arabic, "Attestation checked by your device ٢٩‏/١٢‏/٢٠٢٦، ١٢:١٩:٣٩ م." was laid out with
// the comma before the year and "PM" before the time, because the device's date format (right-to-left marks) went
// straight into an English sentence. Times in the device's format now go through lib/localTime.ts, which isolates them.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { localDateTime, localTime, localDate } from '../src/lib/localTime.ts';
import { askedText } from '../src/lib/openTrade.ts';

const FSI = '\u2068', PDI = '\u2069';
const isolated = (s: string) => s.startsWith(FSI) && s.endsWith(PDI) && !s.slice(1, -1).includes(FSI);

describe('times in the device format (NIGHT-50a)', () => {
  const t = Date.UTC(2026, 11, 29, 10, 19, 39);
  it('each helper isolates its text from the sentence around it', () => {
    for (const s of [localDateTime(t), localTime(t), localDate(t), localDateTime(t, { dateStyle: 'medium' }, 'ar-EG'), localTime(new Date(t), { hour: '2-digit' })]) expect(isolated(s)).toBe(true);
  });
  it('keeps the device format inside (Arabic digits stay, only isolated)', () => {
    const s = localDateTime(t, { timeZone: 'UTC' }, 'ar-EG');
    expect(s.slice(1, -1)).toBe(new Date(t).toLocaleString('ar-EG', { timeZone: 'UTC' }));
  });
  it('askedText isolates its time', () => {
    const s = askedText({ at: new Date(t).toISOString(), kind: 'send', what: 'Send 1 USDC', nonce: 1, account: '0x0', chainId: 8453 } as any, 'ar-EG');
    expect(s).toMatch(new RegExp(`^On ${FSI}[^${PDI}]+${PDI} r0 asked your wallet`));
  });
  it('no bare toLocaleString/DateString/TimeString in the device locale anywhere else in the app', () => {
    const root = join(__dirname, '../src');
    const bad: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!/\.tsx?$/.test(e.name) || e.name === 'localTime.ts') continue;
        const s = readFileSync(p, 'utf8');
        // A fixed locale ('en-US', 'en-GB', ...) has no right-to-left marks; undefined, [] or no argument is the device's.
        for (const m of s.matchAll(/\.toLocale(Date|Time)?String\((undefined|\[\]|locale)?\s*[,)]/g)) bad.push(`${p.slice(root.length + 1)}:${s.slice(0, m.index).split('\n').length}`);
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });
});
