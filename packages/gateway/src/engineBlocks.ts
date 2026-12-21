// r0's emergency list of blocked inference-engine builds (see packages/attest/src/enginePolicy.ts).
// Edited by hand in DATA/engine-blocks.json when an advisory names a build; re-read on change, no restart.
// Served to browsers and the CLI at GET /policy/blocks. It can only add blocks: clients ignore anything else.
// Every block is also logged in the public key log (engine-block). Removing one takes an explicit entry in the file's
// "unblocked" list, which is logged too (engine-unblock); a block simply deleted from the file stays in force in clients.
import fs from 'node:fs';
import { parseBlocks, blockValue, loggedBlocks, type EngineBlock } from '../../attest/src/enginePolicy.ts';
import { json, type Handler } from './types.ts';

export class EngineBlocks {
  private cache: { mtime: number; blocks: EngineBlock[] } = { mtime: -1, blocks: [] };
  constructor(private file: string) {}
  get(): EngineBlock[] {
    try {
      const m = fs.statSync(this.file).mtimeMs;
      if (m !== this.cache.mtime) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        const unblocked = new Set(parseBlocks(raw?.unblocked ?? []).map(blockValue));
        this.cache = { mtime: m, blocks: parseBlocks(raw).filter((b) => !unblocked.has(blockValue(b))) };
      }
    } catch { this.cache = { mtime: -1, blocks: [] }; }
    return this.cache.blocks;
  }
  /** Logs new blocks and explicit unblocks. Only when the file parses: a broken or missing file never unblocks. */
  logTo(log: { add: (kind: 'engine-block' | 'engine-unblock', value: string, note?: string) => boolean; list: () => { kind: string; value: string }[] }): void {
    let raw: any;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return; }
    // A block listed under "unblocked" is removed even if it is still listed under blocks; to block it again, take it
    // out of "unblocked" (the log then records it as blocked again).
    const unblocked = new Set(parseBlocks(raw?.unblocked ?? []).map(blockValue));
    for (const b of parseBlocks(raw)) { const v = blockValue(b); if (!unblocked.has(v)) log.add('engine-block', v, 'blocked inference build'); }
    const active = new Set(loggedBlocks(log.list()).map(blockValue));
    for (const v of unblocked) if (active.has(v)) log.add('engine-unblock', v, 'block removed');
  }
  routes(): Record<string, Handler> {
    return { 'GET /policy/blocks': async () => json(200, { v: 1, blocks: this.get() }, { 'cache-control': 'max-age=300' }) };
  }
}
