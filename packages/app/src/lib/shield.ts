// Shielded mode (S1), on the device: before a message goes to a provider that reads the text, personal data is swapped
// for placeholders ("[EMAIL_1]", "[PERSON_2]"), and the placeholders in the answer are swapped back on the device.
// The provider sees the placeholders only. The map from placeholder to value stays with the chat on this device.
//
// What it finds: everything the prompt guard finds (keys, seed phrases, cards, emails, phones, IBAN, SSN, wallet
// addresses, public IPs), plus names after a cue ("my name is", "Dear", "Dr."), companies with a legal suffix
// ("Acme GmbH") or after "I work at", street addresses, postcodes next to a city, and every term the user asked to hide.
// It does NOT catch everything: a name without a cue, a rare address format, a detail that identifies someone in
// context. The preview lets the user hide more or unhide a word before sending.
import { scan, type GuardKind } from './promptGuard';

export type ShieldKind = GuardKind | 'name' | 'company' | 'address' | 'custom';
export interface Span { kind: ShieldKind; start: number; end: number; text: string }

const TAG: Record<ShieldKind, string> = {
  seed: 'SECRET', privateKey: 'SECRET', apiKey: 'SECRET', password: 'SECRET', card: 'CARD', email: 'EMAIL', phone: 'PHONE',
  iban: 'IBAN', ssn: 'ID_NUMBER', nid: 'ID_NUMBER', wallet: 'WALLET', ip: 'IP', name: 'PERSON', company: 'COMPANY', address: 'ADDRESS', custom: 'HIDDEN',
};
const TAGS = [...new Set(Object.values(TAG))].join('|');
const TOKEN = new RegExp(`\\[(${TAGS})_(\\d{1,4})\\]`, 'g');

export const KIND_WORD: Record<ShieldKind, string> = {
  seed: 'recovery phrase', privateKey: 'private key', apiKey: 'API key', password: 'password', card: 'card number', email: 'email',
  phone: 'phone number', iban: 'IBAN', ssn: 'ID number', nid: 'ID number', wallet: 'wallet address', ip: 'IP address', name: 'name', company: 'company',
  address: 'address', custom: 'hidden word',
};

// A capitalised word that is a name part (not "I", not a sentence word that happens to start a line).
const CAP = String.raw`\p{Lu}[\p{Ll}'’-]{1,30}`;
const NAME = String.raw`${CAP}(?:[ ](?:(?:van|von|de|der|den|da|di|du|le|la|al|bin|ibn)[ ])?${CAP}){0,3}`;
const NOT_NAMES = new Set(['I', 'The', 'A', 'An', 'This', 'That', 'It', 'We', 'You', 'He', 'She', 'They', 'Here', 'There', 'Not', 'Just', 'So', 'Very',
  'Happy', 'Sorry', 'Glad', 'Fine', 'Good', 'Going', 'Looking', 'Trying', 'Working', 'Writing', 'Using', 'Sure', 'All', 'Team', 'Sir', 'Madam', 'Everyone', 'Friends']);
