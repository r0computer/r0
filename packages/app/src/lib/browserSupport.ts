// NIGHT-1ak: the app's own code uses regular expressions with lookbehind (the prompt guard, the token and stock
// questions, the app itself), which Safari reads only from 16.4. On an older iPhone (6s, 7 and the first SE stop at
// iOS 15) the app's code failed to load, and the user went through the intro to a screen that blamed the connection
// or a changed file, with a Try again button that could never help. This small check runs before the intro.
// Lookbehind: Safari 16.4, Chrome 62, Firefox 78. structuredClone: Safari 15.4, Chrome 98, Firefox 94. Together they
// also cover the rest of the language r0 is built for (es2022, class static blocks: Safari 16.4, Chrome 94, Firefox 93).

export const TOO_OLD_TITLE = 'This browser is too old for r0.';
export const TOO_OLD_TEXT = 'r0 checks the AI\u2019s hardware on this device, and that needs a newer browser: Safari 16.4 or newer (on iPhone and iPad, iOS 16.4), or a current Chrome, Edge, Firefox or Samsung Internet. Nothing was set up or sent.';
export const TOO_OLD_NEXT = 'On an iPhone or iPad: Settings, General, Software Update. If this device cannot update, open app.r0.computer on another one.';

/** What this browser lacks, in a few words for tests and logs, or '' when r0 can run here. */
export function missingFeatures(g: { RegExp: RegExpConstructor; structuredClone?: unknown } = globalThis as never): string {
  const miss: string[] = [];
  try { new g.RegExp('(?<=a)b'); } catch { miss.push('regular expression lookbehind'); }
  if (typeof g.structuredClone !== 'function') miss.push('structuredClone');
  return miss.join(', ');
}
