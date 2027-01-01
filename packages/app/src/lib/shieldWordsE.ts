// REVIEW-E: the word tables of wordNames (first names that are also words or days), loaded with the other word lists
// (shield.ts loadShieldWords), so the first load of the app does not carry them. wordNames itself lives here for the same
// reason; shield.ts hands it the helpers it shares with the other rules.
import type { Span } from './shield.ts';
/** What wordNames uses of shield.ts (the same objects, so both files keep one rule set). */
export interface WordNameHelpers { W: any; CLAUSE: any; DAY: Set<string>; GREETING: any; OWNER: any; PERSON_VERB: any; ROLE: any; STOP: any; TITLES: any; WORD: RegExp; baseWord: (w: string) => string; codeRanges: (t: string) => [number, number][]; english: (t: string) => boolean; givenName: (...a: any[]) => any; isWord: (k: string) => boolean; key: (w: string) => string; looksLikeCode: (t: string) => boolean; ordinary: (k: string) => boolean }
/** First names of people, mostly West African, that the lists miss or only know as days. */
export const WORD_GIVEN = new Set('sunday monday tuesday wednesday thursday friday saturday gift favour favor goodness happiness testimony comfort success innocent goodluck confidence endurance marvellous marvelous praise divine lucky promise miracle wisdom'.split(' '));
/** On the lists as first names, but at the start of a sentence nearly always somebody's role or a plain word. */
export const ROLE_NAME = new Set('judge king queen major general captain chief baby son guy bishop deacon saint coach doctor legend royal honor story page reader buddy junior sir lady miss love dear honey ace case true early noble sincere messiah pope'.split(' '));
export const NEVER = new Set('you him her she they them his our your can don not one two her hers him how who why what when where here there this that these those and but for the are was were has had any all now new old out off too yes'.split(' '));
/** In small letters a helping verb: a name only before a form that cannot follow one ("will said", "told may about"). */
export const HELPER = new Set(['will', 'may']);
export const TIME_BEFORE = new Set('on last next this every each by until till since before after from to in of early late mid past coming following easter palm super good happy black cyber one some any a an the another for'.split(' '));
export const MODAL = new Set('will can could should would might must may wont cant couldnt shouldnt wouldnt didnt doesnt did does never always just still also already don dey gonna'.split(' '));
export const BETWEEN = new Set('not also just never always still probably definitely only soon finally really now even'.split(' '));
export const DO_DAY = 'leave move pay send call text email buy sell tell say ask owe sign lend borrow drive cook pick reply refuse agree confirm marry quit resign apologise apologize forget write visit invite answer'.split(' ');
export const DO = new Set([...DO_DAY, ...'come go bring give join help think want wait meet talk speak know hate love like thank move leave stay see get take make be need'.split(' ')]);
export const DO_D = new Set(DO_DAY);
export const DONE = new Set('paid sent said told asked called texted emailed bought sold signed confirmed replied agreed refused quit resigned borrowed lent promised married apologised apologized answered forgotten written brought given left arrived moved gone stopped started been taken lost agreed complained'.split(' '));
export const DONE_NOT_DAY = new Set('brought given left arrived moved gone stopped started been taken lost'.split(' '));
export const DOING_NOT_DAY = new Set('coming going bringing waiting leaving staying moving working getting looking trying planning starting running arriving'.split(' '));
export const DOING = new Set([...DOING_NOT_DAY, ...'paying sending calling texting asking selling buying driving cooking crying sleeping lying complaining shouting borrowing speaking talking meeting fighting arguing dating visiting flying travelling traveling studying teaching cleaning renting hiring suing cheating signing joining marrying refusing writing telling saying'.split(' ')]);
/** More that only a person does or is: the first list also of a name that is a day. */
/** Names that also say what a thing is like: "frank answers", "olive runs". */
export const QUALITY = new Set('frank rich innocent christian divine precious lucky olive violet hazel amber jade ruby pearl crystal rose summer grant gift'.split(' '));
export const DID_DAY = new Set('moved answered answers graduated apologized apologised transferred deposited collected cooked cooks drove drives booked ordered cancelled canceled lives hung returned picked dropped resigned travelled traveled insulted threatened arrested divorced lied lies snores drinks smokes'.split(' '));
export const DID = new Set([...DID_DAY, ...'left arrived helped stopped started passed died lost found split picks drops handles manages runs teaches studies speaks helps'.split(' ')]);
export const IS_LIKE = new Set('angry upset pregnant tired sick ill drunk asleep awake jealous unemployed divorced worried scared mad furious annoyed single stressed depressed embarrassed confused married engaged retired homeless allergic vegan vegetarian pissed nervous shy lazy dishonest'.split(' '));
export const GOT = new Set('married divorced fired promoted engaged sick angry hired arrested robbed drunk pregnant hurt lost paid stuck mad upset'.split(' '));
/** "is supposed to send", "was going to call" */
export const ABOUT_TO = new Set('supposed going trying planning about able ready meant happy willing unable refusing allowed due'.split(' '));
export const VERB_NOT_DAY = /^(?:felt|feels|brought|gave|hasnt|doesnt|didnt|blocked|joined|stole)$/;
export const DONE_TO = new Set('tell told telling remind reminded reminding owe owes owed thank thanked marry married marrying convince convinced'.split(' '));
export const DONE_TO_MORE = new Set('invite invited introduce introduced forgive forgave forgiven blame blamed text texted email emailed hire hired fire fired'.split(' ')); // not for days: "i emailed sunday"
export const ASKED_ABOUT = new Set('to about for if whether what why how when where who'.split(' '));
export const THING_OF = new Set('phone number address email wife husband mum mom mother father dad sister brother son daughter salary passport birthday account house flat car boss landlord lawyer doctor cv whatsapp bank'.split(' '));
export const THING_OF_MORE = new Set('rent money payment contract invoice order share turn loan visa'.split(' '));
export const SIGN_OFF = /(?:^|\n)[^\S\n]*(?:many thanks|thanks|thank you|thx|(?:kind |best |warm )?regards|best(?: wishes)?|all the best|cheers|love|sincerely|yours(?: truly| sincerely| faithfully)?|take care|xx?)[,!.]?[^\S\n]*\n\s*$/i;
/** Word names that are hardly ever the thing itself in small letters ("blessing will come", not "hope will come"). */
export const PERSONAL = new Set('blessing precious mercy grace patience joy faith favour goodluck mark bill frank rob drew dean jack sue pat rose lily daisy violet ivy hazel ruby pearl jade amber victor christian dawn eve iris'.split(' '));
export const MET_WITH = new Set('lunch dinner breakfast coffee drinks met meet meeting talked spoke speak chatted chat call date fight fought argued appointment'.split(' '));
/** Names that are food: "dinner with rice", "coffee with honey". */
export const FOOD = new Set('rice olive ginger pepper basil sage rosemary cherry apple clementine plum berry candy cookie brandy sherry honey bean kale thyme mint saffron juniper peaches lemon lime fig date coco cocoa mocha chai pita'.split(' '));
export const TALK_TO = new Set('forward forwarded answer transferred transfer send sent sending give gave given giving text message email letter note reply replied write wrote talk talked talking speak spoke said say lend lent owe owed pay paid sell sold invoice money went message'.split(' '));
export const AFTER_NAME = new Set('about for on at by and this that today tomorrow yesterday tonight please pls asap before after from when if because so now again last next saying asking explaining'.split(' '));
/** Words a new sentence part starts after, besides CLAUSE: "yesterday grace called", "i heard sunday quit his job". */
export const CLAUSE_MORE = new Set('yesterday today tonight tomorrow later recently finally meanwhile suddenly week month year night morning evening afternoon weekend ago hear heard sure glad sorry sad happy afraid wish believe suppose assume figured noticed saw where why how what who says saying mean means told'.split(' '));
export const GIVEN_TO = new Set('lend lent loaned owe owes owed give gave given giving show showed shown offer offered send sent pay paid buy bought sell sold hand handed'.split(' '));
export const GIVEN_TO_DAY = new Set('lend lent loaned owe owes owed give gave send sent show showed offer offered handed'.split(' '));
export const SAID_THAT = new Set('hear heard said say says saying think thought know knew told tell believe hope guess sure glad sorry mean means meant so now noticed saw see remember remembered forgot agree agreed promise promised confirmed confirm seems happy sad afraid fact'.split(' '));
export const THEIR = new Set('his her their my our your the a an'.split(' '));
export const SUBJ_AFTER = new Set(['i', 'we', 'he', 'she', 'they', 'you', 'it', 'im', 'ill']);

