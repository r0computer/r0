// AZZLE-err: two kinds of failure that are not a verdict on the delivery.
/** The check could not be done: the network, an RPC or a download failed. The delivery is neither valid nor not valid. */
export class CouldNotCheck extends Error { readonly couldNotCheck = true; }
/** Base answered, and what it says fails the check (the task does not exist, is not a Bounty task, the id is malformed). */
export class NotOnBase extends Error { readonly notOnBase = true; }
export const isCouldNotCheck = (e: unknown): e is CouldNotCheck => !!(e && typeof e === 'object' && (e as any).couldNotCheck === true);
export const isNotOnBase = (e: unknown): e is NotOnBase => !!(e && typeof e === 'object' && (e as any).notOnBase === true);
