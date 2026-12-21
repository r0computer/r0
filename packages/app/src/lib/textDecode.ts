// U-textenc: text files in the encoding they were written in. Windows Notepad ("Unicode") writes UTF-16, Excel writes CSV
// in the Windows code page of the user's language; read as UTF-8 both reach the model as garbage. Decided on this device
// from the bytes and the browser's language; the result says which encoding was assumed when it was not UTF-8.

/** Windows code page used for a language when a file is neither UTF-8 nor UTF-16. */
const BY_LANGUAGE: [RegExp, string, string][] = [
  [/^(tr|az)\b/i, 'windows-1254', 'Windows-1254 (Turkish)'],
  [/^(ru|uk|bg|be|mk|sr)\b/i, 'windows-1251', 'Windows-1251 (Cyrillic)'],
  [/^(pl|cs|sk|hu|hr|sl|ro|bs|sq)\b/i, 'windows-1250', 'Windows-1250 (Central European)'],
  [/^el\b/i, 'windows-1253', 'Windows-1253 (Greek)'], [/^he\b/i, 'windows-1255', 'Windows-1255 (Hebrew)'],
  [/^(ar|fa|ur)\b/i, 'windows-1256', 'Windows-1256 (Arabic)'], [/^(lt|lv|et)\b/i, 'windows-1257', 'Windows-1257 (Baltic)'],
  [/^vi\b/i, 'windows-1258', 'Windows-1258 (Vietnamese)'], [/^th\b/i, 'windows-874', 'Windows-874 (Thai)'],
  [/^ja\b/i, 'shift_jis', 'Shift JIS (Japanese)'], [/^ko\b/i, 'euc-kr', 'EUC-KR (Korean)'],
  [/^zh-(tw|hk|mo|hant)\b/i, 'big5', 'Big5 (Traditional Chinese)'], [/^zh\b/i, 'gb18030', 'GB18030 (Simplified Chinese)'],
];

/** UTF-16 without a byte order mark: in text, one of every two bytes is mostly zero. */
function bareUtf16(b: Uint8Array): 'utf-16le' | 'utf-16be' | undefined {
  const n = Math.min(b.length & ~1, 4096);
  if (n < 8) return undefined;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (!b[i]) even++; if (!b[i + 1]) odd++; }
  const half = n / 2;
  return odd > half * 0.6 && even < half * 0.1 ? 'utf-16le' : even > half * 0.6 && odd < half * 0.1 ? 'utf-16be' : undefined;
}

/** Text of a file, with the name of the encoding when it was not UTF-8. */
export function decodeText(b: Uint8Array, language = (globalThis as any).navigator?.language ?? 'en'): { text: string; encoding?: string } {
  const as = (enc: string) => new TextDecoder(enc).decode(b); // drops a byte order mark
  if (b[0] === 0xff && b[1] === 0xfe) return { text: as('utf-16le'), encoding: 'UTF-16' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: as('utf-16be'), encoding: 'UTF-16' };
  const bare = bareUtf16(b);
  if (bare) return { text: as(bare), encoding: 'UTF-16' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(b) }; } catch { /* not clean UTF-8 */ }
  // A mostly correct UTF-8 file with a few damaged bytes (a log cut in the middle of a letter) stays UTF-8.
  const loose = as('utf-8');
  let bad = 0, good = 0;
  for (const ch of loose) { if (ch === '\uFFFD') bad++; else if (ch > '\u007f') good++; }
  if ((b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) || good > bad * 4) return { text: loose };
  const [, enc, label] = BY_LANGUAGE.find(([re]) => re.test(language)) ?? [/./, 'windows-1252', 'Windows-1252 (Western European)'];
  return { text: as(enc), encoding: label };
}
