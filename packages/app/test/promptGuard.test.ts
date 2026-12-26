import { describe as group, it, expect } from 'vitest';
import { scan, redact, describe, luhn } from '../src/lib/promptGuard.ts';

const kinds = (t: string) => scan(t).map((f) => f.kind);
// The standard all-"abandon" test vector and a random valid-looking 24-word phrase.
const SEED12 = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SEED24 = 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';

group('prompt guard', () => {
  it('finds recovery phrases, also numbered or across lines', () => {
    expect(kinds(`my wallet words: ${SEED12} please help`)).toEqual(['seed']);
    expect(kinds(SEED24)).toEqual(['seed']);
    expect(scan(SEED24)[0].hint).toBe('24 words');
    const numbered = SEED12.split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n');
    expect(kinds(numbered)).toEqual(['seed']);
  });
  it('does not flag ordinary English', () => {
    expect(kinds('Can you help me write a short story about a cat who wants to travel the world and find a new home?')).toEqual([]);
    expect(kinds('The quick brown fox jumps over the lazy dog near the river bank at sunset today.')).toEqual([]);
  });
  it('finds private keys', () => {
    expect(kinds('key 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318')).toEqual(['privateKey']);
    expect(kinds('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----')).toEqual(['privateKey']);
    expect(kinds('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----')).toEqual(['privateKey']);
  });
  it('finds API keys and tokens', () => {
    for (const k of ['sk-proj-abcdefghijklmnopqrstuvwxyz012345', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'AKIAIOSFODNN7EXAMPLE', 'AIzaSyA-abcdefghijklmnopqrstuvwxyz01234', 'xoxb-123456789012-abcdefghij', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'])
      expect(kinds(`token: ${k}`), k).toEqual(['apiKey']);
    expect(scan('sk-proj-abcdefghijklmnopqrstuvwxyz012345')[0].hint).toBe('sk-pro…');
  });
  it('finds card numbers only when the checksum is valid', () => {
    expect(kinds('card 4242 4242 4242 4242 exp 12/28')).toEqual(['card']);
    expect(kinds('5555-5555-5555-4444')).toEqual(['card']);
    expect(scan('4242424242424242')[0].hint).toBe('ending 4242');
    expect(kinds('order 4242 4242 4242 4241')).toEqual([]); // fails Luhn
    expect(kinds('call 0000000000000000')).toEqual([]);
    expect(kinds('timestamp 1734612345678 and 1.2345678901234567')).toEqual([]);
    expect(luhn('79927398713')).toBe(true);
  });
  it('finds emails without showing them in full', () => {
    const f = scan('write to jane.doe+x@mail.example today');
    expect(f.map((x) => x.kind)).toEqual(['email']);
    expect(f[0].hint).toBe('j…@mail.example');
  });
  it('redacts every finding and keeps the rest', () => {
    const t = `email a@b.example card 4242424242424242 key sk-abcdefghijklmnopqrstuvwxyz and ${SEED12}.`;
    const r = redact(t, scan(t));
    expect(r).toBe('email [email removed] card [card number removed] key [API key removed] and [recovery phrase removed].');
    expect(scan(r)).toEqual([]);
  });
  it('describes findings in plain words', () => {
    expect(describe(scan('a@b.example and 4242424242424242'))).toBe('an email address and a card number');
    expect(describe(scan('a@b.example c@d.example'))).toBe('2 email addresses');
  });
  it('is fast on long input', () => {
    const big = 'lorem ipsum dolor 1234 '.repeat(20000) + SEED12;
    const t0 = performance.now();
    scan(big);
    expect(performance.now() - t0).toBeLessThan(300);
  });

  it('finds IBANs only when the mod-97 check passes', () => {
    expect(kinds('pay to GB82 WEST 1234 5698 7654 32 today')).toEqual(['iban']);
    expect(kinds('DE89370400440532013000')).toEqual(['iban']);
    expect(scan('GB82 WEST 1234 5698 7654 32')[0].hint).toBe('GB… ending 5432');
    expect(kinds('GB82 WEST 1234 5698 7654 33')).toEqual([]);
  });
  it('finds US Social Security numbers in the dashed form, not impossible ranges', () => {
    expect(kinds('my SSN is 123-45-6789')).toEqual(['ssn']);
    for (const n of ['000-12-3456', '666-12-3456', '912-12-3456', '123-00-4567', '123-45-0000']) expect(kinds(n), n).toEqual([]);
  });
  it('finds phone numbers in clear formats, not dates or versions', () => {
    for (const t of ['+1 415 555 2671', '+44 20 7946 0958', '(415) 555-2671', '415-555-2671', '+49 (30) 1234567'])
      expect(kinds(`call me at ${t} tomorrow`), t).toEqual(['phone']);
    for (const t of ['on 2026-12-19 at 10:30', 'version 1.2.3', 'order 12345678', 'ISBN 978-3-16-148410-0', 'between 100-200 people'])
      expect(kinds(t), t).toEqual([]);
  });
  it('finds wallet addresses with valid checksums', () => {
    expect(kinds('send to 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed')).toEqual(['wallet']);
    expect(kinds('send to 0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed')).toEqual(['wallet']);
    expect(kinds('send to 0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed')).toEqual([]); // broken checksum
    expect(kinds('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toEqual(['wallet']);
    expect(kinds('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa and 3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toEqual(['wallet', 'wallet']);
    expect(kinds('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb')).toEqual([]);
  });
  it('finds public IPv4 addresses, not private ones or version numbers', () => {
    expect(kinds('my server is 8.8.4.4')).toEqual(['ip']);
    expect(scan('8.8.4.4')[0].hint).toBe('8.8.…');
    for (const t of ['192.168.1.1', '10.0.0.1', '127.0.0.1', '172.20.1.1', '999.1.1.1', 'v1.2.3', '1.2.3.4.5', '01.2.3.4'])
      expect(kinds(t), t).toEqual([]);
  });
  it('redacts the new kinds and describes them', () => {
    const t = 'IBAN GB82 WEST 1234 5698 7654 32, phone +1 415 555 2671';
    const f = scan(t);
    expect(redact(t, f)).toBe('IBAN [IBAN removed], phone [phone number removed]');
    expect(describe(f)).toBe('a bank account number (IBAN) and a phone number');
  });

  // U-guardgap: forms the guard missed until 2026-12-21
  const W = SEED24.split(' ').slice(0, 12);
  it('finds recovery phrases in every common layout', () => {
    const forms = [JSON.stringify(W), JSON.stringify(W, null, 4), W.map((w, i) => `${i + 1}: ${w}`).join('\n'), W.map((w) => `* ${w}`).join('\n'), W.join(' / '),
      W.map((w, i) => `#${i + 1} ${w}`).join('\n'), W.map((w, i) => `| ${i + 1} | ${w} |`).join('\n'), W.join('\u00a0'), W.join(' ').toUpperCase()];
    for (const f of forms) expect(kinds(f), f).toEqual(['seed']);
  });
  it('keeps offsets right after letters that grow when lowercased', () => {
    const t = `${'İ'.repeat(30)} ${W.join(' ')} son`;
    expect(redact(t, scan(t))).toBe(`${'İ'.repeat(30)} [recovery phrase removed] son`);
  });
  it('does not take repeated words in code for a phrase', () => {
    expect(kinds('check(0); // `false` check(1); // `false` check(2); // `true` '.repeat(6))).toEqual([]);
  });
  it('leaves the label before a phrase alone', () => {
    const t = `phrase: ${W.join(' ')}`;
    expect(redact(t, scan(t))).toBe('phrase: [recovery phrase removed]');
  });
  it('finds PGP keys, cut-off PEM blocks and wallet private keys', () => {
    for (const k of ['-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBF\n-----END PGP PRIVATE KEY BLOCK-----', '-----BEGIN RSA PRIVATE' + ' KEY-----\nMIIEpAIBAAKCAQEA', 'xprv' + '9s21'.repeat(27).slice(0, 107), 'ed25519:' + '3aB'.repeat(29), JSON.stringify(Array.from({ length: 64 }, (_, i) => i * 3)), '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ'])
      expect(kinds(k), k).toEqual(['privateKey']);
    expect(kinds('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTK')).toEqual([]); // broken checksum
    expect(kinds('ed25519:' + '3aB'.repeat(14))).toEqual([]); // a public key
  });
  it('finds more token formats and the r0 sync code', () => {
    const x = 'aB1c'.repeat(9);
    for (const k of [`sk_${'test'}_${x}`, `hf_${x}`, `npm_${x}`, `gsk_${x}`, `whsec_${x}`, `cpk_${x}.${x}`, `xai-${x}`, `SG.${x}.${x}`, '123456789:AA' + 'aB1'.repeat(11), 'r0sync-' + Array(13).fill('ab2c').join('-')])
      expect(kinds(`use ${k} now`), k).toEqual(['apiKey']);
  });
  it('finds passwords in links, settings files and sentences, not in code', () => {
    const t = 'postgres://admin:hunter2pass@db.example.com:5432/x';
    expect(redact(t, scan(t))).toBe('[password removed]:5432/x');
    for (const p of ['DB_PASSWORD=correcthorse99', 'my password is Correct-Horse-9.', '"password": "tr0ub4dor&3"', 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY']) expect(kinds(p), p).toEqual(['password']);
    for (const p of ['password: string', 'function f(sharedSecret: Uint8Array, x)', 'const password = process.env.DB_PASS2', 'password = getSecret1(name)', 'the password is required', 'password=${DB_PASS_1}', 'How long should a password be in 2026?', 'https://example.com:8080/a@b']) expect(kinds(p), p).toEqual([]);
  });
  it('reads an IBAN by its country length, a card before a full stop, and other spaces', () => {
    const t = 'DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX';
    expect(redact(t, scan(t))).toBe('[IBAN removed] BIC COBADEFFXXX');
    expect(kinds('gb82 west 1234 5698 7654 32 today')).toEqual(['iban']);
    expect(kinds('TR33 0006 1005 1978 6457 8413 26')).toEqual(['iban']);
    expect(kinds('Card: 4242 4242 4242 4242.')).toEqual(['card']);
    expect(kinds('4242\u00a04242\u00a04242\u00a04242')).toEqual(['card']);
  });
  it('is not slow on hostile input', () => {
    for (const s of [('-----BEGIN PRIVATE' + ' KEY-----').repeat(3000), 'a://b:'.repeat(30000), '[' + '1,'.repeat(100000), 'password is '.repeat(20000), 'sk-'.repeat(50000), 'DE89 '.repeat(40000), '1 '.repeat(100000)]) {
      const t0 = performance.now(); scan(s);
      expect(performance.now() - t0, s.slice(0, 20)).toBeLessThan(1500);
    }
  });
});

group('S1-ids: national ID numbers and cued phones', () => {
  const found = (t: string) => scan(t).map((f) => `${f.kind}:${t.slice(f.start, f.end)}`);
  it('takes ID numbers whose check digits are right', () => {
    for (const [t, v] of [['TC 10000000146', '10000000146'], ['PESEL 44051401359', '44051401359'], ['CPF 111.444.777-35', '111.444.777-35'], ['DNI 12345678Z', '12345678Z'],
      ['NIE X1234567L', 'X1234567L'], ['CF RSSMRA85T10A562S', 'RSSMRA85T10A562S'], ['NIR 2 55 08 14 168 025 38', '2 55 08 14 168 025 38'], ['id 11010519491231002X', '11010519491231002X'],
      ['pnr 811228-9874', '811228-9874'], ['hetu 131052-308T', '131052-308T'], ['rrn 93.05.18-223.61', '93.05.18-223.61'], ['uid 2341 2341 2346', '2341 2341 2346'],
      ['sin 046 454 286', '046 454 286'], ['nino AB 12 34 56 C', 'AB 12 34 56 C']]) expect(found(t), t).toEqual([`nid:${v}`]);
  });
  it('leaves numbers with wrong check digits and plain amounts', () => {
    for (const t of ['order 10000000147 shipped', 'total 1234567890 units', 'ref 12345678A', 'CF RSSMRA85T10A562T', 'pnr 811228-9875', 'invoice 2341 2341 2345', 'it costs 046 454 287'])
      expect(found(t), t).toEqual([]);
  });
  it('takes any number-like token after an ID cue, in several languages', () => {
    expect(found('My passport number is U12345678 and it expires soon')).toEqual(['nid:U12345678']);
    expect(found('kimlik numaram 12345678901 tamam')).toEqual(['nid:12345678901']);
    expect(found('Pasaport no: U 1234567')).toEqual(['nid:U 1234567']);
    expect(found('Mein Personalausweis: L01X00T47')).toEqual(['nid:L01X00T47']);
    expect(found('my SSN is 123-45-6789')).toEqual(['ssn:123-45-6789']);
    expect(found('the id card is lost')).toEqual([]);
  });
  it('takes a phone number without a leading 0 after a cue only', () => {
    expect(found('my phone is 532 000 00 01')).toEqual(['phone:532 000 00 01']);
    expect(found('cep telefonum: 5320000001')).toEqual(['phone:5320000001']);
    expect(found('call me at (532) 000 0001')).toEqual(['phone:(532) 000 0001']);
    expect(found('we sold 532 000 00 01 units')).toEqual([]);
  });
});

// FREE-day (owner): the warning said 13 words for a 12-word phrase: a list word next to it ("test", "please") was
// counted. The checksum finds the phrase itself; without one, no count that no phrase has is named.
group('prompt guard: the length of a recovery phrase', async () => {
  const { generateMnemonic } = await import('@scure/bip39');
  const { wordlist } = await import('@scure/bip39/wordlists/english');
  const { checksumOk } = await import('../src/lib/promptGuard.ts');
  const one = (t: string) => { const f = scan(t).filter((x) => x.kind === 'seed'); expect(f, t).toHaveLength(1); return { hint: f[0].hint, text: t.slice(f[0].start, f[0].end) }; };
  it('a 12- or 24-word phrase with list words next to it is counted as 12 or 24, and the phrase is marked whole', () => {
    for (let k = 0; k < 40; k++) for (const [bits, n] of [[128, 12], [256, 24]] as const) {
      const p = generateMnemonic(wordlist, bits);
      expect(checksumOk(p.split(' '))).toBe(true);
      for (const t of [`test ${p}`, `${p} please`, `check ${p} please`, `my wallet seed ${p}`, `Here is my recovery phrase ${p}. Is it valid?`, p])
        { const f = one(t); expect(f.hint, t).toBe(`${n} words`); expect(f.text.includes(p), t).toBe(true); expect(f.text.split(/\s+/).length - n, t).toBeLessThanOrEqual(3); }
    }
    expect(one(`test ${SEED12} please`)).toEqual({ hint: '12 words', text: SEED12 }); // the standard test vector
  });
  // Known limit: three or more list words in a row next to a 12-word phrase ("can you check ...") hold a 15-word
  // checksum about 1 time in 16; the longest stretch wins because a 24-word phrase holds 12-word stretches by chance.
  it('a run with no valid checksum: all of it is marked, the hint never names an impossible count', () => {
    const P = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    expect(one(`${P} please`).hint).toBe('at least 12 words');
    expect(one(`${P} please`).text).toBe(`${P} please`);
    expect(one(P).hint).toBe('12 words');
    expect(checksumOk(P.split(' '))).toBe(false);
    expect(checksumOk(['abandon'])).toBe(false);
  });
});
