// W-trade-chat: the pre-check before an order is read (lib/tradeOrder.ts). Tiny and free of imports, so the app's
// first screen and every send can run it without loading the parser.
/** A cheap test, without loading anything: only text with a trade verb, short and not a question, is read further.
 *  Sending any other message is not delayed. */
export const mayBeOrder = (t: string) => t.length <= 120 && !/\?\s*$/.test(t) && /(?:^|[\s'’])(?:buy|sell|swap|convert|exchange|trade|purchase|get|change|turn|al|sat|[çc]evir|takas|de[ğg]i[şs]tir|d[öo]n[üu][şs]t[üu]r|bozdur)(?=\s|$|[.!])/iu.test(t.trim());
