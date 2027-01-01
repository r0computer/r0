// LANG-10: typed orders in ten more languages beside English and Turkish: Spanish, Portuguese, French, German, Italian,
// Indonesian, Vietnamese, Russian (verb first, like English) and Hindi, Japanese (verb at the end, like Turkish).
// The verb-first ones are turned word by word into the English sentence tradeOrder.ts already reads, and only when the
// message starts with an order verb of one of them; Hindi and Japanese get their own few shapes. Nothing is guessed:
// what does not fit a shape is an ordinary message. Pure: no network, no storage.

export type Side = 'buy' | 'sell' | 'swap';

const words = (s: string) => new Set(s.split(' '));
const BUY = words('compra compre comprar compro cómprame comprame compremos achète achete acheter achetez achète-moi kaufe kauf kaufen kaufst compri comprare comprami beli belikan membeli mua купи купить куплю купите покупай');
const SELL = words('vende vender vendo venda vendas vends vendre vendez verkaufe verkauf verkaufen vendi vendere vendimi jual jualkan menjual bán продай продать продам продайте продавай');
const SWAP = words('cambia cambiar cambie intercambia intercambiar convierte convertir convierta troca trocar troque converte converter converta échange echange échanger echanger convertis change tausche tausch tauschen wechsle wechsel wechseln umtauschen konvertiere scambia scambiare converti convertire tukar tukarkan menukar konversi ubah đổi обменяй обменять поменяй поменять конвертируй');

/** Words that start a question in these languages; such a message is never an order (most also end with "?"). */
const QUESTION = /^(?:c[oó]mo|qu[eé]|por ?qu[eé]|cu[aá]ndo|d[oó]nde|cu[aá]l|cu[aá]nto|deber[ií]a|debo|puedo|es|est[aá]|quando|onde|qual|quanto|devo|posso|comment|pourquoi|quand|o[uù]|quel|quelle|combien|dois|puis|est-ce|faut|wie|was|warum|wann|wo|welche[rsn]?|soll|sollte|kann|ist|lohnt|come|cosa|perch[eé]|dove|quale|conviene|bagaimana|apa|apakah|kenapa|mengapa|kapan|dimana|di mana|berapa|haruskah|bisakah|bolehkah|t[aạ]i sao|l[aà]m sao|khi n[aà]o|[oở] đ[aâ]u|c[oó] n[eê]n|bao nhi[eê]u|как|что|почему|зачем|когда|где|какой|какую|стоит|можно|сколько|ли)(?=[\s,]|$)/iu;
const Q_HI = /(?:^|\s)(?:क्या|कैसे|क्यों|कब|कहाँ|कहां|कितना|कितने|kya|kaise|kyun|kyon|kitna)(?=\s|$)/iu;
const Q_JA = /(?:か|かな|かしら|ですか|ますか|べき|どう|なぜ|いつ|どこ|どれ|いくら|[？?])\s*$|^(?:どう|なぜ|いつ|どこ|どれ|いくら)/u;
/** True when the text is a question in one of the ten languages. */
export const isQuestion = (t: string) => QUESTION.test(t) || Q_HI.test(t) || Q_JA.test(t);

