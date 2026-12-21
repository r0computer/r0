// Item 99: the files people download to check r0 (the command line, the relay, the clients, npm's Node file included) are entries in r0's public key
// log, by SHA-256. The gateway logs the files next to its own bundle when it starts; the deploy script restarts the
// gateway before it copies them to the download folder, so each file is in the log before it is served. Someone given
// a changed file can find out: its hash is not in the log everyone sees (`r0 verify-download`).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const DOWNLOADS = [
  { file: 'cli/r0.mjs', name: 'r0.mjs', what: 'command line' },
  { file: 'cli/r0-browser.mjs', name: 'r0-browser.mjs', what: 'client for web pages' },
  { file: 'sdk/node.mjs', name: 'node.mjs', what: 'npm package @r0computer/sdk, client for Node.js' },
  { file: 'relay/r0-relay.mjs', name: 'r0-relay.mjs', what: 'relay' },
] as const;

/** SHA-256 of every download found under `distDir` (the folder holding gateway/, cli/ and relay/). */
export function downloadHashes(distDir: string): { name: string; what: string; sha256: string }[] {
  const out: { name: string; what: string; sha256: string }[] = [];
  for (const d of DOWNLOADS) {
    try { out.push({ name: d.name, what: d.what, sha256: createHash('sha256').update(fs.readFileSync(path.join(distDir, d.file))).digest('hex') }); } catch { /* not built here */ }
  }
  return out;
}

/** Review 105a: the note names the source commit, so each entry can be matched to one build (and rebuilt from it). */
/** A build from a tree with uncommitted changes says so: that commit alone does not rebuild the file. */
export function logDownloads(distDir: string, add: (kind: 'download', value: string, note?: string) => boolean, commit?: string, dirty = false): number {
  let n = 0;
  const c = commit && /^[0-9a-f]{7,40}$/.test(commit) ? `, commit ${commit.slice(0, 12)}${dirty ? ' with uncommitted changes' : ''}` : '';
  for (const h of downloadHashes(distDir)) if (add('download', h.sha256, `${h.name} (${h.what}${c})`)) n++;
  return n;
}
