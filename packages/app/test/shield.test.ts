import { beforeAll, describe, it, expect } from 'vitest';
import { findPersonal, shield, unshield, unshieldStream, emptyMap, looksSensitive, summary } from '../src/lib/shield';
import { loadShieldWords } from '../src/lib/shield.ts';

// REVIEW-B: as in the app, the word lists are loaded before anything is checked
beforeAll(async () => { await loadShieldWords(); });

const kinds = (t: string, o = {}) => findPersonal(t, o).map((s) => `${s.kind}:${s.text}`);

describe('shield: finding personal data', () => {
  it('finds names after a cue, not ordinary capitalised words', () => {
    expect(kinds('Hi, my name is Maria Lopez and I need help.')).toEqual(['name:Maria Lopez']);
    expect(kinds('Dear John,\nplease see below.')).toEqual(['name:John']);
    expect(kinds('I asked Dr. Anna van Berg about it.')).toEqual(['name:Anna van Berg']);
    expect(kinds('my boss Peter Smith wants it today')).toEqual(['name:Peter Smith']);
    expect(kinds('Best regards,\nTom Becker\n')).toEqual(['name:Tom Becker']);
    // S1-GO live smoke: a sentence that starts with the cue ("My colleague ...") left the name in the clear
    expect(kinds('My colleague Anna Keller asked me. Her doctor Sam Ortiz agreed.')).toEqual(['name:Anna Keller', 'name:Sam Ortiz']);
    expect(kinds('Our client Lena Fischer, Their landlord Omar Haddad')).toEqual(['name:Lena Fischer', 'name:Omar Haddad']);
    expect(kinds("I'm sorry, I'm Happy. The Paris trip was fine.")).toEqual([]);
    expect(kinds('I am trying to fix this. This is The plan.')).toEqual([]);
  });

  it('S1-open: Turkish text, lower-case names, names without a cue, a Turkish case ending stays outside', () => {
    const en = 'My name is Mehmet Y\u0131lmaz, my email is mehmet@example.com and my phone is 0532 000 00 00. Write a short message to my landlord Ay\u015fe Demir about a broken heater.';
    expect(kinds(en)).toEqual(['name:Mehmet Y\u0131lmaz', 'email:mehmet@example.com', 'phone:0532 000 00 00', 'name:Ay\u015fe Demir']);
    const tr = "Benim ad\u0131m Mehmet Y\u0131lmaz, e-postam mehmet@example.com ve telefonum 0532 000 00 00. Ev sahibim Ay\u015fe Demir'e bozuk kalorifer hakk\u0131nda k\u0131sa bir mesaj yaz.";
    expect(kinds(tr)).toEqual(['name:Mehmet Y\u0131lmaz', 'email:mehmet@example.com', 'phone:0532 000 00 00', 'name:Ay\u015fe Demir']);
    expect(kinds(en.toLowerCase().replace('\u0130', 'i'))).toContain('name:ay\u015fe demir');
    expect(kinds(en.toLowerCase())).toContain('name:mehmet y\u0131lmaz');
    expect(kinds("benim ad\u0131m mehmet y\u0131lmaz. ev sahibim ay\u015fe demir'e mesaj yaz.")).toEqual(['name:mehmet y\u0131lmaz', 'name:ay\u015fe demir']);
    expect(kinds('\u00c7a\u011flar \u00d6zt\u00fcrk and \u015eule \u0130nce asked me to write to G\u00fcl\u015fen.')).toEqual(['name:\u00c7a\u011flar \u00d6zt\u00fcrk', 'name:\u015eule \u0130nce', 'name:G\u00fcl\u015fen']);
    expect(kinds('Ahmet Bey and Fatma Han\u0131m will come. Kadir Bey too.')).toEqual(['name:Ahmet', 'name:Fatma', 'name:Kadir']);
    expect(kinds('je m\'appelle claire dubois et ich hei\u00dfe Jonas Weber')).toEqual(['name:claire dubois', 'name:Jonas Weber']);
    expect(kinds('Adresim Atat\u00fcrk Mahallesi, G\u00fcl Sokak No: 5/3, Kad\u0131k\u00f6y.')).toEqual(['address:Atat\u00fcrk Mahallesi', 'address:G\u00fcl Sokak No: 5/3', 'address:Kad\u0131k\u00f6y']); // REVIEW-B: the district after the address is hidden too
    // ordinary text stays as it is
    for (const t of ['Can you help me write a cover letter?', 'Call me tomorrow if the code fails.', 'my name is not important here', 'My boss wants the report today.',
      'Will this work on Linux?', 'Bug\u00fcn hava \u00e7ok g\u00fczel, deniz kenar\u0131na gidelim.', 'Order 0532 units by 2024.', 'Meeting on 01.02.2024']) expect(kinds(t), t).toEqual([]);
  });

  it('finds companies and addresses', () => {
    expect(kinds('We signed with Northwind Traders GmbH last week.')).toEqual(['company:Northwind Traders GmbH']);
    expect(kinds('I work at Contoso and hate meetings.')).toEqual(['company:Contoso']);
    expect(kinds('Send it to 221B Baker Street, London NW1 6XE.')).toEqual(['address:221B Baker Street', 'address:NW1 6XE']);
    expect(kinds('Ich wohne in der Hauptstrasse 12, 10115 Berlin.')).toEqual(['address:Hauptstrasse 12', 'address:10115 Berlin']);
    expect(kinds('Office: 1600 Pennsylvania Avenue NW, Washington DC 20500')).toEqual(['address:1600 Pennsylvania Avenue NW', 'address:DC 20500']);
    expect(kinds('In 2024 Paris hosted the games.')).toEqual([]);
  });

  it('keeps everything the prompt guard finds', () => {
    expect(kinds('mail me at maria.lopez@example.com or +44 20 7946 0958')).toEqual(['email:maria.lopez@example.com', 'phone:+44 20 7946 0958']);
    expect(kinds('IBAN DE89 3704 0044 0532 0130 00 please')).toEqual(['iban:DE89 3704 0044 0532 0130 00']);
  });

  it('hides terms the user asked for, and shows words the user tapped', () => {
    expect(kinds('Project Falcon ships with falcon-core.', { hide: ['Falcon'] })).toEqual(['custom:Falcon', 'custom:falcon']);
    expect(kinds('my name is Maria Lopez', { show: ['maria lopez'] })).toEqual([]);
    expect(kinds('Maria said hi', { known: [{ kind: 'name', value: 'Maria' }] })).toEqual(['name:Maria']);
  });

  it('never hides a placeholder again', () => {
    expect(kinds('Write to [EMAIL_1] today', { hide: ['EMAIL'] })).toEqual([]);
  });
});

