// REVIEW-A: what a receipt shows, in one place for the app's receipt sheet, the proof site and the drift test. An
// outside reviewer found "This receipt proves which model and which attested enclave produced this answer", while
// docs/security.md (T14) says a bare receipt rests on r0's word for the link between the enclave key and a checked machine.

export const RECEIPT_WORDS = "r0 and the enclave's key signed this: which model answered, when, and a fingerprint of the conversation, not the text. On its own it relies on r0 for the link between that key and a checked machine. The full proof also carries the hardware evidence, so anyone can check that part.";

export const FULL_PROOF_WORDS = 'One file with this receipt and the hardware evidence your device checked before sending. Anyone can check all of it later, offline: the evidence, the key it names and that the two belong together, without relying on r0 for that link.';

export const EVIDENCE_GONE = 'The hardware evidence for this answer is no longer kept on this device (it keeps the evidence of the newest 20 checks), so only the receipt can be downloaded. On its own it relies on r0 for the link to a checked machine.';

/** Claims a receipt cannot make on its own; tests/receiptWords.test.ts fails when one comes back in app strings or docs. */
export const OVERCLAIMS: RegExp[] = [
  /receipt proves which model/i,
  /receipt proves which model and which (attested )?enclave/i,
  /a receipt proves which model in which checked enclave/i,
];