const NAME_CUES: RegExp[] = [
  new RegExp(String.raw`\b(?:[Mm]y name is|[Mm]y name's|[Cc]all me|[Tt]his is|[Nn]ame\s*:|[Ss]igned\s*:?)\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:I am|I'm|I’m)\s+(${NAME})(?=[,.!;\n]|\s+(?:and|from|at|of|here)\b)`, 'gu'),
  new RegExp(String.raw`\b(?:Dear|Hi|Hello|Hey|Thanks|Thank you|Cheers),?\s+(${NAME})(?=[,.!:\n])`, 'gu'),
  new RegExp(String.raw`\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sr|Sra|Herr|Frau|Mme|M)\.?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir)\s+(?:wife|husband|partner|son|daughter|mother|mom|mum|father|dad|brother|sister|friend|boss|manager|colleague|client|patient|doctor|lawyer|landlord|tenant|neighbou?r)(?:,)?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`(?:^|\n)\s*(?:Best|Kind|Warm)?\s*(?:[Rr]egards|[Ss]incerely|[Tt]hanks|[Cc]heers|[Bb]est),?\s*\n\s*(${NAME})\s*(?:$|\n)`, 'gu'),
];
// S1-open: names in other languages, in lower case, and without a cue.
// Turkish letters are folded to ASCII first (one code unit each, so positions do not move): the cues and name lists
// below are written in ASCII and match "Ay\u015fe" as "Ayse". Folding is only for finding: the original text is hidden.
const FOLD: Record<string, string> = { '\u0131': 'i', '\u0130': 'I', '\u015f': 's', '\u015e': 'S', '\u011f': 'g', '\u011e': 'G', '\u00e7': 'c', '\u00c7': 'C', '\u00f6': 'o', '\u00d6': 'O', '\u00fc': 'u', '\u00dc': 'U', '\u00e2': 'a', '\u00ee': 'i', '\u00fb': 'u' };
export function foldText(t: string): string { return t.replace(/[\u0131\u0130\u015f\u015e\u011f\u011e\u00e7\u00c7\u00f6\u00d6\u00fc\u00dc\u00e2\u00ee\u00fb]/g, (c) => FOLD[c]); }
const ANY = String.raw`\p{L}[\p{L}'’-]{1,30}`;
const ANY_NAME = String.raw`${ANY}(?:[ ]${ANY}){0,3}`;
// cues after which a name may be written in lower case (the words after the name are cut at the first common word)
const ANYCASE_CUES: RegExp[] = [
  new RegExp(String.raw`\b(?:my name is|my name's|call me|name\s*:|je m'appelle|me llamo|mi nombre es|ich heisse|ich hei\u00dfe|mein name ist|mi chiamo|mijn naam is|ik heet|me chamo|meu nome e|(?:benim )?adim(?: soyadim)?|ismim|(?:benim )?ismim)\s+(?=(${ANY_NAME}))`, 'giu'),
  new RegExp(String.raw`\b(?:my|our|his|her|their)\s+(?:wife|husband|partner|son|daughter|mother|mom|mum|father|dad|brother|sister|friend|boss|manager|colleague|client|patient|doctor|lawyer|landlord|landlady|tenant|neighbou?r|teacher|girlfriend|boyfriend|fianc\u00e9e?|fiancee?|cousin|uncle|aunt|grandmother|grandfather)(?:,)?\s+(?=(${ANY_NAME}))`, 'giu'),
  new RegExp(String.raw`\b(?:ev sahibim|ev sahibimiz|patronum|mudurum|annem|babam|esim|kocam|karim|oglum|kizim|kardesim|abim|ablam|arkadasim|komsum|doktorum|avukatim|musterim|hocam|ogretmenim|sevgilim|nisanlim|kiracim|sayin|sevgili)\s+(?=(${ANY_NAME}))`, 'giu'),
];
const ANY_NAME_CAP = String.raw`\p{Lu}[\p{Ll}'’-]{1,30}`;
// "Ahmet Bey", "Ayse Hanim": the name before a Turkish title
const TITLE_AFTER = new RegExp(String.raw`(${ANY_NAME_CAP}(?:[ ]${ANY_NAME_CAP}){0,2})\s+(?:Bey|Hanim|Hoca)\b`, 'gu');
// words that end a name read after a cue (English and Turkish, folded, lower case)
const STOP = new Set(('about and or but nor to for with from is was are were be the a an my your his her our their who whom which that this at in on of by because ' +
  'said says told asked wants wanted will would can could has have had does did not no here there today tomorrow yesterday now later back please also too ' +
  'again if when so then i me you he she they we it him them us write send tell call message email text letter really just always never still already ' +
  'sent wrote called lives works is about regarding re asking saying bey hanim hoca ' +
  'et je tu il elle nous vous ou und oder ich du er sie wir ihr y yo el ella e ed io ik jij en of eu ele ela mais pero aber ma maar mas ' +
  've ile icin bir bu su o da de ki mi mu mi ama cunku hakkinda ben sen biz siz onlar bana sana ona lutfen simdi yarin bugun dun mesaj yaz gonder hem ya veya').split(' '));
// common first names and surnames, folded and in lower case. A name here is hidden without a cue; in lower case only
// when it is not also a common word (LOWER_NO), and alone only when it is not a sentence word (ALONE_NO).
const FIRST = new Set(('mehmet ahmet mustafa ali huseyin hasan ibrahim ismail yusuf osman murat omer ramazan halil suleyman abdullah mahmut recep ' +
  'emre burak serkan volkan cem kerem berk efe arda kaan tolga mert oguz eren enes furkan batuhan alper sinan levent tuncay bulent orhan erkan hakan ' +
  'gokhan selim kemal fatih caglar onur baris ozgur umut deniz can emir ugur yigit erdem ' +
  'fatma ayse emine hatice zeynep elif merve esra busra ozlem gulsen sule selin ceren gizem ebru seda derya pinar irem ilayda yasemin dilek sevgi hulya ' +
  'aylin gamze emel nazli melike tugba kubra sibel aysegul songul filiz leyla meryem sevda tuba hande duygu ece buse damla gul nur ' +
  'james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony donald steven paul andrew joshua kenneth ' +
  'kevin brian george edward ronald timothy jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin samuel ' +
  'gregory alexander patrick raymond dennis tyler aaron jose henry adam douglas nathan peter zachary kyle noah ethan jeremy liam oliver elijah lucas ' +
  'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley kimberly emily donna michelle ' +
  'dorothy amanda melissa deborah stephanie rebecca sharon laura cynthia kathleen amy shirley angela helen anna brenda pamela nicole emma samantha ' +
  'katherine christine rachel catherine carolyn janet ruth maria heather diane julie joyce olivia kelly christina lauren joan evelyn judith megan ' +
  'cheryl andrea hannah martha jacqueline gloria ann teresa kathryn sara janice alice abigail julia judy sophia isabella charlotte mia amelia ava ' +
  'carlos juan luis miguel pedro pablo sofia lucia ana mohammed muhammad ahmed fatima omar hans klaus pierre marie giulia marco luca ' +
  // S1-ids: more Turkish names, and common names from Europe, the Arab world, India and East Asia
  'kadir cengiz tarik hilal sinem ozan koray baran berkay cagri hamza yasin kubilay sedat necati nihat erol ercan cihan serdar bayram metin ferhat ' +
  'ilker ilknur nermin nesrin serpil sevim gonul hacer havva eda ezgi melis ipek asli berna burcu didem gozde hazal ozge pelin simge tugce yagmur ' +
  'zehra rabia betul aleyna ecrin defne asya nehir miray beren kemal tuncer saadet sevil nurcan ' +
  'lukas leon finn jonas felix maximilian lena lea jana katharina sabine ursula petra monika andreas stefan wolfgang juergen jurgen uwe frank dirk ' +
  'jean michel philippe alain nicolas francois isabelle nathalie sylvie camille chloe manon antoine ' +
  'javier alejandro diego sergio jorge manuel antonio francisco carmen elena isabel pilar giuseppe giovanni francesco alessandro matteo lorenzo ' +
  'chiara francesca joao tiago rafael beatriz mariana ines youssef hassan khaled layla aisha noor ' +
  'rahul amit priya anjali arjun rohit sanjay vikram deepak neha pooja pieter sanne daan bram ivan dmitri sergei olga natasha anastasia').split(' '));
const LOWER_NO = new Set('can deniz umut gul nur emir ugur yigit erdem onur baris ozgur gizem ebru seda derya pinar yasemin dilek sevgi hulya gamze emel nazli filiz ramazan sevda duygu damla adam ana ava sara gary ipek ezgi yagmur simge ozan cihan bayram asli eda frank jan jean pilar noor defne asya nehir'.split(' '));
const ALONE_NO = new Set(['can', 'adam', 'ana', 'nur', 'gul', 'deniz', 'umut']);
const SURNAMES = new Set(('yilmaz kaya demir sahin celik yildiz yildirim ozturk aydin ozdemir arslan dogan kilic aslan cetin kara koc kurt ozkan simsek ' +
  'polat korkmaz ozcan erdogan cakir yavuz acar aktas guler yalcin gunes bozkurt bulut keskin unal turan ozer isik kaplan avci sari tekin tas kose yuksel ' +
  'ates aksoy inci ince altun altin gok kocak akin ucar karaca tuna akbulut sonmez ergin gunay tasdemir karakaya bilgin ekinci ' +
  'rossi russo ferrari esposito bianchi romano colombo ricci marino greco sanchez perez gomez diaz fernandez dubois durand leroy moreau laurent ' +
  'lefebvre bernard jansen bakker visser kowalski nowak wisniewski ivanov petrov smirnov kumar sharma singh patel gupta nguyen tran pham ' +
  'wang zhang liu chen huang choi ' +
  'smith johnson williams brown jones garcia miller davis rodriguez martinez hernandez lopez gonzalez wilson anderson taylor moore jackson martin lee ' +
  'thompson white harris clark lewis robinson walker young allen king wright scott hill green adams baker nelson carter mitchell roberts turner phillips ' +
  'campbell parker evans edwards collins stewart morris murphy cook rogers morgan cooper peterson reed bailey kelly howard ward cox richardson wood ' +
  'watson brooks bennett gray james hughes price sanders myers long ross foster mueller muller schmidt schneider fischer weber meyer wagner becker').split(' '));
// words that start a sentence before a name ("Ask Yilmaz"), and surnames that are also common words (taken alone only
// after a first name)
const BEFORE_NAME = new Set('ask meet thank thanks hi hello hey dear cc mr mrs ms dr prof sayin merhaba selam sor tesekkurler'.split(' '));
const SURNAME_WORDS = new Set('white young long green king wood cook price gray hill baker ward reed brooks long james martin lee kelly scott'.split(' '));
const WORD = /\p{L}[\p{L}'’-]*/gu;
/** "Demir'e" -> "Demir" (a Turkish case ending after an apostrophe); "O'Brien" stays. */
function baseWord(w: string): string { return w.replace(/(?<=\p{L}{2})['’]\p{Ll}{1,5}$/u, ''); }
function cutAtStop(words: string[]): string[] {
  const out: string[] = [];
  const capital = /^\p{Lu}/u.test(words[0] ?? ''); // "Sam Ortiz agreed": a name written with capitals ends at the first lower-case word
  for (const w of words) { const b = baseWord(w).toLowerCase(); if (STOP.has(b) || NOT_NAMES.has(baseWord(w)) || (capital && !/^\p{Lu}/u.test(w))) break; out.push(w); if (baseWord(w) !== w) break; }
  return out;
}
/** Names after a cue that allows lower case, and names from the first-name list without a cue. `folded` = foldText(text). */
function moreNames(text: string, folded: string): Span[] {
  const out: Span[] = [];
  const push = (at: number, words: string[]) => {
    if (!words.length) return;
    const last = words.length - 1; words[last] = baseWord(words[last]);
    const v = words.join(' ');
    if (v.length >= 2) out.push({ kind: 'name', start: at, end: at + v.length, text: text.slice(at, at + v.length) });
  };
  for (const re of ANYCASE_CUES) for (const m of folded.matchAll(re)) {
    push(m.index + m[0].length, cutAtStop(m[1].split(' '))); // the name is in a lookahead: the next cue may sit inside it
  }
  for (const m of folded.matchAll(TITLE_AFTER)) push(m.index, m[1].split(' ').filter((w) => !NOT_NAMES.has(w)));
  const words = [...folded.matchAll(WORD)];
  for (let i = 0; i < words.length; i++) {
    const w = words[i][0], b = baseWord(w), low = b.toLowerCase(), cap = /^\p{Lu}/u.test(b);
    if (!FIRST.has(low) || (!cap && LOWER_NO.has(low))) {
      // S1-ids: a capitalised word before a known surname ("Sinem Yilmaz"), or a known surname alone in mid-sentence
      if (!cap) continue;
      const next = words[i + 1], nb = next && baseWord(next[0]);
      const joined = next && folded.slice(words[i].index + w.length, next.index) === ' ' && b === w;
      if (joined && /^\p{Lu}/u.test(nb!) && SURNAMES.has(nb!.toLowerCase()) && !STOP.has(low) && !NOT_NAMES.has(b) && !BEFORE_NAME.has(low) && !SURNAMES.has(low)) {
        push(words[i].index, [w, next[0]]); i++; continue;
      }
      const start = !/[^\s]/.test(folded.slice(Math.max(0, words[i].index - 3), words[i].index)) && /(?:^|[.!?:;\n"(\u201c]\s*)$/.test(folded.slice(0, words[i].index));
      if (SURNAMES.has(low) && !start && !SURNAME_WORDS.has(low)) { // "Kurt Vonnegut": a capitalised word after it belongs to it
        const take2 = joined && /^\p{Lu}/u.test(nb!) && !STOP.has(nb!.toLowerCase()) && !NOT_NAMES.has(nb!) ? [w, next[0]] : [w];
        push(words[i].index, take2); i += take2.length - 1;
      }
      continue;
    }
    const take = [w];
    for (let j = i + 1; j < words.length && take.length < 3 && baseWord(take[take.length - 1]) === take[take.length - 1]; j++) {
      const n = words[j][0], nb = baseWord(n), gap = folded.slice(words[j - 1].index + words[j - 1][0].length, words[j].index);
      if (gap !== ' ') break;
      const nCap = /^\p{Lu}/u.test(nb);
      if (SURNAMES.has(nb.toLowerCase()) && (nCap || !cap) || (cap && nCap && !NOT_NAMES.has(nb) && !STOP.has(nb.toLowerCase()))) take.push(n); else break;
    }
    if (take.length === 1 && ALONE_NO.has(low)) continue;
    push(words[i].index, take);
    i += take.length - 1;
  }
  return out;
}

const SUFFIX = String.raw`(?:Inc|Ltd|LLC|LLP|PLC|GmbH|AG|SA|SAS|SARL|BV|NV|Oy|AB|AS|ApS|Srl|SpA|SL|KK|Pty|Corp|Corporation|Co|Company|Holdings|Group|Labs|Technologies)\b\.?`;
const COMPANY = [
  new RegExp(String.raw`\b((?:${CAP}|[A-Z0-9]{2,12})(?:[ &](?:${CAP}|[A-Z0-9]{2,12})){0,3},?\s${SUFFIX})`, 'gu'),
  new RegExp(String.raw`\b(?:I work (?:at|for)|we work (?:at|for)|employed (?:at|by)|my company,?|our company,?|my employer,?|our startup,?|my startup,?)\s+((?:${CAP}|[A-Z0-9]{2,12})(?:[ ](?:${CAP}|[A-Z0-9]{2,12})){0,2})`, 'gu'),
];
const STREET = String.raw`(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Square|Sq|Terrace|Close|Crescent|Parkway|Highway|Hwy)\.?`;
const ADDRESS = [
  // 221B Baker Street, 1600 Pennsylvania Avenue NW, Apt 4
  new RegExp(String.raw`\b\d{1,5}[A-Za-z]?\s+(?:${CAP}\s){1,3}${STREET}(?:\s(?:NE|NW|SE|SW|N|S|E|W)\b)?(?:,?\s(?:Apt|Apartment|Suite|Unit|Flat)\.?\s?[0-9A-Za-z-]{1,6})?`, 'gu'),
  // Hauptstrasse 12, Keizersgracht 123, Rue de Rivoli 5 / 5 rue de Rivoli, Via Roma 10, Calle Mayor 3
  new RegExp(String.raw`\b(?:\p{Lu}[\p{Ll}]{2,30}(?:straße|strasse|str\.|weg|gasse|platz|allee|gracht|straat|laan|plein|vej|gatan|gata|veien|katu|tie)|(?:Rue|Avenue|Boulevard|Via|Viale|Piazza|Calle|Avenida|Rua|Plaza|Paseo)(?:\s(?:de|del|da|do|des|du|la|le|di|della))*\s${CAP})\s\d{1,5}[a-zA-Z]?\b`, 'gu'),
  new RegExp(String.raw`\b\d{1,5},?\s(?:rue|avenue|boulevard|chemin|place|allée|impasse)\s(?:(?:de|du|des|la|le|l')\s?)*${CAP}`, 'gu'),
  // UK postcode, US ZIP after a state code, 4-5 digit postcode before a city
  /\b[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}\b/g,
  /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s\d{5}(?:-\d{4})?\b/g,
  new RegExp(String.raw`(?<![\d.,-])(?!(?:19|20)\d\d\b)\d{4,5}\s${CAP}(?![\d])`, 'gu'), // not a year: "in 2024 Paris"
  // S1-open: Turkish addresses (matched on folded text): Ataturk Mahallesi, Gul Sokak No: 5/3, Istiklal Caddesi 12
  new RegExp(String.raw`(?:(?!(?:Adresim|Adresimiz|Adres|Address|My|Our)\b)${CAP}\s){1,3}(?:Mahallesi|Mah\.|Sokak|Sokagi|Sk\.|Sok\.|Caddesi|Cad\.|Cd\.|Bulvari|Blv\.)(?:,?\s(?:No\s?:?\s?)?\d{1,5}(?:\/\d{1,4})?)?`, 'gu'),
];

function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function cueSpans(text: string, folded: string, res: RegExp[], kind: ShieldKind): Span[] {
  const out: Span[] = [];
  for (const re of res) for (const m of folded.matchAll(re)) {
    const value = (m[1] ?? m[0]).trim();
    const at = m.index + m[0].indexOf(value);
    if (kind === 'name') {
      const words = value.split(' ');
      while (words.length && NOT_NAMES.has(words[words.length - 1])) words.pop();
      if (!words.length || NOT_NAMES.has(words[0])) continue;
      words[words.length - 1] = baseWord(words[words.length - 1]);
      const v = words.join(' ');
      out.push({ kind, start: at, end: at + v.length, text: text.slice(at, at + v.length) });
    } else out.push({ kind, start: at, end: at + value.length, text: text.slice(at, at + value.length) });
  }
  return out;
}

export interface FindOptions {
  /** words or phrases the user always wants hidden (names, company, project), from the vault */
  hide?: string[];
  /** words the user tapped to show (never hidden in this message) */
  show?: string[];
  /** values already hidden earlier in this chat: hidden again wherever they appear */
  known?: { kind: ShieldKind; value: string }[];
}

/** Personal data in `text`, sorted, without overlaps (on overlap the longer span wins). */
export function findPersonal(text: string, opts: FindOptions = {}): Span[] {
  const found: Span[] = scan(text).map((f) => ({ kind: f.kind, start: f.start, end: f.end, text: text.slice(f.start, f.end) }));
  const folded = foldText(text);
  found.push(...cueSpans(text, folded, NAME_CUES, 'name'), ...cueSpans(text, folded, COMPANY, 'company'), ...cueSpans(text, folded, ADDRESS, 'address'), ...moreNames(text, folded));
  const literal = (list: { kind: ShieldKind; value: string }[]) => {
    for (const { kind, value: term } of list) {
      const t = term.trim();
      if (t.length < 2) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(t)}(?![\\p{L}\\p{N}_])`, 'giu');
      for (const m of text.matchAll(re)) found.push({ kind, start: m.index, end: m.index + m[0].length, text: m[0] });
    }
  };
  // a name or company found once is hidden wherever else it appears in the message ("Maria Lopez ... Maria Lopez")
  const cued = found.filter((f) => f.kind === 'name' || f.kind === 'company').map((f) => ({ kind: f.kind, value: f.text }));
  literal([...(opts.known ?? []).filter((k) => k.kind !== 'seed' && k.kind !== 'privateKey'), ...cued]);
  literal((opts.hide ?? []).map((t) => ({ kind: 'custom' as const, value: t })));
  const show = new Set((opts.show ?? []).map((s) => s.trim().toLowerCase()));
  // placeholders already in the text are never hidden again
  for (const m of text.matchAll(TOKEN)) found.push({ kind: 'custom', start: m.index, end: m.index + m[0].length, text: '\u0000' });
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: Span[] = [];
  for (const f of found) {
    const prev = out[out.length - 1];
    if (prev && f.start < prev.end) {
      const longer = f.end - f.start > prev.end - prev.start ? f : prev;
      // a placeholder already in the text: the longer one wins, as before. Two finds: merge them, so no part of
      // either stays in the clear ("Ann Lee" + "Lee Park" hides "Ann Lee Park", not "Ann " + a placeholder)
      if (f.text === '\u0000' || prev.text === '\u0000') out[out.length - 1] = longer;
      else if (f.end > prev.end) out[out.length - 1] = { kind: longer.kind, start: prev.start, end: f.end, text: text.slice(prev.start, f.end) };
      continue;
    }
    out.push(f);
  }
  return out.filter((s) => s.text !== '\u0000' && !show.has(s.text.toLowerCase()));
}

/** Placeholder <-> value for one chat. Kept on the device (in the vault with the chat), never sent. */
export interface ShieldMap { entries: { token: string; kind: ShieldKind; value: string }[] }

export function emptyMap(): ShieldMap { return { entries: [] }; }

function norm(v: string): string { return v.replace(/\s+/g, ' ').trim().toLowerCase(); }

/** The text the provider will see, and the map grown with any new values. Same value, same placeholder. */
export function shield(text: string, spans: Span[], map: ShieldMap): { text: string; map: ShieldMap } {
  const entries = [...map.entries];
  const inText = new Set([...text.matchAll(TOKEN)].map((m) => m[0]));
  const taken = (t: string) => inText.has(t) || entries.some((x) => x.token === t);
  let out = '', at = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue;
    let e = entries.find((x) => norm(x.value) === norm(s.text));
    if (!e) {
      const tag = TAG[s.kind];
      let n = entries.filter((x) => x.token.startsWith(`[${tag}_`)).length + 1;
      // the user's own text already says "[EMAIL_1]", or an earlier message skipped a number for that reason:
      // never hand out a placeholder twice
      while (taken(`[${tag}_${n}]`)) n++;
      e = { token: `[${tag}_${n}]`, kind: s.kind, value: s.text };
      entries.push(e);
    }
    out += text.slice(at, s.start) + e.token;
    at = s.end;
  }
  return { text: out + text.slice(at), map: { entries } };
}

/** Put the values back into an answer. Placeholders this chat did not hand out stay as they are. */
export function unshield(text: string, map: ShieldMap): string {
  if (!map.entries.length) return text;
  const byToken = new Map(map.entries.map((e) => [e.token, e.value]));
  return text.replace(TOKEN, (t) => byToken.get(t) ?? t);
}

/**
 * For a streamed answer: feed each piece, get back the text that is safe to show. A placeholder cut in half
 * ("[EMA" then "IL_1]") is held back until it is complete; `end()` returns what is left.
 */
export function unshieldStream(map: ShieldMap): { push(piece: string): string; end(): string } {
  let held = '';
  const maxTok = 16; // "[ID_NUMBER_9999]"
  return {
    push(piece: string) {
      held += piece;
      const open = held.lastIndexOf('[');
      let cut = held.length;
      if (open >= 0 && held.length - open <= maxTok && !held.slice(open).includes(']') && new RegExp(`^\\[(?:[A-Z_]*|(?:${TAGS})_\\d*)$`).test(held.slice(open))) cut = open;
      const ready = held.slice(0, cut);
      held = held.slice(cut);
      return unshield(ready, map);
    },
    end() { const r = unshield(held, map); held = ''; return r; },
  };
}

/** Kinds that suggest a Verified model is the better choice (the provider would read the rest of the message). */
const SENSITIVE_WORDS = /\b(?:diagnos\w*|symptom\w*|prescri\w*|medication|therapy|therapist|depress\w*|anxiety|suicid\w*|pregnan\w*|HIV|cancer|lawsuit|lawyer|attorney|divorce|custody|arrest\w*|criminal|immigration|visa status|asylum|salary|tax return|debt|bankrupt\w*|password|passport|social security|medical record|blood test|sexual\w*|abortion)\b/i;
const SECRET_KINDS = new Set<ShieldKind>(['seed', 'privateKey', 'apiKey', 'password']);

/** True when the message looks sensitive enough to suggest a Verified model instead. */
export function looksSensitive(text: string, spans: Span[]): boolean {
  return spans.some((s) => SECRET_KINDS.has(s.kind)) || SENSITIVE_WORDS.test(text);
}

/** "2 names, an email and an address" for the preview line. */
export function summary(spans: Span[]): string {
  const counts = new Map<ShieldKind, number>();
  for (const s of spans) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const parts = [...counts].map(([k, n]) => (n > 1 ? `${n} ${KIND_WORD[k]}${KIND_WORD[k].endsWith('s') ? 'es' : 's'}` : `${/^[aeiouAEIOU]/.test(KIND_WORD[k]) ? 'an' : 'a'} ${KIND_WORD[k]}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing';
}
