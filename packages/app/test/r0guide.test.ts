// U-r0guide: the built-in "r0 guide" persona and the facts it shares with r0.computer/token.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { guidePrompt, mentionsR0Token, autoGuide, GUIDE_ID } from '../src/lib/r0guide.ts';
import { builtins, setLiveModels } from '../src/lib/personas.ts';

const FACTS = fs.readFileSync(path.join(__dirname, '../src/r0facts.json'), 'utf8');
const OWNER = 'Answers questions about r0 with one bold line, then three bullets, each a full sentence under 14 words. $R0 is coming to Base, but no date is set yet. The date will be posted first by @r0computer. No contract address exists yet, so any token using the name today is not from r0. The app is already live: 20 open models in verified hardware, a receipt for every answer.';

/** Dates, addresses and the words the owner ruled out (no date, price, supply, sale or partner names). */
function forbidden(t: string): string[] {
  const months = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
  const pats: [string, RegExp][] = [
    ['year', /\b(19|20)\d{2}\b/], ['month', new RegExp(`\\b(${months})\\b`, 'i')], ['numeric date', /\b\d{1,4}[./-]\d{1,2}([./-]\d{1,4})?\b/],
    ['quarter', /\b(Q[1-4]|H[12])\b/], ['weekday', /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|next month|this week|this month)\b/i],
    ['0x address', /0x[0-9a-fA-F]{6,}/], ['price', /\b(price|priced|usd|\$\d|valuation|market cap)\b/i], ['supply', /\b(supply|tokenomics|allocation|unlock|vesting)\b/i],
    ['sale', /\b(sale|presale|pre-sale|ido|ico|whitelist|allowlist|airdrop|claim)\b/i], ['partner', /\b(partner|partners|partnership|backed by|investor|exchange|listing|listed on)\b/i],
  ];
  return pats.filter(([, re]) => re.test(t)).map(([n]) => n);
}

describe('U-r0guide', () => {
  it('the guide says exactly what the owner wrote, with the model count from the live list', () => {
    expect(guidePrompt(20)).toBe(OWNER);
    expect(guidePrompt(7)).toContain('already live: 7 open models in verified hardware');
    expect(guidePrompt(0)).toContain('The app is already live: open models in verified hardware, a receipt for every answer.');
    expect(guidePrompt(0)).not.toMatch(/\d+ open models/);
  });
  it('no date, price, supply, sale, partner names or address in the facts or the guide', () => {
    const facts = JSON.parse(FACTS);
    const texts = [...Object.values(facts.token), ...Object.values(facts.guide), guidePrompt(20), guidePrompt(0)].map(String);
    for (const t of texts) expect(forbidden(t.replace('{models}', '')), t).toEqual([]);
    // the check itself works
    expect(forbidden('Launch on 2027-01-15')).toContain('year');
    expect(forbidden('posted in March')).toContain('month');
    expect(forbidden('contract 0xB2000000000000000000000d8Ce462E99ee7A47B')).toContain('0x address');
    expect(forbidden('presale with our partners')).toEqual(expect.arrayContaining(['sale', 'partner']));
  });
  it('first in the Built in list', () => {
    setLiveModels(12);
    const b = builtins();
    expect(b[0].id).toBe(GUIDE_ID); expect(b[0].name).toBe('r0 guide'); expect(b[0].builtin).toBe(true);
    expect(b[0].prompt).toContain('12 open models');
    setLiveModels(0);
  });
  it('a question about the token is recognised, other r0 questions are not', () => {
    for (const t of ['when $r0 on base?', 'When $R0?', 'is there an r0 token', 'R0 coin price', "r0's token", 'r0 tokeni ne zaman', 'r0token?', '($r0)'])
      expect(mentionsR0Token(t), t).toBe(true);
    for (const t of ['how does r0 work?', 'r0 relay setup', 'br0 token', '$r00', 'r0x token', 'tokens in r0 receipts', 'the r0 app'])
      expect(mentionsR0Token(t), t).toBe(false);
  });
  it('chosen only for the first message of a chat without a persona, marked as r0\'s choice', () => {
    const g = autoGuide('when $r0 on base?', undefined, true, 20)!;
    expect(g).toMatchObject({ id: GUIDE_ID, name: 'r0 guide', auto: true });
    expect(g.prompt).toBe(OWNER);
    expect(autoGuide('when $r0 on base?', { id: 'b-concise', name: 'Concise', prompt: 'x' }, true, 20)).toBeUndefined();
    expect(autoGuide('when $r0 on base?', undefined, false, 20)).toBeUndefined();
    expect(autoGuide('how do enclaves work?', undefined, true, 20)).toBeUndefined();
  });
});
