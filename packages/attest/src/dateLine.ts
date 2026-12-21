// U-date: open models do not know what day it is and answer from their training data. The app tells them, inside the
// encrypted request: the calendar day on this device, no time and no time zone. The receipt covers the line like the rest.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const dateLine = (d: Date): string => `Today is ${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}.`;
export const DATE_RE = /^Today is [A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+ \d{4}\.(?:\n\n)?/;