export function wordNames(text: string, found: Span[], h: WordNameHelpers): Span[] {
  const { W, CLAUSE, DAY, GREETING, OWNER, PERSON_VERB, ROLE, STOP, TITLES, WORD, baseWord, codeRanges, english, givenName, isWord, key, looksLikeCode, ordinary } = h;
  if (looksLikeCode(text) || !english(text)) return [];
  const skip = codeRanges(text);
  const words = [...text.matchAll(WORD)].filter((m) => !skip.some(([a, b]) => m.index! >= a && m.index! < b));
  const end = (i: number) => words[i].index! + words[i][0].length;
  const linked = (i: number) => i >= 0 && i + 1 < words.length && /^[^\S\n]+$/.test(text.slice(end(i), words[i + 1].index)); // one space apart
  const k = (i: number) => (i >= 0 && i < words.length ? key(baseWord(words[i][0])) : '');
  const raw = (i: number) => (i >= 0 && i < words.length ? key(words[i][0]).replace(/'/g, '') : '');
  const nx = (i: number) => (linked(i) ? raw(i + 1) : ''), pv = (i: number) => (linked(i - 1) ? raw(i - 1) : '');
  const capital = (i: number) => /^\p{Lu}/u.test(words[i][0]);
  const isName = (i: number) => i >= 0 && i < words.length && (hid.has(i) || found.some((f) => f.kind === 'name' && f.start <= words[i].index! && f.end >= words[i].index! + baseWord(words[i][0]).length));
  const hid = new Set<number>();
  const may = (i: number): boolean => { // a first name that is also a word, a day or a month
    const x = k(i);
    if (i < 0 || i >= words.length || x.length < 3 || ROLE.has(x) || ROLE_NAME.has(x) || TITLES.has(x) || NEVER.has(x) || (STOP.has(x) && !W!.first.has(x)) || W!.casual.has(x)) return false;
    if (/s$/.test(x) && x !== 'miles' && x !== 'princess' && !WORD_GIVEN.has(x) && ordinary(x.slice(0, -1))) return false; // "Sales", "rights"
    return (givenName(x) || WORD_GIVEN.has(x)) && (isWord(x) || DAY.has(x));
  };
  /** What follows word i is something only a person does. `many`: two names before it ("Grace and Hope are coming"). */
  const acts = (i: number, day: boolean, many = false): boolean => {
    let at = i; // "sunday just texted me", "hope never replied"
    while (/^(?:just|never|always|also|already|finally|still|only|really|even|probably|once|actually)$/.test(nx(at)) && PERSON_VERB.test(nx(at + 1))) at++;
    const a = nx(at);
    if (!a || (a === 'knows' && k(i) === 'goodness')) return false;
    if (a === 'quit') return !linked(i + 1) || THEIR.has(nx(i + 1)) || ['last', 'yesterday', 'today', 'without', 'because'].includes(nx(i + 1));
    if (PERSON_VERB.test(a) && !(day && VERB_NOT_DAY.test(a))) return !(a === 'paid' && !linked(at + 1)); // "Bill paid."
    if (HELPER.has(k(i)) && !capital(i)) return false;
    const b1 = nx(at + 1);
    if (/^(?:work|works|worked)$/.test(a)) return ['at', 'for', 'as', 'with', 'from', 'here', 'there', 'late', 'nights'].includes(b1) && !(day && b1 === 'for') && !(b1 === 'for' && ['me', 'us', 'you'].includes(nx(at + 2)));
    if (/^(?:keeps|kept)$/.test(a) && /ing$/.test(b1)) return true;
    if (a === 'was' && b1 === 'born') return true;
    if (/^(?:lost|found|broke|left|took|changed|kept|used|opened|closed|sold|bought|packed|hid)$/.test(a) && ['his', 'her', 'their', 'my', 'our'].includes(b1)) return true;
    if ((day ? DID_DAY : DID).has(a)) return !(QUALITY.has(k(i)) && /s$/.test(a)) || ['my', 'me', 'his', 'her', 'the', 'a', 'us', 'them', 'our', 'their'].includes(b1); // not "Frank answers help"
    if (a === 'got' && GOT.has(b1)) return true;
    let j = i + 1;
    if (/^(?:hasnt|havent|has|had|have|hadnt)$/.test(a) && (many || a !== 'have')) { while (BETWEEN.has(nx(j))) j++; return DONE.has(nx(j)) && !(day && DONE_NOT_DAY.has(nx(j))); }
    if (/^(?:is|was|isnt|wasnt)$/.test(a) || (many && /^(?:are|were|arent|werent)$/.test(a))) {
      while (BETWEEN.has(nx(j))) j++;
      const b = nx(j);
      if (IS_LIKE.has(b) && (b !== 'sick' || nx(j + 1) !== 'of')) return true;
      if (b === 'running' && ['out', 'low', 'thin'].includes(nx(j + 1))) return false; // "Patience is running out."
      if (ABOUT_TO.has(b) && nx(j + 1) === 'to') { const c = nx(j + 2); return (day ? DO_D : DO).has(c) && !(c === 'be' || c === 'come' && !many); }
      return DOING.has(b) && !(day && DOING_NOT_DAY.has(b));
    }
    if (MODAL.has(a)) { while (BETWEEN.has(nx(j))) j++; const b = nx(j); return (day ? DO_D : DO).has(b) && !(b === 'pay' && nx(j + 1) === 'off') && !(b === 'be' && !DOING.has(nx(j + 1))) && !(!day && ['come', 'help', 'bring', 'give', 'need', 'take', 'make', 'get', 'go', 'see'].includes(b) && !capital(i) && !PERSONAL.has(k(i))); }
    if (many && /^(?:want|think|say|know|owe|went|came|left|met|live|got|need)$/.test(a)) return true;
    if (!day && /^(?:sends|asks|keeps|lives|drives|cooks|texts|pays|calls)$/.test(a)) return !['pays', 'calls'].includes(a) || ['me', 'us', 'him', 'her', 'them', 'my', 'his', 'our', 'the', 'rent'].includes(nx(i + 1));
    return false;
  };
  const take = (i: number) => { if (!isName(i)) hid.add(i); };
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < words.length; i++) {
    if (!may(i) || isName(i)) continue;
    const x = k(i), day = DAY.has(x), before = pv(i), w = words[i][0], after = text.slice(end(i));
    if (day && (before === 'to' || before === 'from') && ['about', 'saying', 'asking', 'explaining', 'that'].includes(nx(i)) && [1, 2, 3, 4].some((d) => TALK_TO.has(raw(i - 1 - d)))) { take(i); continue; }
    const thatClause = before === 'that' && SAID_THAT.has(pv(i - 1)); // "did you hear that grace quit", not "that grace"
    const sum = GIVEN_TO.has(before) && /^\s(?:[$\u20ac\u00a3\u20a6]\s?\d|\d[\d.,]*\s?(?:k|dollars?|bucks|euros?|pounds?|naira|cedis?|shillings?|rand|lira|rupees?|usd|eur|gbp|ngn)\b)/i.test(after); // "lent sunday 300 dollars"
    if ((OWNER.has(before) && !thatClause) || (day && TIME_BEFORE.has(before)) || /[\d/_-]$/.test(text.slice(0, words[i].index)) || (/^[-_/]?\d|^-\p{L}|^ \d/u.test(after) && !sum)) continue;
    const head = i === 0 || !linked(i - 1); // the start of a sentence, a line or a clause
    const clause = head || thatClause || CLAUSE.has(before) || CLAUSE_MORE.has(before);
    // inside a longer name of a thing ("The White House said", "Sales Team"): not read here
    const part = (linked(i - 1) && capital(i - 1) && linked(i - 2) && !head && !clause && !isName(i - 1) && !GREETING.has(before)) || (linked(i) && capital(i + 1) && !isName(i + 1) && !may(i + 1) && nx(i) !== 'i');
    if (part) continue;
    if (acts(i, day) && (clause || capital(i))) { take(i); continue; }
    // "Is Sunday going to sign?", "did grace pay", "has hope replied"
    if (!head && (!linked(i - 2) || CLAUSE.has(pv(i - 1)) || CLAUSE_MORE.has(pv(i - 1)))) {
      const b = nx(i), to = ABOUT_TO.has(b) && nx(i + 1) === 'to' ? nx(i + 2) : '';
      if (/^(?:is|was|isnt|wasnt)$/.test(before) && b === 'moving' && ['out', 'in', 'back', 'to', 'away'].includes(nx(i + 1))) { take(i); continue; }
      if (/^(?:is|was|isnt|wasnt)$/.test(before) && (to ? (day ? DO_D : DO).has(to) && to !== 'be' && to !== 'come' : DOING.has(b) && !(day && DOING_NOT_DAY.has(b)))) { take(i); continue; }
      if (/^(?:did|does|didnt|doesnt|can|could|should|would|will)$/.test(before) && (day ? DO_D : DO).has(b) && !(!day && ['be', 'come', 'help', 'bring', 'give', 'need', 'take', 'make', 'get', 'go'].includes(b) && !PERSONAL.has(x))) { take(i); continue; }
      if (/^(?:has|hasnt|had)$/.test(before) && DONE.has(b) && !(day && DONE_NOT_DAY.has(b))) { take(i); continue; }
    }
    // "me and grace", "grace and i are late", "Sunday and I"; "my accountant joy says"
    if (before === 'and' && ['me', 'i', 'him', 'her', 'us', 'you'].includes(pv(i - 1)) && !HELPER.has(x) && (!day || /^(?:split|went|are|were|have|had|got|live|will|met)$/.test(nx(i)))) { take(i); continue; }
    if (nx(i) === 'and' && ['i', 'me'].includes(nx(i + 1)) && clause) { take(i); continue; }
    if (ROLE.has(before) && OWNER.has(pv(i - 1)) && pv(i - 1) !== 'the' && (!day || acts(i, false)) && !HELPER.has(x)) { take(i); continue; }
    // "Blessing and Precious said", "Grace and Hope are coming", "Tunde and Sunday"
    if (nx(i) === 'and' && linked(i + 1) && (may(i + 2) || isName(i + 2)) && clause) {
      const both = acts(i + 2, day && DAY.has(k(i + 2)), true);
      if (both) { take(i); if (may(i + 2)) take(i + 2); continue; }
      if (isName(i + 2) && !day && capital(i)) { take(i); continue; }
    }
    if (before === 'and' && isName(i - 2) && !SUBJ_AFTER.has(nx(i)) && (!day || capital(i))) { take(i); continue; }
    // done to a person: "told Sunday about it", "remind hope to pay", "asked Friday about the key"
    if (!HELPER.has(x) && ((before === 'let' && nx(i) === 'know') || (before === 'to' && pv(i - 1) === 'according') || (!day && before === 'use' && nx(i) === 'as'))) { take(i); continue; }
    // "meet grace at the airport", "called hope twice"
    if (!head && !OWNER.has(pv(i - 1)) && !HELPER.has(x) && !FOOD.has(x) && !QUALITY.has(x) && (day ? /^(?:called|call|texted|emailed)$/.test(before) && nx(i) === 'twice' : /^(?:meet|met|call|called|visit|visited|hug|hugged|kissed|sued|arrested|evicted)$/.test(before) && (!linked(i) || ['at', 'in', 'on', 'tomorrow', 'tonight', 'today', 'again', 'about', 'back', 'twice', 'and', 'yesterday', 'last', 'next', 'for', 'when'].includes(nx(i))))) { take(i); continue; }
    if (!head && !(before === 'thank' && x === 'goodness') && (DONE_TO.has(before) || (!day && DONE_TO_MORE.has(before)) || (/^(?:ask|asked|asking)$/.test(before) && ASKED_ABOUT.has(nx(i)))) && !OWNER.has(pv(i - 1)) && !(day && SUBJ_AFTER.has(nx(i))) && !(HELPER.has(x) && !capital(i) && !ASKED_ABOUT.has(nx(i)))) { take(i); continue; }
    // "lent grace 300 dollars", "gave Sunday the keys", "don't trust hope with money"
    if (!head && !OWNER.has(pv(i - 1)) && ((day ? GIVEN_TO_DAY : GIVEN_TO).has(before) && (sum || (capital(i) && linked(i + 1) && nx(i) !== 'to' && /^(?:gave|give|lent|lend|showed|offered|handed)$/.test(before)) || (THEIR.has(nx(i)) || ['some', 'another', 'money', 'cash', 'this', 'that', 'these'].includes(nx(i))) && linked(i + 1))
      || /^(?:trust|trusted|help|helped|believe|believed|visit|visited)$/.test(before) && ['with', 'to', 'about', 'when', 'because', 'again'].includes(nx(i)) && !(day && nx(i) !== 'with')) && !HELPER.has(x)) { take(i); continue; }
    // "lunch with grace", "a text to hope about it", "the money went to precious"
    if (!head && !HELPER.has(x) && !FOOD.has(x) && ((before === 'with' && MET_WITH.has(pv(i - 1))) || (!day && (before === 'to' || before === 'from') && [1, 2, 3, 4].some((d) => TALK_TO.has(raw(i - 1 - d))) && (!linked(i) || AFTER_NAME.has(nx(i)))))) { take(i); continue; }
    // a first name the lists do not have, with a capital in the middle of a sentence ("The invoice is for Gift.")
    if (capital(i) && !head && !day && WORD_GIVEN.has(x) && !givenName(x) && !(linked(i - 1) && capital(i - 1)) && !(linked(i) && capital(i + 1))) { take(i); continue; }
    // greeted, called, or the one who signs
    if (/^(?:hi|hey|hello|dear)$/.test(before) && (!day || /^\s*(?:[,!.?]|$|\n|\s(?:can|could|did|do|are|how|what|when|where|please|pls|i|we|this|its|thanks)\b)/i.test(after))) { take(i); continue; }
    if (capital(i) && head && !day && /(?:^|[.!?\n]\s*)$/.test(text.slice(0, words[i].index)) && /^(?:,\s+(?:can|could|would|will|did|do|are|have|please|pls|thanks|thank|sorry|i|i'm|we|call|send|when|where|what|how|why)\b|:\s+\S)/i.test(after)) { take(i); continue; }
    if (head && (!day || capital(i)) && /(?:^|[.!?\n]\s*)$/.test(text.slice(0, words[i].index)) && /^,\s+(?:can|could|would|will|did|do|are|have)\s+(?:you|u|we|i)\b/i.test(after)) { take(i); continue; }
    if ((capital(i) || !day) && /^\s*(?:\n|$)/.test(after) && SIGN_OFF.test(text.slice(0, words[i].index))) { take(i); continue; }
    // what is somebody's: "Blessing's phone", "sunday's wife"
    if (w !== baseWord(w) && clause && (THING_OF.has(nx(i)) || (!day && THING_OF_MORE.has(nx(i))))) take(i);
  }
  return [...hid].map((i) => { const s0 = words[i].index!, e0 = s0 + baseWord(words[i][0]).length; return { kind: 'name' as const, start: s0, end: e0, text: text.slice(s0, e0), maybe: true as const }; });
}
