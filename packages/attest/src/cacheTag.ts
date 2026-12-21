// Item 147: the prompt-cache tag line, shared by the app (per chat) and the command line (per question). See
// app/src/lib/cacheSalt.ts for why.
export const saltLine = (tag: string) => `[chat tag ${tag}: random, not part of the conversation]`;
export const SALT_RE = /^\[chat tag ([0-9a-f]{24}): random, not part of the conversation\](?:\n\n)?/;
