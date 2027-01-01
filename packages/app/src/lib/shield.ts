// Shielded mode (S1), on the device: before a message goes to a provider that reads the text, personal data is swapped
// for placeholders ("[EMAIL_1]", "[PERSON_2]"), and the placeholders in the answer are swapped back on the device.
// The provider sees the placeholders only. The map from placeholder to value stays with the chat on this device.
//
// What it finds: everything the prompt guard finds (keys, seed phrases, cards, emails, phones, IBAN, SSN, wallet
// addresses, public IPs), plus names after a cue ("my name is", "Dear", "Dr.", "To:", "our CEO", "meeting with"),
// companies with a legal suffix ("Acme GmbH") or after "I work at", street addresses, postcodes next to a city, a date
// of birth after a cue, account names (profile links, @names, "my username is"), and every term the user asked to hide.
// REVIEW-B: once the word lists are loaded (loadShieldWords), also a capitalised word in the middle of a sentence that
// is not an ordinary word, place, month, language, nationality, brand, product or token ("owes her supplier Tunde
// money"): hidden as "maybe a name". Not in German text, text written all in capitals, or code.
// REVIEW-C: a name after a cue ends at the first ordinary word, also in small letters; a word that is no ordinary word
// at the start of an English sentence counts whatever follows it; and in small letters, a word on the (Wikidata) name
// lists that is no English word is hidden as maybe a name, a word that is both only next to a person cue or verb, and
// a word on no list only in a person's place (lowerNames).
// It does NOT catch everything: a rare name in small letters outside a person's place, a name that is also a common
// word, a rare address format, a detail that identifies someone in context. The preview lets the user hide more or
// unhide a word before sending; in a message written in small letters any word can be tapped to hide it.
import { scan, type GuardKind } from './promptGuard';

export type ShieldKind = GuardKind | 'name' | 'company' | 'address' | 'birthdate' | 'handle' | 'custom';
export interface Span { kind: ShieldKind; start: number; end: number; text: string; /** REVIEW-B: a capitalised word that may be a name (hidden; the preview says so) */ maybe?: true }

const TAG: Record<ShieldKind, string> = {
  seed: 'SECRET', privateKey: 'SECRET', apiKey: 'SECRET', password: 'SECRET', card: 'CARD', email: 'EMAIL', phone: 'PHONE',
  iban: 'IBAN', ssn: 'ID_NUMBER', nid: 'ID_NUMBER', wallet: 'WALLET', ip: 'IP', name: 'PERSON', company: 'COMPANY', address: 'ADDRESS', birthdate: 'BIRTH_DATE', handle: 'HANDLE', custom: 'HIDDEN',
};
const TAGS = [...new Set(Object.values(TAG))].join('|');
const TOKEN = new RegExp(`\\[(${TAGS})_(\\d{1,4})\\]`, 'g');

export const KIND_WORD: Record<ShieldKind, string> = {
  seed: 'recovery phrase', privateKey: 'private key', apiKey: 'API key', password: 'password', card: 'card number', email: 'email',
  phone: 'phone number', iban: 'IBAN', ssn: 'ID number', nid: 'ID number', wallet: 'wallet address', ip: 'IP address', name: 'name', company: 'company',
  address: 'address', birthdate: 'date of birth', handle: 'username', custom: 'hidden word',
};

// A capitalised word that is a name part (not "I", not a sentence word that happens to start a line).
const CAP = String.raw`\p{Lu}[\p{Ll}'’-]{0,29}\p{Ll}`; // S1-dev: never ends in a quote or dash ("name: 'My name is Bob'," in code kept its quote)
const NAME = String.raw`${CAP}(?:[ ](?:\p{Lu}\.[ ])?(?:(?:van|von|de|der|den|da|di|du|le|la|al|bin|ibn)[ ])?${CAP}){0,3}`; // U-shieldcues: "Rufus T. Firefly"
const NOT_NAMES = new Set(['I', 'The', 'A', 'An', 'This', 'That', 'It', 'We', 'You', 'He', 'She', 'They', 'Here', 'There', 'Not', 'Just', 'So', 'Very',
  'Happy', 'Sorry', 'Glad', 'Fine', 'Good', 'Going', 'Looking', 'Trying', 'Working', 'Writing', 'Using', 'Sure', 'All', 'Team', 'Sir', 'Madam', 'Everyone', 'Friends',
  // U-shieldcues: words that start a task line or a date ("To: Do list", "From: Monday")
  'Do', 'Does', 'Did', 'Make', 'Get', 'Buy', 'Call', 'Check', 'Fix', 'Send', 'Read', 'Write', 'Review', 'Finish', 'Plan', 'Book', 'Pay', 'Ask', 'Meet', 'Update',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Today', 'Tomorrow', 'Yesterday', 'Next', 'Last', 'Every',
  'January', 'February', 'March', 'July', 'August', 'September', 'October', 'November', 'December']);
// U-shieldcues: a capitalised word after "talk to" / "meeting with" is often a company, a team or a place, not a person
const ORG_WORDS = new Set(('google microsoft apple amazon aws meta facebook openai anthropic netflix tesla ibm oracle intel nvidia amd samsung sony uber airbnb ' +
  'paypal stripe github gitlab slack zoom teams discord telegram whatsapp twitter linkedin coinbase binance base ethereum bitcoin ' +
  'sales support team marketing finance legal hr it engineering product design ops operations customer service services help desk helpdesk ' +
  'new york london paris berlin istanbul ankara izmir times post journal news bank cloud office department ministry council city university college school ' +
  'hospital clinic police court group board committee club agency government state federal national international tax irs hmrc revenue ' +
  'inc ltd llc gmbh corp company the ai chatgpt claude gemini gpt').split(' '));