describe('shield: swap and swap back', () => {
  it('gives the same value the same placeholder and restores the answer', () => {
    const text = 'My name is Maria Lopez. Email maria@example.com. Maria Lopez again: maria@example.com';
    const { text: out, map } = shield(text, findPersonal(text), emptyMap());
    expect(out).toBe('My name is [PERSON_1]. Email [EMAIL_1]. [PERSON_1] again: [EMAIL_1]');
    expect(map.entries).toHaveLength(2);
    expect(unshield('Hello [PERSON_1], I wrote to [EMAIL_1]. [PERSON_7] is unknown.', map))
      .toBe('Hello Maria Lopez, I wrote to maria@example.com. [PERSON_7] is unknown.');
  });

  it('keeps numbering across messages of one chat', () => {
    const a = shield('Dear Anna, hi', findPersonal('Dear Anna, hi'), emptyMap());
    const t = 'Dear Bob, and Anna too';
    const b = shield(t, findPersonal(t, { known: a.map.entries }), a.map);
    expect(b.text).toBe('Dear [PERSON_2], and [PERSON_1] too');
    expect(unshield('[PERSON_1] and [PERSON_2]', b.map)).toBe('Anna and Bob');
  });

  it('does not hand out a placeholder the user typed themselves', () => {
    const t = 'Template uses [EMAIL_1]; mine is a@example.com';
    const { text, map } = shield(t, findPersonal(t), emptyMap());
    expect(text).toBe('Template uses [EMAIL_1]; mine is [EMAIL_2]');
    expect(unshield(text, map)).toBe('Template uses [EMAIL_1]; mine is a@example.com');
  });

  it('restores a streamed answer whose placeholder is split across pieces', () => {
    const { map } = shield('my name is Maria Lopez', findPersonal('my name is Maria Lopez'), emptyMap());
    const s = unshieldStream(map);
    const shown = ['Hi [PER', 'SON', '_1], nice', ' [x] and [', 'PERSON_1'].map((p) => s.push(p)).join('') + s.end();
    expect(shown).toBe('Hi Maria Lopez, nice [x] and [PERSON_1');
    const s2 = unshieldStream(map);
    expect(s2.push('a [b')).toBe('a [b');
    expect(s2.push('[PERSON_1]!')).toBe('Maria Lopez!');
  });
});

describe('shield: hints', () => {
  it('suggests a Verified model for secrets and sensitive topics', () => {
    expect(looksSensitive('my therapist said', [])).toBe(true);
    expect(looksSensitive('write a poem', [])).toBe(false);
    expect(looksSensitive('x', [{ kind: 'apiKey', start: 0, end: 1, text: 'x' }])).toBe(true);
  });
  it('summarises what was hidden', () => {
    const t = 'Dear Anna, Dear Bob, write to a@example.com at 221B Baker Street';
    expect(summary(findPersonal(t))).toBe('2 names, an email and an address');
    expect(summary([])).toBe('nothing');
  });
});

describe('S1-ids: names without a cue', () => {
  const names = (t: string) => findPersonal(t).filter((s) => s.kind === 'name').map((s) => s.text);
  it('finds more first names, a capitalised word before a known surname, and a known surname alone in mid-sentence', () => {
    expect(names('ask Kadir about it')).toEqual(['Kadir']);
    expect(names('I met Sinem Y\u0131lmaz yesterday.')).toEqual(['Sinem Y\u0131lmaz']);
    expect(names('Tell Priya Sharma the plan.')).toEqual(['Priya Sharma']);
    expect(names('Please forward this to Rossi tomorrow.')).toEqual(['Rossi']);
    expect(names('Ask Yilmaz about the invoice.')).toEqual(['Yilmaz']);
    expect(names("Yar\u0131n Cengiz'e s\u00f6yle.")).toEqual(['Cengiz']);
    expect(names('Ich habe mit Lukas Weber gesprochen.')).toEqual(['Lukas Weber']);
  });
  it('leaves surnames that are common words, and words at the start of a sentence', () => {
    for (const t of ['The White House said no.', 'We walked in the Green Park.', 'Kara bulutlar geldi.', 'The Long Island trip', 'Write a poem about spring.', 'a silk scarf, ipek gibi'])
      expect(names(t), t).toEqual([]);
  });
});
