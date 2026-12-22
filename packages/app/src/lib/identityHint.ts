// U-identity-c: tell the model its own name in each request (attest/identityLine.ts). A device setting, on by default,
// not synced. Off: the model answers "which model are you" from its training text, which is often wrong.
const KEY = 'r0-identity-hint'; // '0' off; anything else on

export function identityHintOn(): boolean { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } }
export function setIdentityHintOn(on: boolean): void { try { on ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, '0'); } catch { /* storage blocked */ } }
