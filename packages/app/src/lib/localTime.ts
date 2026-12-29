// NIGHT-50a: dates and times in the user's own format, safe inside English sentences.
// The app's text is English, but a time is shown the way the phone is set (29.12.2026 in Germany, 2026/12/29 in Japan).
// In an Arabic or Hebrew setting that format carries right-to-left marks and Arabic-Indic digits; put straight into a
// left-to-right sentence, the bidi algorithm moved the comma before the year and "PM" before the time. Each formatted
// time is wrapped in Unicode isolates (FSI ... PDI), so it is laid out on its own and the sentence around it is not.
// Numbers stay in English format (toLocaleString('en-US')) on purpose: "1.000 credits" in an English sentence reads as one.
const FSI = '\u2068', PDI = '\u2069';
const iso = (s: string) => FSI + s + PDI;
type T = number | string | Date;

/** Date and time, as the device is set (toLocaleString()). */
export const localDateTime = (t: T, opts?: Intl.DateTimeFormatOptions, locale?: string) => iso(new Date(t).toLocaleString(locale, opts));
/** Time only, as the device is set. */
export const localTime = (t: T, opts?: Intl.DateTimeFormatOptions) => iso(new Date(t).toLocaleTimeString(undefined, opts));
/** Date only, as the device is set. */
export const localDate = (t: T, opts?: Intl.DateTimeFormatOptions) => iso(new Date(t).toLocaleDateString(undefined, opts));
