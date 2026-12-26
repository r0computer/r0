// verifyMessage as a named import, loaded with import() by sdk.ts: import('viem') would bring all of viem into the
// browser file (see payDeps.ts).
export { verifyMessage } from 'viem';
