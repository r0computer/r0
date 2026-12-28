// PHALA-shield: the words of a Shielded record, kept apart from the checker so the app's first screen stays light.
/** What a record says and what it does not, next to it everywhere (app, proof page, SDK, CLI). */
export const RECORD_SAYS = 'This text went to the provider and this answer came back, unchanged, at this time.';
export const RECORD_LIMITS = 'It does not prove which model wrote the answer, and the provider read the text (with the personal details your device found swapped for placeholders).';
export interface RecordCheck { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string }
