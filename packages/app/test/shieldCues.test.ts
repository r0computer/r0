import { beforeAll, describe, it, expect } from 'vitest';
import { findPersonal, shield, unshieldStream, emptyMap, summary } from '../src/lib/shield';
import { scan, nhsValid } from '../src/lib/promptGuard';
import { loadShieldWords } from '../src/lib/shield.ts';

// REVIEW-B: as in the app, the word lists are loaded before anything is checked
beforeAll(async () => { await loadShieldWords(); });

const out = (t: string) => shield(t, findPersonal(t), emptyMap()).text;

describe('U-shieldcues: details the user labels themselves', () => {
  it.each([
    ['From: Sarah Connor <s.connor@example.com>\nTo: Tom Hardwick\nSubject: lease', ['Sarah', 'Tom Hardwick', 's.connor']],
    ['Patient: Ingrid Sørensen, MRN 00482913, born 4 May 1972', ['Ingrid', '00482913', '1972']],
    ['my date of birth is 12/03/1985', ['1985']],
    ['DOB: 1985-03-12, driver licence D1234-56789-01234', ['1985', 'D1234']],
    ['my birthday is March 3, 1990', ['March 3']],
    ['follow me on twitter @jsmith_99 or linkedin.com/in/john-smith-4a2b', ['jsmith', 'john-smith']],
    ['my username is darkstar77', ['darkstar77']],
    ['reach me at john dot smith at gmail dot com', ['john', 'smith', 'gmail']],
    ['ann[at]example[dot]org please', ['ann', 'example']],
    ['Meeting with Priyanka Venkataraman tomorrow', ['Priyanka', 'Venkataraman']],
    ['Our CEO, Bartholomew Quinlan, wants a summary', ['Bartholomew', 'Quinlan']],
    ['Write a reply to Gwendolyn: thanks for the invoice', ['Gwendolyn']],
    ['Sign it as Rufus T. Firefly, CFO', ['Rufus', 'Firefly']],
    ['My NHS number is 943 476 5919', ['5919']],
    ['My license plate is 34 ABC 123 and my VIN is 1HGCM82633A004352', ['ABC', '1HGCM']],
    ['Account number 12345678, sort code 12-34-56', ['12345678', '12-34-56']],
    ['my password is hunter2', ['hunter2']],
    ['my PIN is 4821', ['4821']],
  ])('%s', (text, gone) => {
    const o = out(text);
    for (const g of gone) expect(o).not.toContain(g);
  });

  it.each([
    '```ts\n@Component({selector: "x"})\nclass A {}\n```',
    'npm i @types/node and @r0computer/sdk',
    'In CSS use @media (max-width: 600px)',
    ' * @param x the value',
    'Ping @everyone in the channel',
    'The meeting with Google Cloud went fine',
    'I talked to Microsoft support',
    'Call with Sales Team at 3',
    'To: Do list for Monday',
    'Born in the USA is a song',
    'My password is wrong again',
    'the password is required here',
    'my username is taken',
    'look at the data dot com bubble',
    'version 1.2.3 released 2024-05-01',
    'email me @ 5pm',
  ])('leaves alone: %s', (text) => {
    expect(out(text)).toBe(text);
  });

  it('the longest placeholder is held back when a stream cuts it', () => {
    const t = 'DOB: 1985-03-12';
    const r = shield(t, findPersonal(t), emptyMap());
    expect(r.text).toBe('DOB: [BIRTH_DATE_1]');
    const m = { entries: r.map.entries.map((e) => ({ ...e, token: '[BIRTH_DATE_1234]' })) };
    const s = unshieldStream(m);
    const pieces = ['born ', '[BIRTH_DA', 'TE_12', '34]', ' ok'].map((p) => s.push(p)).join('') + s.end();
    expect(pieces).toBe('born 1985-03-12 ok');
  });

  it('the prompt guard warns on the same labelled values in Verified chats', () => {
    expect(scan('my password is hunter2').map((f) => f.kind)).toEqual(['password']);
    expect(scan('my PIN is 4821').map((f) => f.kind)).toEqual(['password']);
    expect(scan('my PIN is soon').length).toBe(0);
    expect(scan('sort code 12-34-56').map((f) => f.kind)).toEqual(['nid']);
    expect(nhsValid('943 476 5919')).toBe(true);
    expect(nhsValid('943 476 5918')).toBe(false);
    expect(scan('order 943 476 5918 shipped').length).toBe(0);
  });

  it('plain words in the preview line', () => {
    expect(summary(findPersonal('DOB: 1985-03-12, born 4 May 1972, @ann_b and @bob_c'))).toBe('2 dates of birth and 2 usernames');
  });
});
