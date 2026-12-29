/** NIGHT-50b: phone keyboards set to Arabic, Persian, Hindi or Bengali type their own digits (٠١٢, ۰۱۲, ०१२, ০১২), and
 *  Japanese/Chinese input methods type full-width ones (１２．５). Every amount field and typed order reads them as the
 *  same number in ASCII digits, so the review card always shows the amount back in plain 0-9 with a dot. Marks: the
 *  Arabic decimal separator (٫) and full-width full stop are a dot; the Arabic comma (،), Arabic thousands separator
 *  (٬) and full-width comma are a comma, so "1٬000" still gets the question "a thousand or one?". Text without such
 *  characters comes back unchanged. */
const ZERO = [0x0660, 0x06f0, 0x0966, 0x09e6, 0xff10];
const MARK: Record<string, string> = { '\u066b': '.', '\uff0e': '.', '\u066c': ',', '\u060c': ',', '\uff0c': ',', '\uff05': '%', '\u066a': '%' };
export function latinDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef\uff10-\uff19\u066a-\u066c\u060c\uff0c\uff0e\uff05]/g, (c) => {
    if (MARK[c]) return MARK[c];
    const code = c.charCodeAt(0), z = ZERO.find((z) => code >= z && code <= z + 9)!;
    return String(code - z);
  });
}
