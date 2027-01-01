// W-trade-chat: the pre-check before an order is read (lib/tradeOrder.ts). Tiny and free of imports, so the app's
// first screen and every send can run it without loading the parser.
/** A cheap test, without loading anything: only text with a trade verb, short and not a question, is read further.
 *  Sending any other message is not delayed. */
export const mayBeOrder = (t: string) => t.length <= 120 && !/[?\uff1f]\s*$/.test(t) && (/(?:^|[\s'’])(?:buy|sell|swap|convert|exchange|trade|purchase|get|change|turn|al|sat|[çc]evir|takas|de[ğg]i[şs]tir|d[öo]n[üu][şs]t[üu]r|bozdur)(?=\s|$|[.!])/iu.test(t.trim())
  // LANG-10: the first letters of the order verbs in Spanish, Portuguese, French, German, Italian, Indonesian,
  // Vietnamese, Russian and Hindi (the parser decides), and the Japanese verbs anywhere (no spaces there)
  || /(?:^|[\s'’])(?:compr|achet|achèt|kauf|beli|membeli|mua|куп|vend|verkauf|jual|menjual|bán|прода|cambi|intercambi|convi|convert|troc|troqu|échang|echang|tausch|wechs|umtausch|konvert|scambi|tukar|menukar|konversi|ubah|đổi|chuyển|обмен|помен|खरीद|बेच|बदल|kharid|bech|badl|badal|swap|exchange)[\p{L}\p{M}]*(?=\s|$|[.!])/iu.test(t.trim())
  || /(?:買|売|購入|交換|両替|替え|換え|スワップ|変換)/u.test(t));