/** Phrases first (several words), then single words; '' drops the word. */
const PHRASES: [RegExp, string][] = [
  [/(?:^|\s)(?:por favor|s['’]il (?:te|vous) pla[iî]t|per favore|l[aà]m [oơ]n|gi[uú]p t[oô]i|b[aâ]y gi[oờ]|ngay b[aâ]y gi[oờ]|tolong|mohon)(?=\s|$)/giu, ' '],
  [/^(?:yo )?(?:quiero|quisiera|quero|queria|je veux|je voudrais|voglio|vorrei|saya mau|saya ingin|aku mau|mau|ingin|t[oô]i mu[oố]n|mu[oố]n|я хочу|хочу|хотел бы)\s+/iu, ''],
  [/(?:^|\s)chuy[eể]n đ[oổ]i(?=\s|$)/giu, ' đổi'],
  [/(?:^|\s)(?:la |a |die |una )?(?:mitad|metade|moiti[eé]|h[aä]lfte|met[aà]|setengah|separuh|m[oộ]t n[uử]a|n[uử]a|половин[уа])(?=\s|$)/giu, ' half'],
  [/(?:^|\s)(?:un |um |une? |ein |einen )?(?:cuarto|quarto|quart|viertel|seperempat|m[oộ]t ph[aầ]n t[uư]|четверть)(?=\s|$)/giu, ' quarter'],
  [/(?:^|\s)(?:t[aấ]t c[aả])(?=\s|$)/giu, ' all'],
  [/(?:^|\s)c[uủ]a t[oô]i(?=\s|$)/giu, ' '],
  [/(?:^|\s)(?:đ[oô] la|đ[oô]|d[oó]lar(?:es)?|dollari?|dollars?|доллар(?:ов|а|ы)?|бакс(?:ов|а)?)(?=\s|$)/giu, ' usd'],
  [/(?:^|\s)por valor de(?=\s|$)/giu, ' worth'],
];
const MAP: Record<string, string> = {
  // with
  con: 'with', com: 'with', avec: 'with', mit: 'with', dengan: 'with', pakai: 'with', menggunakan: 'with', 'bằng': 'with', usando: 'with', utilisant: 'with',
  // for (paid in return, or the amount it is worth)
  por: 'for', pour: 'for', contre: 'for', 'für': 'for', fur: 'for', gegen: 'for', per: 'for', untuk: 'for', senilai: 'for', 'lấy': 'for', 'за': 'for', 'на': 'for',
  // to / into
  a: 'to', 'à': 'to', em: 'to', en: 'to', in: 'to', zu: 'to', ke: 'to', menjadi: 'to', jadi: 'to', sang: 'to', 'thành': 'to', 'в': 'to', 'во': 'to',
  // of
  de: 'of', d: 'of', di: 'of', du: 'of', von: 'of', vom: 'of', dari: 'of', 'của': 'of', del: 'of', do: 'of', da: 'of', dos: 'of', das: 'of', dei: 'of', della: 'of', delle: 'of', degli: 'of', dello: 'of',
  al: 'to', ao: 'to', aos: 'to', au: 'to', aux: 'to', zum: 'to', zur: 'to',
  // all
  todo: 'all', toda: 'all', todos: 'all', todas: 'all', tudo: 'all', tout: 'all', toute: 'all', tous: 'all', toutes: 'all', alle: 'all', allen: 'all', tutto: 'all', tutti: 'all', tutta: 'all', tutte: 'all', semua: 'all', seluruh: 'all', 'все': 'all', 'всё': 'all', 'весь': 'all', 'всю': 'all',
  // dropped: articles, possessives, "now"
  el: '', la: '', los: '', las: '', le: '', les: '', l: '', des: '', der: '', die: '', den: '', dem: '', il: '', lo: '', gli: '', i: '', o: '', os: '', as: '', un: '', una: '', uno: '', une: '', ein: '', eine: '', einen: '', um: '', uma: '',
  mi: '', mis: '', meu: '', meus: '', minha: '', minhas: '', mon: '', ma: '', mes: '', mein: '', meine: '', meiner: '', meinen: '', meines: '', mio: '', mia: '', miei: '', mie: '', saya: '', aku: '', 'tôi': '', 'мой': '', 'моя': '', 'мои': '', 'моих': '', 'моего': '', 'мою': '', 'моём': '',
  ahora: '', agora: '', maintenant: '', jetzt: '', sofort: '', adesso: '', ora: '', subito: '', sekarang: '', ngay: '', 'сейчас': '', 'срочно': '', bitte: '', 'пожалуйста': '', favor: '', stp: '', svp: '',
};

/** A verb-first message in one of the eight languages, as the English sentence tradeOrder.ts reads; undefined otherwise. */
export function toEnglish(text: string): string | undefined {
  let t = text.toLowerCase().normalize('NFC').replace(/(^|\s)([dlj])['’](?=\p{L})/gu, '$1$2e ');
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  // German with a helper verb at the front and the verb at the end: "ich will 100 usdc in eth tauschen"
  t = t.trim().replace(/^(?:ich )?(?:will|möchte|moechte|würde gern|wuerde gern)\s+(.+)\s+(\p{L}+)$/u, (all, rest, v) => (BUY.has(v) || SELL.has(v) || SWAP.has(v) ? `${v} ${rest}` : all));
  const w = t.split(/\s+/).filter(Boolean);
  if (!w.length) return undefined;
  const side: Side | undefined = BUY.has(w[0]) ? 'buy' : SELL.has(w[0]) ? 'sell' : SWAP.has(w[0]) ? 'swap' : undefined;
  if (!side || (w[0] === 'change' && !/\b(?:contre|en|à)\b/.test(t))) return undefined; // "change" alone is English
  const rest = w.slice(1).map((x) => (x in MAP ? MAP[x] : x)).filter(Boolean);
  // "half of usdc" and "all of usdc" read the same in English; a dangling "of" after "all" is dropped
  return [side, ...rest].join(' ').replace(/\ball of of\b/g, 'all of').replace(/\bof of\b/g, 'of');
}

/** What tradeOrder.ts needs from a verb-last message: the verb and the words before it, in its own small grammar. */
export type Tail = { side: Side; pay?: string; receive?: string; with?: boolean };

const HI_BUY = /\s+(?:खरीदो|खरीदें|खरीदिए|खरीदिये|खरीद लो|खरीद दो|खरीदना है|खरीदना|kharido|kharid lo|kharid do|kharidein|kharide|kharidna hai)$/iu;
const HI_SELL = /\s+(?:बेचो|बेचें|बेचिए|बेचिये|बेच दो|बेचना है|बेचना|becho|bech do|bechein|bechna hai)$/iu;
const HI_SWAP = /\s+(?:बदलो|बदलें|बदलिए|बदल दो|बदलना है|badlo|badal do|badlein|(?:एक्सचेंज|स्वैप|कन्वर्ट|exchange|swap|convert) (?:करो|करें|कर दो|karo|kar do|karein))$/iu;
/** Hindi, Devanagari or written in Latin letters: "100 डॉलर का eth खरीदो", "100 usdc से eth खरीदो", "0.1 eth को usdc में बदलो". */
export function hindiTail(text: string): Tail | undefined {
  let t = ` ${text.toLowerCase().normalize('NFC')} `
    .replace(/\s(?:डॉलर|डालर|dollar|dollars|dolar)(?=\s)/giu, ' usd')
    .replace(/\s(?:आधा|आधे|aadha|adha|aadhe)(?=\s)/giu, ' half')
    .replace(/\s(?:सारा|सारे|सब|पूरा|पूरे|saara|sara|sab|poora|pura|saare)(?=\s)/giu, ' all')
    .replace(/\s(?:मेरा|मेरी|मेरे|mera|meri|mere|कृपया|kripya|please|अभी|abhi)(?=\s)/giu, ' ')
    .replace(/\s+/g, ' ').trim();
  let side: Side | undefined;
  for (const [re, s] of [[HI_BUY, 'buy'], [HI_SELL, 'sell'], [HI_SWAP, 'swap']] as const) if (re.test(t)) { side = s; t = t.replace(re, ''); break; }
  if (!side) return undefined;
  let m: RegExpExecArray | null;
  if (side === 'buy') {
    if ((m = /^(.+?)\s+(?:का|की|के|ka|ki|ke|वाला|wala)\s+(\S+)$/iu.exec(t))) return { side, pay: m[1], receive: m[2] };
    if ((m = /^(.+?)\s+(?:से|se)\s+(\S+)$/iu.exec(t))) return { side, pay: m[1], receive: m[2], with: true };
    return { side, receive: t };
  }
  if ((m = /^(.+?)\s+(?:को|ko)\s+(\S+)\s+(?:में|मे|mein|me|main|के लिए|के बदले|ke liye|ke badle)$/iu.exec(t))) return { side, pay: m[1], receive: m[2] };
  if ((m = /^(.+?)\s+(?:को|ko)$/iu.exec(t))) return { side, pay: m[1] };
  return { side, pay: t };
}

const JA_BUY = /(?:買って|買う|買いたい|買います|買え|購入して|購入する|購入したい|購入)(?:ください|下さい|くれ|ほしい|欲しい)?$/u;
const JA_SELL = /(?:売って|売る|売りたい|売ります|売れ|売却して|売却する|売却)(?:ください|下さい|くれ|ほしい|欲しい)?$/u;
const JA_SWAP = /(?:交換して|交換する|交換したい|交換|替えて|換えて|両替して|両替|スワップして|スワップ|変換して|変換)(?:ください|下さい|くれ|ほしい|欲しい)?$/u;
/** Japanese: "ETHを100ドル分買って", "USDCでETHを買って", "0.1ETHをUSDCに交換して", "USDCの半分をETHに売って". */
export function japaneseTail(text: string): Tail | undefined {
  let t = text.normalize('NFKC').toLowerCase().replace(/(?:お願いします|おねがいします|お願い|今すぐ|すぐに)/gu, '').replace(/[。!！\s]+$/u, '').trim();
  let side: Side | undefined;
  for (const [re, s] of [[JA_BUY, 'buy'], [JA_SELL, 'sell'], [JA_SWAP, 'swap']] as const) if (re.test(t)) { side = s; t = t.replace(re, ''); break; }
  if (!side) return undefined;
  // particles and words as their own parts
  t = t.replace(/ドル/gu, ' usd ').replace(/半分/gu, ' half ').replace(/(?:全部|すべて|全て)/gu, ' all ').replace(/(?:私の|僕の|俺の|自分の)/gu, ' ')
    .replace(/([をでにの分])/gu, ' $1 ').replace(/\s+/g, ' ').trim();
  // "usdc の half" -> "half usdc"
  t = t.replace(/(\S+) の (half|all)/u, '$2 $1');
  let m: RegExpExecArray | null;
  if (side === 'buy') {
    if ((m = /^(\S+) を (.+?) 分$/u.exec(t))) return { side, pay: m[2], receive: m[1] };
    if ((m = /^(.+?)(?: 分)? の (\S+) を$/u.exec(t))) return { side, pay: m[1], receive: m[2] };
    if ((m = /^(.+?) で (\S+) を$/u.exec(t))) return { side, pay: m[1], receive: m[2], with: true };
    if ((m = /^(.+?) を$/u.exec(t))) return { side, receive: m[1] };
    return undefined;
  }
  if ((m = /^(.+?) を (\S+) に$/u.exec(t))) return { side, pay: m[1], receive: m[2] };
  if ((m = /^(.+?) を$/u.exec(t))) return { side, pay: m[1] };
  return undefined;
}
