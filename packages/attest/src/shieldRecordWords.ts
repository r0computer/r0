// PHALA-shield: the words of a Shielded record, kept apart from the checker so the app's first screen stays light.
/** What a record says and what it does not, next to it everywhere (app, proof page, SDK, CLI). */
export const RECORD_SAYS = 'This text went to the provider and this answer came back, unchanged, at this time.';
/** NIGHT-45d: said instead of RECORD_SAYS when a check failed, so a failed record never reads as a claim. */
export const RECORD_FAILED = 'A record that checks says that the text went to the provider and the answer came back unchanged. This one failed a check, so it says nothing about this answer.';
export const RECORD_LIMITS = 'It does not prove which model wrote the answer, and the provider read the text (with the personal details your device found swapped for placeholders).';
export interface RecordCheck { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string }