const NAME_CUES: RegExp[] = [
  new RegExp(String.raw`\b(?:[Mm]y name is|[Mm]y name's|[Cc]all me|[Tt]his is|[Nn]ame\s*:|[Ss]igned\s*:?)\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:I am|I'm|I’m)\s+(${NAME})(?=[,.!;\n]|\s+(?:and|from|at|of|here)\b)`, 'gu'),
  new RegExp(String.raw`\b(?:Dear|Hi|Hello|Hey|Thanks|Thank you|Cheers),?\s+(${NAME})(?=[,.!:\n])`, 'gu'),
  new RegExp(String.raw`\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sr|Sra|Herr|Frau|Mme|M)\.?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir)\s+(?:wife|husband|partner|son|daughter|mother|mom|mum|father|dad|brother|sister|friend|boss|manager|colleague|client|patient|doctor|lawyer|landlord|tenant|neighbou?r)(?:,)?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`(?:^|\n)\s*(?:Best|Kind|Warm)?\s*(?:[Rr]egards|[Ss]incerely|[Tt]hanks|[Cc]heers|[Bb]est),?\s*\n\s*(${NAME})\s*(?:$|\n)`, 'gu'),
  // U-shieldcues: header and form lines ("To: Tom Hardwick", "Patient: Ingrid Sorensen"), several names after a comma
  new RegExp(String.raw`(?:^|\n)[ \t>]*(?:From|To|Cc|Bcc|Reply-To|Sender|Recipient|Attendees?|Participants?|Patient|Client|Customer|Tenant|Landlord|Applicant|Candidate|Employee|Student|Contact|Guest|Passenger|Owner|Author|Signed by|Prepared by|Approved by|Full name|First name|Last name|Surname|Ad(?:i)?|Soyad(?:i)?|Ad Soyad)\s*:\s*(${NAME}(?:,\s*${NAME}){0,5})`, 'gu'),
  // "Our CEO, Bartholomew Quinlan", "my accountant Jo Pike"
  new RegExp(String.raw`\b(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir|[Tt]he company's)\s+(?:CEO|CTO|CFO|COO|CMO|founder|co-founder|cofounder|chairman|chairwoman|chair|president|director|supervisor|team lead|lead|recruiter|accountant|therapist|dentist|nurse|coach|tutor|professor|agent|assistant|intern|roommate|flatmate|ex|ex-wife|ex-husband|stepson|stepdaughter|nephew|niece|grandson|granddaughter|mentor|investor|contractor|plumber|employer)(?:,)?\s+(${NAME})`, 'gu'),
  // "reply to Gwendolyn:", "meeting with Priyanka Venkataraman", "sign it as Rufus T. Firefly"
  new RegExp(String.raw`\b(?:(?:[Rr]eply|[Ww]rite|[Ee]mail|[Mm]essage|[Tt]ext|[Ll]etter|[Nn]ote|[Aa]pology|[Ii]nvitation|[Tt]hank-you note|[Ss]ay sorry|[Ss]ay thanks|[Tt]alked|[Ss]poke|[Ss]peak|[Tt]alk|[Rr]espond)\s+to|(?:[Mm]eeting|[Mm]eet|[Mm]et|[Cc]all|[Ll]unch|[Dd]inner|[Cc]offee|[Ii]nterview|[Aa]ppointment|[Dd]ate|[Cc]hat)\s+with|[Ss]ign(?:ed)?(?: it| this| the letter| off)?\s+as|[Ff]rom my (?:friend|colleague))\s+(${NAME})(?=[\s,.!?:;'’)]|$)`, 'gu'),
];
// U-shieldcues: a date of birth after a cue ("DOB: 1985-03-12", "born 4 May 1972", "my birthday is March 3, 1990")
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Ocak|Subat|Mart|Nisan|Mayis|Haziran|Temmuz|Agustos|Eylul|Ekim|Kasim|Aralik)\.?`;
const DATE = String.raw`(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH},?(?:\s+\d{4})?|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|(?:19|20)\d\d)`;
const BIRTH = new RegExp(String.raw`\b(?:date of birth|birth ?date|d\.?o\.?b\.?|born(?: on| in)?|birthday(?: is)?|geburtsdatum|geboren(?: am)?|date de naissance|n[ée]e? le|fecha de nacimiento|dogum tarihi(?:m)?|dogum gunu(?:m)?)\s*(?:is|:|=|-|olarak)?\s*(${DATE})(?![\d\p{L}])`, 'giu');
// LANG-10: dates of birth in Spanish, Portuguese, French, German, Italian, Indonesian, Vietnamese, Russian, Hindi and
// Japanese, with their month names ("12 de marzo de 1990", "3. März 1985", "12 марта 1990", "1990年3月12日")
const MONTH_L10 = String.raw`(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|janeiro|fevereiro|mar[cç]o|maio|junho|julho|setembro|outubro|novembro|dezembro|janvier|f[eé]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[eé]cembre|januar|februar|m[aä]rz|juni|juli|oktober|dezember|gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre|januari|februari|maret|mei|agustus|desember|th[aá]ng\s\d{1,2}|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|जनवरी|फ़रवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|सितम्बर|अक्टूबर|नवंबर|नवम्बर|दिसंबर|दिसम्बर)`;
const DATE_L10 = String.raw`(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|\d{1,2}\.?\s(?:de\s)?${MONTH_L10}(?:,?\s(?:de\s|del\s|năm\s)?\d{4}(?:\s?г\.?)?)?|${MONTH_L10}\s\d{1,2},?\s\d{4}|\d{4}年\d{1,2}月\d{1,2}日|(?:19|20)\d\d)`;
const BIRTH_L10 = new RegExp(String.raw`(?<![\p{L}\p{M}])(?:fecha de nacimiento|naci[oó]? el|nacid[oa] el|mi cumplea[nñ]os es|data de nascimento|nasci em|nascid[oa] em|meu anivers[aá]rio [eé]|n[ée]e? le|je suis n[ée]e? le|geburtsdatum|geboren am|ich bin am|mein geburtstag ist|data di nascita|nat[oa] il|sono nat[oa] il|il mio compleanno [eè]|tanggal lahir|tgl\.? lahir|lahir pada|lahir tanggal|ng[aà]y sinh|sinh ng[aà]y|дата рождения|родил(?:ся|ась)|мой день рождения|जन्म ?तिथि|जन्म दिनांक|जन्मदिन|生年月日|誕生日)\s*(?:es|é|est|ist|è|adalah|là|है|は|:|：|=|-)?\s*(?:am\s|le\s|il\s|el\s|em\s)?(${DATE_L10})(?![\d\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Devanagari}])`, 'giu');
// U-shieldcues: account names. A profile link, an @name (not an email, not code: not at the start of a line, not
// "@types/node" or "@media"), or a value after "username is".
const PROFILE = /\b(?:https?:\/\/)?(?:www\.|m\.)?(?:linkedin\.com\/in|(?:x|twitter|instagram|facebook|fb|threads|tiktok|youtube|reddit\.com\/u(?:ser)?|t\.me|telegram\.me|medium|substack|github|gitlab|bsky\.app\/profile)(?:\.com|\.net|\.app)?)\/@?[A-Za-z0-9_.-]{2,60}(?:\/[^\s)]*)?/gi;
const AT_HANDLE = /(?<=[^\S\n]|^[^\n@]*[(,:;"'][^\S\n]?)@[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,38}[A-Za-z0-9_])?(?![A-Za-z0-9_@\/(.-]|\.[A-Za-z])/gm;
const CODE_AT = new Set('param params return returns type typedef property throws example see link deprecated author since version media import keyframes font-face supports charset tailwind apply layer override inject component injectable input output viewchild ngmodule pytest app router property staticmethod classmethod dataclass decorator interface end implementation protocol synchronized objc selector everyone here channel'.split(' '));
const USERNAME = /\b(?:(?:my|his|her|their|our)\s+)?(?:user ?name|login|handle|gamertag|discord|telegram|instagram|twitter|tiktok|snapchat|skype|kullanici adi(?:m)?)\s*(?:is|:|=|-)\s*@?([A-Za-z0-9_.#-]{3,40})/gi;
const USERNAME_L10 = /(?<![\p{L}\p{M}])(?:(?:mi|meu|mon|mein|il mio|мой|मेरा)\s+)?(?:nombre de usuario|usuario|nome de usu[aá]rio|usu[aá]rio|nom d['’]utilisateur|identifiant|pseudo|benutzername|nome utente|nama pengguna|username saya|t[eê]n đ[aă]ng nh[aậ]p|t[eê]n ng[uư][oờ]i d[uù]ng|логин|имя пользователя|यूज़रनेम|यूजरनेम|ユーザー名|ユーザーネーム)\s*(?:es|é|est|ist|è|adalah|là|है|は|:|：|=|-)?\s*@?((?:(?![.#-]*\s)[A-Za-z0-9_.#-]){3,40})/giu;
const AT_W = String.raw`(?:\s*[\[({]\s*at\s*[\])}]\s*|\s+at\s+)`, DOT_W = String.raw`(?:\s*[\[({]\s*dot\s*[\])}]\s*|\s+dot\s+|\.)`;
const SPELLED_EMAIL = new RegExp(String.raw`(?<![\w.-])[A-Za-z0-9_-]+(?:${DOT_W}[A-Za-z0-9_-]+)*${AT_W}[A-Za-z0-9-]+(?:${DOT_W}[A-Za-z0-9-]+)*${DOT_W.replace('|\\.', '')}(?:com|net|org|io|co|uk|de|fr|nl|it|es|tr|edu|gov|me|app|dev|ai|info|biz|ch|at|be|se|no|dk|pl|ru|in|jp|cn|br|ca|au|us|eu|xyz)\b`, 'gi');
function handles(text: string): Span[] {
  const out: Span[] = [];
  // "john dot smith at gmail dot com", "ann[at]example[dot]org": an email written so that programs miss it
  for (const m of text.matchAll(SPELLED_EMAIL)) out.push({ kind: 'email', start: m.index, end: m.index + m[0].length, text: m[0] });
  for (const m of text.matchAll(PROFILE)) {
    let v = m[0].replace(/[.,;:!?]+$/, '');
    if (/github|gitlab/i.test(v) && /\/[^/\s]+\/[^/\s]+\/[^/\s]+/.test(v.replace(/^https?:\/\//i, ''))) { /* a repository link: only the user part */ v = v.replace(/^((?:https?:\/\/)?(?:www\.)?[^/]+\/[^/\s]+).*/i, '$1'); }
    out.push({ kind: 'handle', start: m.index, end: m.index + v.length, text: v });
  }
  for (const m of text.matchAll(AT_HANDLE)) if (!CODE_AT.has(m[0].slice(1).toLowerCase())) out.push({ kind: 'handle', start: m.index, end: m.index + m[0].length, text: m[0] });
  for (const m of [...text.matchAll(USERNAME), ...text.matchAll(USERNAME_L10)]) {
    const v = m[1].replace(/[.]+$/, ''), at = m.index + m[0].length - m[1].length;
    if (STOP.has(v.toLowerCase()) || /^(?:required|taken|wrong|incorrect|invalid|correct|same|different|available|not)$/i.test(v)) continue;
    out.push({ kind: 'handle', start: at, end: at + v.length, text: v });
  }
  return out;
}
// S1-open: names in other languages, in lower case, and without a cue.
// Turkish letters are folded to ASCII first (one code unit each, so positions do not move): the cues and name lists
// below are written in ASCII and match "Ay\u015fe" as "Ayse". Folding is only for finding: the original text is hidden.
const FOLD: Record<string, string> = { '\u0131': 'i', '\u0130': 'I', '\u015f': 's', '\u015e': 'S', '\u011f': 'g', '\u011e': 'G', '\u00e7': 'c', '\u00c7': 'C', '\u00f6': 'o', '\u00d6': 'O', '\u00fc': 'u', '\u00dc': 'U', '\u00e2': 'a', '\u00ee': 'i', '\u00fb': 'u' };
export function foldText(t: string): string { return t.replace(/[\u0131\u0130\u015f\u015e\u011f\u011e\u00e7\u00c7\u00f6\u00d6\u00fc\u00dc\u00e2\u00ee\u00fb]/g, (c) => FOLD[c]); }
const ANY = String.raw`\p{L}[\p{L}'’-]{0,29}\p{L}`; // S1-dev: never ends in a quote or dash
const ANY_NAME = String.raw`${ANY}(?:[ ]${ANY}){0,3}`;
const ANY_L10 = String.raw`\p{L}[\p{L}\p{M}'’-]{0,29}[\p{L}\p{M}]`;
// cues after which a name may be written in lower case (the words after the name are cut at the first common word)
const ANYCASE_CUES: RegExp[] = [
  new RegExp(String.raw`\b(?:my name is|my name's|call me|name\s*:|je m'appelle|me llamo|mi nombre es|ich heisse|ich hei\u00dfe|mein name ist|mi chiamo|mijn naam is|ik heet|me chamo|meu nome e|(?:benim )?adim(?: soyadim)?|ismim|(?:benim )?ismim)\s+(?=(${ANY_NAME}))`, 'giu'),
  new RegExp(String.raw`\b(?:my|our|his|her|their)\s+(?:wife|husband|partner|son|daughter|mother|mom|mum|father|dad|brother|sister|friend|boss|manager|colleague|client|patient|doctor|lawyer|landlord|landlady|tenant|neighbou?r|teacher|girlfriend|boyfriend|fianc\u00e9e?|fiancee?|cousin|uncle|aunt|grandmother|grandfather)(?:,)?\s+(?=(${ANY_NAME}))`, 'giu'),
  new RegExp(String.raw`\b(?:ev sahibim|ev sahibimiz|patronum|mudurum|annem|babam|esim|kocam|karim|oglum|kizim|kardesim|abim|ablam|arkadasim|komsum|doktorum|avukatim|musterim|hocam|ogretmenim|sevgilim|nisanlim|kiracim|sayin|sevgili)\s+(?=(${ANY_NAME}))`, 'giu'),
  // LANG-10: "my name is" and family and work words in the ten languages (Devanagari names carry vowel signs)
  new RegExp(String.raw`(?<![\p{L}\p{M}])(?:me llamo|mi nombre es|me chamo|meu nome [eé]|je m['’]appelle|mon nom est|ich hei(?:ss|ß)e|mein name ist|mi chiamo|il mio nome [eè]|nama saya(?: adalah)?|panggil saya|t[eê]n t[oô]i l[aà]|t[oô]i t[eê]n l[aà]|меня зовут|мо[её] имя|मेरा नाम|mera naam|私の名前は)\s*(?=(${ANY_L10}(?:[ ]${ANY_L10}){0,3}))`, 'giu'),
  new RegExp(String.raw`(?<![\p{L}\p{M}])(?:mi (?:esposa|esposo|marido|mujer|hijo|hija|madre|padre|mam[aá]|pap[aá]|hermano|hermana|amigo|amiga|jefe|jefa|novio|novia|vecino|vecina|abogado|abogada|m[eé]dico|m[eé]dica|casero|casera)|(?:minha|a minha) (?:esposa|mulher|filha|m[aã]e|irm[aã]|amiga|chefe|namorada|vizinha|advogada|m[eé]dica)|(?:meu|o meu) (?:marido|filho|pai|irm[aã]o|amigo|chefe|namorado|vizinho|advogado|m[eé]dico|senhorio)|ma (?:femme|fille|m[eè]re|s[oœ]eur|copine|patronne|voisine|m[eé]decin)|mon (?:mari|fils|p[eè]re|fr[eè]re|ami|amie|copain|patron|voisin|avocat|m[eé]decin|propri[eé]taire)|meine (?:frau|tochter|mutter|schwester|freundin|chefin|nachbarin|[aä]rztin|anw[aä]ltin|vermieterin)|mein (?:mann|sohn|vater|bruder|freund|chef|nachbar|arzt|anwalt|vermieter)|(?:mia|la mia) (?:moglie|figlia|madre|sorella|amica|ragazza|vicina)|(?:mio|il mio) (?:marito|figlio|padre|fratello|amico|capo|ragazzo|vicino|avvocato|medico)|моя (?:жена|дочь|мама|мать|сестра|подруга|девушка|соседка|начальница)|мой (?:муж|сын|папа|отец|брат|друг|парень|сосед|начальник|юрист|врач)|मेरी (?:पत्नी|बेटी|माँ|मां|बहन|दोस्त)|मेरे (?:पति|पिता|बॉस|दोस्त)|मेरा (?:बेटा|भाई|दोस्त)|v[oợ] t[oô]i|ch[oồ]ng t[oô]i|con trai t[oô]i|con g[aá]i t[oô]i|m[eẹ] t[oô]i|b[oố] t[oô]i|b[aạ]n t[oô]i|s[eế]p t[oô]i|(?:istri|suami|anak|ibu|ayah|kakak|adik|teman|bos|tetangga) saya)[,:]?\s+(?=(${ANY_L10}(?:[ ]${ANY_L10}){0,3}))`, 'giu'),
];
const ANY_NAME_CAP = String.raw`\p{Lu}[\p{Ll}'’-]{0,29}\p{Ll}`;
// "Ahmet Bey", "Ayse Hanim": the name before a Turkish title
const TITLE_AFTER = new RegExp(String.raw`(${ANY_NAME_CAP}(?:[ ]${ANY_NAME_CAP}){0,2})\s+(?:Bey|Hanim|Hoca)\b`, 'gu');
// words that end a name read after a cue (English and Turkish, folded, lower case)
const STOP = new Set(('about and or but nor to for with from is was are were be the a an my your his her our their who whom which that this at in on of by because ' +
  'said says told asked wants wanted will would can could has have had does did not no here there today tomorrow yesterday now later back please also too ' +
  'again if when so then i me you he she they we it him them us write send tell call message email text letter really just always never still already ' +
  'sent wrote called lives works is about regarding re asking saying bey hanim hoca ' +
  'et je tu il elle nous vous ou und oder ich du er sie wir ihr y yo el ella e ed io ik jij en of eu ele ela mais pero aber ma maar mas ' +
  've ile icin bir bu su o da de ki mi mu mi ama cunku hakkinda ben sen biz siz onlar bana sana ona lutfen simdi yarin bugun dun mesaj yaz gonder hem ya veya ' +
  // LANG-10: words that end a name in the ten languages (no word that is also a name)
  'que para soy es está esta tiene vive trabaja pero sí también hoy mañana ayer sou é não tem mora trabalha também hoje amanhã ontem suis est pas mais avec pour dans aujourd demain hier ' +
  'ist nicht mit für heute morgen gestern sono è non che con oggi domani ieri yang untuk dengan adalah dari ini itu tidak akan sudah besok kemarin ' +
  'và là của không ở với cho hôm nay и в на я не что с это а но из у по он она живёт живет работает сегодня завтра вчера ' +
  'और है हूँ हूं में का की के से को मैं नहीं ने भी आज कल').split(' '));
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
const BEFORE_NAME = new Set(('ask meet thank thanks hi hello hey dear cc mr mrs ms dr prof sayin merhaba selam sor tesekkurler ' +
  'hola querido querida estimado estimada señor señora sr sra olá oi caro cara prezado prezada bonjour salut cher chère monsieur madame hallo liebe lieber herr frau ciao gentile signor signora ' +
  'halo hai bapak ibu pak bu kepada chào anh chị ông bà привет здравствуйте уважаемый уважаемая дорогой дорогая नमस्ते प्रिय श्री श्रीमती').split(' '));
const SURNAME_WORDS = new Set('white young long green king wood cook price gray hill baker ward reed brooks long james martin lee kelly scott'.split(' '));
const WORD = /\p{L}(?:[\p{L}'’-]*\p{L})?/gu; // S1-dev: a word never ends in a quote or dash
/** "Demir'e" -> "Demir" (a Turkish case ending after an apostrophe); "O'Brien" stays. */
function baseWord(w: string): string { return w.replace(/(?<=\p{L}{2})['’]\p{Ll}{1,5}$/u, ''); }
// words that follow a verb, not a name ("lent me", "fixed the")
const OBJECT_AFTER = new Set(['me', 'him', 'her', 'us', 'them', 'it', 'the', 'a', 'an', 'my', 'your', 'his', 'our', 'their', 'this', 'that', 'to', 'up', 'out', 'back', 'off', 'into', 'school', 'work', 'home']);
function cutAtStop(words: string[]): string[] {
  const out: string[] = [];
  const capital = /^\p{Lu}/u.test(words[0] ?? ''); // "Sam Ortiz agreed": a name written with capitals ends at the first lower-case word
  for (const w of words) {
    const bw = baseWord(w), b = bw.toLowerCase();
    if (STOP.has(b) || TITLES.has(b) || NOT_NAMES.has(bw) || (capital && !/^\p{Lu}/u.test(w)) || (!/^\p{Lu}/u.test(w) && VERB_AFTER.test(b))) break;
    // REVIEW-C: a name read after a cue ends at the first ordinary word, also in small letters ("my sister amaka owes
    // tunde money" is "amaka"; "my daughter starts school" is no name at all). The first word may be an ordinary word
    // that is also a name ("my friend mark"); later words only when they are no ordinary word ("amaka okafor").
    if (W && !/^\p{Lu}/u.test(w)) {
      const k = key(bw);
      const nx = key(words[out.length + 1] ?? '');
      if (out.length === 0 ? isWord(k) && (!onList(k) || PERSON_VERB.test(k) || /ed$/.test(k) || OBJECT_AFTER.has(nx)) : isWord(k)) break;
    }
    out.push(w); if (bw !== w) break;
  }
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
    if (/^(?:any|some|every|each|no|which|what|how|when|where|why|who)$/i.test(m[1].split(' ')[0])) continue; // REVIEW-E: "for my teacher, any ideas?"
    if (/\bcall me\s*$/i.test(m[0]) && DAY.has(m[1].split(' ')[0].toLowerCase())) continue; // REVIEW-E: "can you call me sunday"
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
      if (SURNAMES.has(low) && !start && !SURNAME_WORDS.has(low) && !W?.known.has(low)) { // REVIEW-B: not a known place ("Colombo") // "Kurt Vonnegut": a capitalised word after it belongs to it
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

// ---- REVIEW-B: capitalised words that may be names ----
let W: import('./shieldWords.ts').ShieldWords | undefined;
let loading: Promise<boolean> | undefined;
/** Loads the word lists (once). Until they are loaded only the cues and the short lists above are used. */
/** REVIEW-E: wordNames' tables, loaded together with W (set before W, so W implies E). */
let E: typeof import('./shieldWordsE.ts') | undefined;
export function loadShieldWords(): Promise<boolean> {
  if (W) return Promise.resolve(true);
  return (loading ??= Promise.all([import('./shieldWords.ts'), import('./shieldWordsE.ts')]).then(([m, e]) => { E = e; W = m.build(); return true; }, () => { loading = undefined; return false; }));
}
export function shieldWordsReady(): boolean { return !!W; }

/** Lower case, no accents, Turkish dotless i folded: the form the lists use. */
const key = (w: string) => w.replace(/\u0131/g, 'i').replace(/\u0130/g, 'I').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\u2019/g, "'");
// past forms the endings below do not reach
const IRREGULAR = new Set('found made said paid sent spent lent bent built held kept left lost meant met read led fed fled felt dealt dreamt knelt slept swept wept taught caught bought brought fought sought thought told sold stood understood won spun stuck struck hung dug shot got forgot gave given took taken shook woke spoke broke chose froze stole wore tore swore drove rode wrote rose came became ran began drank sang sank swam rang knew grew threw drew flew blew saw ate fell'.split(' '));
/** An ordinary English word, also inflected ("Notes", "Running", "Applied"). */
function ordinary(k: string): boolean {
  const d = W!.words;
  if (d.has(k) || W!.casual.has(k) || IRREGULAR.has(k)) return true;
  const tries = [k.replace(/'s$/, ''), k.replace(/s$/, ''), k.replace(/es$/, ''), k.replace(/ies$/, 'y'), k.replace(/ied$/, 'y'), k.replace(/ed$/, ''), k.replace(/ed$/, 'e'), k.replace(/ing$/, ''), k.replace(/ing$/, 'e'), k.replace(/ly$/, ''), k.replace(/er$/, ''), k.replace(/est$/, '')];
  return tries.some((t) => t.length >= 3 && t !== k && d.has(t));
}
/** REVIEW-C: an English word of any kind (ordinary, rarer, chat slang) or a known place, brand or product. */
function isWord(k: string): boolean { return ordinary(k) || W!.nameWords.has(k) || W!.known.has(k) || ORG_WORDS.has(k); }
/** On one of the name lists. */
/** On a name list common enough to hide a word in small letters without a cue. */
function onTopList(k: string): boolean { return W!.first.has(k) || W!.last.has(k) || W!.firstTop.has(k) || W!.lastTop.has(k) || FIRST.has(k) || SURNAMES.has(k); }
/** A first name (the reviewer's "mark", "grace", "will"): a word that is also English counts only as one of these. */
function givenName(k: string): boolean { return W!.first.has(k) || W!.firstMore.has(k) || FIRST.has(k); }
function onList(k: string): boolean { return W!.first.has(k) || W!.last.has(k) || W!.firstMore.has(k) || W!.lastMore.has(k) || FIRST.has(k) || SURNAMES.has(k); }
/** Most words are English words: the rules for names in small letters and at a sentence start read English only. */
function english(text: string): boolean {
  // chat words (some are other languages: "hola", "danke") count neither way; STOP holds German and Turkish words too
  const ws = (text.match(/\p{L}[\p{L}'’]*/gu) ?? []).map((w) => key(baseWord(w))).filter((k) => !W!.casual.has(k));
  if (ws.length < 2) return false;
  if ((text.match(GERMAN) ?? []).length >= 2) return false;
  return ws.filter((k) => W!.words.has(k) || ordinary(k) || W!.known.has(k)).length >= ws.length * 0.45;
}
// REVIEW-C: words before a person's place ("tell amaka", "paid tunde"); with "to", "from", "with" and "and" only next to
// a word that says a person is meant ("a text to amaka", "lunch with tunde", "me and amaka")
const PERSON_BEFORE = new Set(['tell', 'told', 'tells', 'telling', 'ask', 'asked', 'asks', 'asking', 'pay', 'paid', 'pays', 'paying', 'owe', 'owes', 'owed', 'met', 'meet', 'meeting', 'call', 'called', 'calling', 'text', 'texted', 'texting', 'email', 'emailed', 'thank', 'thanked', 'invite', 'invited', 'hire', 'hired', 'fire', 'fired', 'marry', 'married', 'dating', 'date', 'miss', 'kiss', 'hug', 'trust', 'forgive', 'blame', 'remind', 'reminded', 'cc', 'dear', 'hi', 'hey', 'hello', 'congrats', 'congratulate', 'visit', 'visited', 'introduce', 'introduced', 'get', 'buy', 'bought']);
const PERSON_BEFORE_B = new Set([...PERSON_BEFORE].filter((w) => !['get', 'buy', 'bought', 'date', 'dating', 'miss', 'trust', 'visit', 'visited', 'kiss', 'hug', 'fire', 'hire', 'pay', 'meeting', 'text', 'email', 'call', 'invite', 'meet', 'thank', 'blame', 'forgive', 'remind', 'introduce'].includes(w)));
const TO_FROM_AFTER = new Set(['send', 'sent', 'sending', 'give', 'gave', 'given', 'giving', 'text', 'message', 'email', 'letter', 'note', 'reply', 'replied', 'write', 'wrote', 'written', 'talk', 'talked', 'talking', 'speak', 'spoke', 'said', 'say', 'lend', 'lent', 'money', 'gift', 'present', 'card', 'apology', 'invitation', 'owe', 'owed', 'pay', 'paid', 'sell', 'sold', 'went', 'go', 'goes', 'belongs', 'back', 'call', 'invoice', 'contract', 'bill', 'rent', 'deposit', 'flowers', 'thanks', 'sorry', 'news', 'hello', 'hi', 'messages', 'texts', 'emails', 'heard', 'hear', 'got', 'received', 'married', 'engaged', 'apologize', 'apologise', 'explain', 'introduce', 'married']);
const WITH_AFTER = new Set(['met', 'meet', 'meeting', 'talked', 'talk', 'spoke', 'speak', 'lunch', 'dinner', 'coffee', 'drinks', 'date', 'chat', 'chatted', 'call', 'fight', 'fought', 'argued', 'arguing', 'live', 'lives', 'living', 'lived', 'stay', 'stayed', 'staying', 'went', 'came', 'travel', 'travelled', 'traveled', 'up', 'out', 'hanging', 'hang', 'sleep', 'slept', 'cheated', 'cheating', 'flirting', 'married', 'together', 'friends', 'sharing', 'share', 'work', 'works', 'working', 'worked', 'dance', 'danced', 'play', 'played', 'deal', 'dealing']);
// verbs only people do, right after a name in small letters ("amaka borrowed 200 from me")
const PERSON_VERB = /^(?:paid|sent|confirmed|signed|replied|bought|sold|joined|brought|gave|borrows|lends|said|says|told|tells|texted|texts|replied|replies|emailed|called|borrowed|lent|owes|owed|thinks|thought|believes|feels|felt|cried|cries|laughed|smiled|yelled|shouted|hates|loves|married|divorced|cheated|apologized|apologised|promised|refused|agreed|complained|admitted|insists|insisted|blocked|ghosted|dumped|kissed|fired|hired|quit|resigned|hasnt|hasn't|messaged|stole|invited|visited|wrote|asked|asks|wants|knows|forgot|doesnt|doesn't|didnt|didn't)$/;

const NAME_WORD = /^(?:\p{Lu}\p{Ll}+(?:[-'’]\p{Lu}?\p{Ll}+)*|(?:Mc|Mac|De|Da|Di|La|Le|O['’])\p{Lu}\p{Ll}+)$/u;
const PARTICLE = new Set(['de', 'da', 'do', 'dos', 'das', 'del', 'della', 'di', 'du', 'van', 'von', 'der', 'den', 'ter', 'bin', 'binti', 'ibn', 'al', 'el', 'le', 'la', 'y']);
const DETERMINER = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'every', 'each', 'no', 'any', 'some', 'our', 'its']);
// a single word that is both an ordinary word and a common name ("Mark", "Grace") counts after these
const BEFORE_ONE = new Set(['to', 'from', 'for', 'by', 'with', 'and', 'or', 'tell', 'ask', 'told', 'asked', 'paid', 'pay', 'owe', 'owes', 'owed', 'thank', 'thanks', 'met', 'meet', 'called', 'call', 'emailed', 'texted', 'cc', 'invite', 'invited', 'hired', 'fired', 'let', 'help', 'helped']);
const GERMAN = /\b(?:der|die|das|und|ist|nicht|ich|sie|wir|mit|f\u00fcr|fuer|auf|ein|eine|einen|zu|von|dem|den|des|im|sich|auch|wird|werden|bitte|wurde|haben|hat)\b/gi;
type Cls = 'N' | 'U' | 'D' | 'DN' | 'K' | 'KN';
const TITLES = new Set(['mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'st', 'jr', 'sr', 'sra', 'herr', 'frau', 'mme', 'mlle', 'sir', 'dame', 'lord', 'lady', 'rev', 'hon', 'gen', 'col', 'capt', 'lt', 'sgt', 'bey', 'hanim', 'hoca']);
const GREETING = new Set(['dear', 'hi', 'hello', 'hey', 'thanks', 'cheers', 'regards', 'best', 'sincerely', 'yours', 'love', 'please', 'ok', 'okay', 'yes', 'no', 'merhaba', 'selam', 'hola', 'bonjour', 'hallo', 'ciao', 'olá', 'oi', 'salut', 'halo', 'hai', 'chào', 'привет', 'здравствуйте', 'नमस्ते', 'gracias', 'obrigado', 'obrigada', 'merci', 'danke', 'grazie', 'terima', 'спасибо', 'धन्यवाद']);
const VERB_AFTER = /^(?:is|was|has|had|will|would|can|could|should|may|might|must|did|does|paid|pays|sent|sends|said|says|told|tells|asked|asks|called|calls|wants|wanted|needs|needed|owes|owed|got|gets|lives|lived|works|worked|moved|bought|sold|signed|confirmed|agreed|replied|wrote|writes|emailed|texted|came|comes|went|goes|left|took|takes|gave|gives|made|makes|just|also|still|never|already|and|thinks|thought|knows|knew|likes|liked|loves|loved|lost|found|won|joined|started|finished|missed|forgot|promised|refused|sent|brought|keeps|kept|holds|held)$/;

/** Parts of the text the heuristic does not read: code blocks, inline code, links, @names and #tags. */
function codeRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\bhttps?:\/\/\S+|[@#][\w.-]+|\b[\w.+-]+@[\w-]+\.[\w.]+/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

function looksLikeCode(text: string): boolean {
  const lines = text.split('\n');
  return lines.filter((l) => /[{};]\s*$|^\s*(?:import|export|const|let|var|function|def|class|return|if|for|while|public|private|#include)\b|=>|\(\)\s*[{:]/.test(l)).length >= Math.max(2, lines.length * 0.3);
}

function capNames(text: string): Span[] {
  if (!W) return [];
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 8 && !/\p{Ll}/u.test(letters.replace(/(?:^|\s)\p{Lu}\p{Ll}+/gu, '')) && (letters.match(/\p{Lu}/gu)?.length ?? 0) > letters.length * 0.7) return []; // all in capitals
  if (looksLikeCode(text)) return [];
  const eng = english(text);
  const de = (text.match(GERMAN) ?? []).length;
  const german = de >= 3 && de >= (text.match(/\p{L}+/gu)?.length ?? 1) * 0.08;
  const skip = codeRanges(text);
  const words = [...text.matchAll(WORD)].filter((m) => !skip.some(([a, b]) => m.index >= a && m.index < b));
  const cls = (w: string): Cls | undefined => {
    if (!NAME_WORD.test(w)) return undefined;
    const k = key(baseWord(w));
    const named = W!.first.has(k) || W!.last.has(k) || FIRST.has(k) || SURNAMES.has(k);
    const more = !named && (W!.firstMore.has(k) || W!.lastMore.has(k)); // REVIEW-C: a Wikidata name: N when no ordinary word
    if (W!.known.has(k) || ORG_WORDS.has(k) || (/s$/.test(k) && (W!.known.has(k.slice(0, -1)) || NOT_NAMES.has(baseWord(w).slice(0, -1))))) return named ? 'KN' : 'K'; // REVIEW-C: "Mondays"
    if (STOP.has(k) || TITLES.has(k) || BEFORE_NAME.has(k) || GREETING.has(k)) return 'D'; // "Dear Anna": never part of the name
    if (NOT_NAMES.has(baseWord(w)) || ordinary(k)) return named ? 'DN' : 'D';
    return named || more ? 'N' : 'U';
  };
  const out: Span[] = [];
  for (let i = 0; i < words.length; i++) {
    const c0 = cls(words[i][0]);
    if (!c0) continue;
    // a run of capitalised words, one space apart, with name particles between them ("Daan de Vries")
    const run: { m: RegExpMatchArray; c: Cls }[] = [{ m: words[i], c: c0 }];
    let j = i + 1, lastEnd = words[i].index! + words[i][0].length;
    for (; j < words.length; j++) {
      const prev = run[run.length - 1].m, gap = text.slice(lastEnd, words[j].index);
      if (gap !== ' ' || baseWord(prev[0]) !== prev[0]) break;
      const c = cls(words[j][0]);
      if (c) { run.push({ m: words[j], c }); lastEnd = words[j].index! + words[j][0].length; continue; }
      if (PARTICLE.has(words[j][0]) && j + 1 < words.length && text.slice(words[j].index! + words[j][0].length, words[j + 1].index) === ' ' && cls(words[j + 1][0])) { lastEnd = words[j].index! + words[j][0].length; continue; }
      break;
    }
    i = j - 1;
    const first = run[0].m, before = text.slice(0, first.index);
    const start = /(?:^|[.!?:;\n\u2022*>"\u201c(\[]|^\s*[-\d.)]+)\s*$/.test(before) || /\n\s*[-*\d.)]*\s*$/.test(before);
    const prevWord = before.match(/(\p{L}+)\W*$/u)?.[1]?.toLowerCase() ?? '';
    // trim ordinary and known words at the edges ("Sales Director Tunde Bakare", "Tunde Bakare Foundation")
    let a = 0, b = run.length - 1;
    while (a <= b && (run[a].c === 'D' || run[a].c === 'K')) a++;
    while (b >= a && (run[b].c === 'D' || run[b].c === 'K')) b--;
    if (a > b) continue;
    const core = run.slice(a, b + 1), cs = core.map((x) => x.c);
    if (a > 0 && run[a - 1].c === 'K' && cs.every((c) => c === 'U')) continue; // REVIEW-C: a product after its brand ("Google Workspace")
    const strong = cs.some((c) => c === 'N' || c === 'U');
    const allNamed = cs.every((c) => c === 'N' || c === 'DN' || c === 'KN');
    const atStart = start && a === 0;
    let hide = false, maybe = !cs.every((c) => c !== 'U');
    const nextWord = text.slice(core[core.length - 1].m.index! + core[core.length - 1].m[0].length).match(/^ (\p{Ll}+)/u)?.[1] ?? '';
    if (german) hide = core.length >= 2 && cs.every((c) => c === 'N');
    else if (strong) {
      // a single word starting a sentence: a first name before a word that is not ordinary English is not enough
      // ("Kara bulutlar geldi"), a verb after it is
      if (atStart && core.length > 1) hide = !cs.includes('K'); // strong: there is an N or a U
      else if (atStart) {
        // REVIEW-C: one word that is no ordinary and no known word, at the start of an English sentence: a name on the
        // lists whatever follows; any other word before a comma, colon, dash, question mark, 's or a verb
        // ("Tunde, can you", "Tunde's rent", "Tunde - rent", "Tunde hates it")
        const w0 = core[0].m[0], after = text.slice(core[0].m.index! + w0.length);
        const mark = w0 !== baseWord(w0) || /^(?:\s*[,:;?!]|\s+[-\u2013\u2014]\s)/u.test(after);
        const verb = VERB_AFTER.test(nextWord) || PERSON_VERB.test(nextWord) || (/(?:s|ed)$/.test(nextWord) && ordinary(nextWord));
        hide = VERB_AFTER.test(nextWord) || (eng && (cs[0] === 'N' || mark || verb));
      }
      else hide = !(DETERMINER.has(prevWord) && a === 0 && !cs.includes('N'));
    } else if (allNamed && core.length >= 2 && a === 0 && !DETERMINER.has(prevWord)) {
      // two words that are both ordinary words and names ("Mark Bell"): only when the first is a first name ("North Wing" is not)
      const k0 = key(core[0].m[0]);
      hide = (W!.first.has(k0) || FIRST.has(k0)) && cs[0] !== 'KN'; // REVIEW-C: not "New York"
    }
    else if (core.length === 1 && cs[0] === 'DN' && !atStart && a === 0 && !DETERMINER.has(prevWord)) {
      // one word that is both an ordinary word and a name, in mid-sentence: after "to", "paid" and the like, or when it
      // is a first name ("owes her supplier Mark money"); not "the Will"
      const k0 = key(baseWord(core[0].m[0]));
      if (BEFORE_ONE.has(prevWord) || W!.first.has(k0) || FIRST.has(k0)) { hide = true; maybe = true; }
    }
    if (!hide) continue;
    const s0 = core[0].m.index!, lastW = core[core.length - 1].m, e0 = lastW.index! + baseWord(lastW[0]).length;
    out.push({ kind: 'name', start: s0, end: e0, text: text.slice(s0, e0), ...(maybe ? { maybe: true as const } : {}) });
  }
  return out;
}

// ---- REVIEW-C: names written in small letters, without a cue ----
// A word on the name lists that is no English word is hidden as maybe a name ("amaka owes tunde money"). A word that is
// both ("mark", "grace", "will") only right after a person cue ("tell mark") or before a verb only people do ("mark
// said"). A word on no list at all only in a person's place: after tell, ask, paid, owe, met, call; after to, from,
// with or and next to a word that says a person is meant ("a text to amaka", "lunch with tunde", "me and amaka"); or
// before a verb only people do. Not in code, not in text that is mostly not English.
const OWNER = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'our', 'their', 'its', 'every', 'each', 'no', 'any', 'some', 'ur', 'yo']);
// people named by their role: a name right after "her supplier", "my boss", "our landlord"
const ROLE = new Set('supplier client customer contractor plumber electrician builder driver teacher tutor coach doctor nurse dentist lawyer accountant agent landlord landlady tenant boss manager colleague coworker co-worker friend bestie roommate flatmate housemate neighbour neighbor cousin uncle aunt auntie brother sister bro sis son daughter wife husband partner girlfriend boyfriend gf bf ex mom mum dad mother father grandma grandpa granny nephew niece babysitter nanny cleaner mechanic therapist student intern assistant employee employer recruiter buddy mate pal crush fiance fiancee'.split(' '));
// what a name looks like: a vowel, no three consonants at the end, no digits ("kubectl", "npm" are not)
const SUBJECT = new Set(['i', 'you', 'we', 'they', 'he', 'she', 'll', 'will', 'can', 'could', 'should', 'must', 'pls', 'plz', 'please', 'to', 'gonna', 'gotta', 'wanna', 'and', 'then', 'just', 'ill', 'lets', "let's", 'u', 'did', 'didnt', 'never', 'always', 'also', 'still']);
const CLAUSE = new Set(['and', 'but', 'so', 'then', 'because', 'cos', 'cuz', 'coz', 'that', 'when', 'if', 'think', 'thought', 'know', 'knew', 'guess', 'hope', 'bet', 'said', 'says', 'and', 'or', 'while', 'since', 'until', 'after', 'before', 'lol', 'ok', 'okay', 'yeah', 'yes', 'no', 'well', 'like', 'whether', 'unless', 'maybe', 'apparently', 'honestly']);
/** "timestamp", "workspace": two English words of 3+ letters joined, not a name. */
function compound(x: string): boolean { for (let i = 3; i <= x.length - 3; i++) if (ordinary(x.slice(0, i)) && ordinary(x.slice(i))) return true; return false; }
const NAME_SHAPE = /^(?=.*[aeiouy])(?!.*[bcdfghjklmnpqrstvwxz]{3}$)[a-z'-]+$/;
/** Small letters of the same length (the small form of "\u0130" is two characters long). */
const small = (t: string) => t.replace(/\p{Lu}/gu, (c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c === '\u0130' ? 'i' : c; });
/** REVIEW-E (the outside reviewer, 1 January: "TUNDE OWES ME MONEY" hid nothing): the same text with every sentence
 *  written all in capitals in small letters, and so each word in capitals that is no English word ("i told TUNDE").
 *  Same length, so a place in it is the same place in the message. Short ones ("API", "CEO") stay as they are. */
function asSmall(text: string): string {
  if (!W || !/\p{Lu}{3}/u.test(text)) return text;
  const skip = codeRanges(text), free = (at: number, end: number) => !skip.some(([a, b]) => at < b && end > a);
  const loud = (t: string) => { const letters = t.replace(/[^\p{L}]/gu, ''); return letters.length >= 8 && !/\p{Ll}/u.test(letters) && (t.match(/\p{L}{2,}/gu)?.length ?? 0) >= 2; };
  if (!skip.length && loud(text)) return small(text);
  return text.replace(/[^\n.!?]+/g, (part: string, at: number) => {
    if (loud(part) && free(at, at + part.length)) return small(part);
    return part.replace(/(?<![\p{L}\p{N}_-])\p{Lu}{4,}(?![\p{L}\p{N}_-])/gu, (w: string, i: number) => { const k = key(w); return !isWord(k) && onTopList(k) && free(at + i, at + i + w.length) ? small(w) : w; });
  });
}
/** REVIEW-E: written all in capitals (at least 12 letters): said in the preview like small letters. */
export function writtenInCapitals(text: string): boolean {
  const letters = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/\S+/g, '').replace(/[^\p{L}]/gu, '');
  return letters.length >= 12 && !/\p{Ll}/u.test(letters) && /\p{Lu}/u.test(letters);
}
function lowerNames(text: string): Span[] {
  if (!W || looksLikeCode(text) || !english(text)) return [];
  const skip = codeRanges(text);
  const words = [...text.matchAll(WORD)].filter((m) => !skip.some(([a, b]) => m.index! >= a && m.index! < b));
  const gap = (i: number) => text.slice(words[i].index! + words[i][0].length, words[i + 1].index);
  const k = (i: number) => (i >= 0 && i < words.length ? key(baseWord(words[i][0])) : '');
  const near = (i: number, set: Set<string>) => [1, 2, 3].some((d) => i - d >= 0 && set.has(k(i - d))); // one of the 3 words before i
  const never = (x: string) => x.length < 2 || OWNER.has(x) || STOP.has(x) || W!.casual.has(x) || W!.known.has(x) || ORG_WORDS.has(x) || TITLES.has(x) || GREETING.has(x) || BEFORE_NAME.has(x);
  const out: Span[] = [];
  const taken = new Set<number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i][0];
    if (/\p{Lu}/u.test(w)) continue; // capitalised words are read by capNames
    const x = k(i);
    if (never(x) || x.length < 3) continue;
    // part of a code word: "sha-256", "utf-8", "x402", "file_name", "a/b"
    if (/^[-_./]?\d|^[_/]/.test(text.slice(words[i].index! + w.length)) || /[\d_/.-]$/.test(text.slice(0, words[i].index!))) continue;
    const linked = (j: number) => j >= 0 && j + 1 < words.length && /^ $/.test(gap(j)); // words j and j+1 one space apart
    const prev = linked(i - 1) ? k(i - 1) : '', next = linked(i) ? k(i + 1) : '';
    const det = OWNER.has(k(i - 1)) || (OWNER.has(k(i - 2)) && linked(i - 2) && !ROLE.has(prev)); // "the verify page", "my boss said": a noun; not "her supplier tobenna"
    const subj = i < 2 || !linked(i - 2) || SUBJECT.has(k(i - 2)); // "i'll text amaka", "pls call tunde", "text amaka"
    const cue = (PERSON_BEFORE_B.has(prev) && !OWNER.has(k(i - 2))) || (PERSON_BEFORE.has(prev) && subj);
    // the start of a clause: "mark said", "and grace told me"; not "not even asked"
    const clause = i === 0 || !linked(i - 1) || CLAUSE.has(prev);
    const place = cue || (ROLE.has(prev) && OWNER.has(k(i - 2)))
      || ((prev === 'to' || prev === 'from') && near(i - 1, TO_FROM_AFTER))
      || (prev === 'with' && near(i - 1, WITH_AFTER))
      || (prev === 'and' && (['me', 'i', 'you', 'him', 'her', 'us'].includes(k(i - 2)) || taken.has(i - 2)))
      || (next === 'and' && ['i', 'me'].includes(k(i + 2)));
    const word = isWord(x), list = onList(x);
    const unknownNext = linked(i) && !never(k(i + 1)) && !isWord(k(i + 1)) && linked(i + 1) && VERB_AFTER.test(k(i + 2)); // "njeri mwangi confirmed"
    // a plural or verb form of an English word ("files", "settings") is no name, though some are on the lists
    const form = /s$/.test(x) && ordinary(x.slice(0, -1));
    const take = list && !word && onTopList(x) ? !LOWER_NO.has(x) || place
      : list && !word ? place || PERSON_VERB.test(next) || unknownNext
      : list ? givenName(x) && !form && !det && ((PERSON_BEFORE_B.has(prev) && !OWNER.has(k(i - 2))) || (PERSON_VERB.test(next) && clause && !(next === 'paid' && x === 'bill' && !linked(i + 1)))) // REVIEW-E: "bill paid, thanks"
      : !word && !det && x.length >= 3 && NAME_SHAPE.test(x) && !compound(x) && (place || PERSON_VERB.test(next) || unknownNext);
    // REVIEW-E: at the start of a sentence, before a comma, colon, dash, question mark or 's ("akosua, can you send it",
    // "otieno's rent"): a name on any list; a word on no list only when it is called or has something of a person
    const mark = !take && !word && !det && /(?:^|[.!?\n]\s*)$/.test(text.slice(0, words[i].index!)) && (w !== baseWord(w) || /^(?:\s*[,:;?!]|\s+[-\u2013\u2014]\s)/u.test(text.slice(words[i].index! + w.length)));
    const called = mark && (list ? !LOWER_NO.has(x) : x.length >= 3 && NAME_SHAPE.test(x) && !compound(x)
      && (/^,\s+(?:can|could|would|will|did|do|are|have)\s+(?:you|u|we|i)\b/i.test(text.slice(words[i].index! + w.length)) || (w !== baseWord(w) && (E!.THING_OF.has(next) || E!.THING_OF_MORE.has(next)))));
    if (!take && !called) continue;
    // a family name right after it: a word that is no English word ("tunde bakare", "amaka okafor")
    let j = i;
    while (linked(j) && baseWord(words[j][0]) === words[j][0] && !/\p{Lu}/u.test(words[j + 1][0])) {
      const y = k(j + 1);
      // a family name that is also a word counts when it is on the lists and no verb ("cheikh fall", "kofi asante")
      if (STOP.has(y) || y.length < 2 || (isWord(y) || W!.casual.has(y) || W!.known.has(y)) && !(onList(y) && !VERB_AFTER.test(y) && !PERSON_VERB.test(y) && !OBJECT_AFTER.has(y))) break;
      // a common English word ("money", "fall") only before a verb: "cheikh fall confirmed", not "tunde money for"
      if (ordinary(y) && !W!.casual.has(y) && !(linked(j + 1) && (VERB_AFTER.test(k(j + 2)) || PERSON_VERB.test(k(j + 2))))) break;
      j++;
    }
    for (let t = i; t <= j; t++) taken.add(t);
    const s0 = words[i].index!, e0 = words[j].index! + baseWord(words[j][0]).length;
    out.push({ kind: 'name', start: s0, end: e0, text: text.slice(s0, e0), maybe: true });
    i = j;
  }
  return out;
}

// ---- REVIEW-E: first names that are also words or days ("Blessing", "Sunday", "Grace", "Hope") ----
// The word alone says nothing, so the sentence decides, in any letters: it does what only a person does ("Sunday will
// pay", "Blessing said", "grace hasnt replied"), somebody does to it what is done to people ("told Sunday", "remind
// hope"), it is greeted, called or signs ("Hi Grace,", "Grace, can you", "Thanks,\nHope"), or it stands beside a name
// ("Blessing and Precious said"). Days and months ask for more than the others, and never after a word about time
// ("on Sunday", "next May", "pay Friday").
const DAY = new Set('sunday monday tuesday wednesday thursday friday saturday january february march april may june july august september october november december'.split(' '));
function wordNames(text: string, found: Span[]): Span[] {
  if (!W || !E) return [];
  return E.wordNames(text, found, { W, CLAUSE, DAY, GREETING, OWNER, PERSON_VERB, ROLE, STOP, TITLES, WORD, baseWord, codeRanges, english, givenName, isWord, key, looksLikeCode, ordinary }); // REVIEW-E: the rule lives with its word tables (loaded later)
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
  // LANG-10: Jalan Sudirman No. 5, số 12 đường Lê Lợi, улица Ленина, д. 5, मकान नंबर 12, 東京都新宿区西新宿2丁目8番1号
  new RegExp(String.raw`(?<![\p{L}])(?:Jalan|Jl\.|Gang|Gg\.)\s?${CAP}(?:\s(?!No\b|Nomor\b)${CAP}){0,3}(?:,?\s(?:No\.?|Nomor)\s?\d{1,5}[A-Za-z]?)?`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}])(?:(?:[Ss]ố\s)?\d{1,5}[A-Za-z]?(?:\/\d{1,4})?\s)?(?:đường|Đường|phố|Phố)\s${CAP}(?:\s${CAP}){0,3}`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}])(?:улица|ул\.|проспект|пр-т|переулок|пер\.|бульвар|шоссе)\s?\p{Lu}\p{Ll}+(?:\s\p{Lu}\p{Ll}+)?(?:,?\s(?:д\.|дом)?\s?\d{1,5}[а-я]?)?(?:,?\s(?:кв\.|квартира)\s?\d{1,5})?`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}\p{M}])(?:मकान (?:नंबर|नं\.?)|फ्लैट (?:नंबर|नं\.?)|house no\.?|flat no\.?)\s?\d{1,5}[A-Za-z]?(?:,\s?[\p{L}\p{M}]+(?:\s[\p{L}\p{M}]+)?\s(?:मार्ग|रोड|नगर|कॉलोनी|Marg|Road|Nagar|Colony))?`, 'giu'),
  new RegExp(String.raw`(?:東京都|北海道|京都府|大阪府|\p{Script=Han}{2,3}県)?\p{Script=Han}{1,4}[市区町村]\p{Script=Han}{0,6}\d{1,4}丁目\d{1,4}(?:番地?|-)\d{1,4}号?`, 'gu'),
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
      if (TITLES.has(words[0].toLowerCase())) continue; // REVIEW-C: "a note to Dr. Rao": the title cue finds "Rao", "Dr" is no name
      if (words.some((w) => ORG_WORDS.has(w.toLowerCase()))) continue;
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
  // REVIEW-E: every name rule reads what is written in capitals like small letters (same places in the text)
  const read = asSmall(text), readFolded = read === text ? folded : foldText(read), own = (l: Span[]) => read === text ? l : l.map((f) => ({ ...f, text: text.slice(f.start, f.end) }));
  found.push(...own(cueSpans(read, readFolded, NAME_CUES, 'name')), ...cueSpans(text, folded, COMPANY, 'company'), ...cueSpans(text, folded, ADDRESS, 'address'), ...cueSpans(text, folded, [BIRTH, BIRTH_L10], 'birthdate'), ...handles(text), ...own(moreNames(read, readFolded)), ...own(capNames(read)));
  found.push(...own(lowerNames(read)));
  found.push(...own(wordNames(read, found))); // REVIEW-E: names that are also words or days, next to the names found so far
  const literal = (list: { kind: ShieldKind; value: string; maybe?: true }[]) => {
    for (const { kind, value: term, maybe } of list) {
      const t = term.trim();
      if (t.length < 2) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(t)}(?![\\p{L}\\p{N}_])`, 'giu');
      for (const m of text.matchAll(re)) found.push({ kind, start: m.index, end: m.index + m[0].length, text: m[0], ...(maybe ? { maybe } : {}) });
    }
  };
  // a name or company found once is hidden wherever else it appears in the message ("Maria Lopez ... Maria Lopez")
  const cued = found.filter((f) => f.kind === 'name' || f.kind === 'company').map((f) => ({ kind: f.kind, value: f.text, maybe: f.maybe }));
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
      else if (f.start === prev.start && f.end === prev.end && f.kind === 'custom') out[out.length - 1] = f; // the user's own word list names it
      else if (!!f.maybe !== !!prev.maybe && f.kind !== prev.kind) { if (prev.maybe) out[out.length - 1] = f; } // a sure find of another kind wins over a "maybe a name" ("Adresim Ataturk Mahallesi")
      else if (f.end > prev.end) out[out.length - 1] = { kind: longer.kind, start: prev.start, end: f.end, text: text.slice(prev.start, f.end), ...(f.maybe && prev.maybe ? { maybe: true as const } : {}) };
      else if (!f.maybe && prev.maybe) { const { maybe: _m, ...sure } = prev; out[out.length - 1] = sure; } // a sure find inside a maybe one makes it sure
      continue;
    }
    out.push(f);
  }
  // REVIEW-E: "New Year's Eve" is a day
  for (let i = out.length - 1; i >= 0; i--) if (/^eve$/i.test(out[i].text) && /(?:year['\u2019]?s?|christmas|halloween|wedding)\s$/i.test(text.slice(0, out[i].start))) out.splice(i, 1);
  // REVIEW-B: a "maybe a name" right after an address is the rest of the address ("Gul Sokak No: 5/3, Kadikoy")
  for (let i = 1; i < out.length; i++) {
    const s = out[i], p = out[i - 1];
    if (s.maybe && p.kind === 'address' && /^,\s?$/.test(text.slice(p.end, s.start))) out[i] = { kind: 'address', start: s.start, end: s.end, text: s.text };
  }
  return out.filter((s) => s.text !== '\u0000' && !show.has(s.text.toLowerCase()));
}

/** REVIEW-C: a message written all in small letters (at least 12 letters): names are easier to miss there. */
export function writtenInSmall(text: string): boolean {
  const letters = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/\S+/g, '').replace(/[^\p{L}]/gu, '');
  return letters.length >= 12 && !/\p{Lu}/u.test(letters) && /\p{Ll}/u.test(letters);
}
export const SMALL_LETTERS_LINE = 'You write in small letters, so a name is easier to miss. Tap any word to hide it.';
export const CAPITALS_LINE = 'You write in capitals, so a name is easier to miss. Tap any word to hide it.';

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
  const maxTok = 18; // "[BIRTH_DATE_9999]"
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
  const parts = [...counts].map(([k, n]) => (n > 1 ? `${n} ${k === 'birthdate' ? 'dates of birth' : `${KIND_WORD[k]}${KIND_WORD[k].endsWith('s') ? 'es' : 's'}`}` : `${/^[aeiouAEIOU]/.test(KIND_WORD[k]) ? 'an' : 'a'} ${KIND_WORD[k]}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing';
}
