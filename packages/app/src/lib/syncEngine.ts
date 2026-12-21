// Sync engine: pull, merge, push. Pure logic; storage (LocalStore) and transport (call) are passed in, so two
// simulated devices and a server can be tested in Node.
//
// Records are either versioned by time (chats: the newer updatedAt wins, deletions travel as tombstones) or
// merged (lists such as folders and personas: union by id, so nothing is lost when two devices add at once).
import { sealRecord, openRecord, contentHash, type SyncKeys, type SyncPlain, type WireRecord } from '../../../attest/src/sync.ts';

export interface LocalItem { name: string; updatedAt?: string; data: unknown }
export type ApplyResult = 'applied' | 'same' | 'older' | 'rejected';
export interface LocalStore {
  /** What this device publishes now (disappearing chats and credits are never included). */
  snapshot(): Promise<LocalItem[]>;
  /** Applies a record from another device. Versioned records: only if newer. Merged records: union. */
  /** `base`: the version of this record both sides last had in common, as far as this device knows. */
  apply(p: SyncPlain, base?: { u: string }): Promise<ApplyResult>;
}
export interface SyncState { cursor: number; sent: Record<string, { u: string; h: string; d?: 1 }>; /** the mailbox's random id (review 97e) */ epoch?: string; /** last full re-upload after a reset (review 98a) */ fullAt?: string; /** a full re-upload is due (review 105a) */ pendingFull?: boolean }
export type Call = (path: string, body: unknown) => Promise<{ status: number; data: any }>;
export interface SyncResult { pulled: number; applied: number; pushed: number; deleted: number; deletedNames: string[]; tooLarge: string[]; state: SyncState; /** the mailbox was made again: read from the start, push everything */ reset?: boolean; /** records refused as malformed (review 98a) */ rejected?: number; /** U-syncfork: titles of second copies kept, because a chat was continued on two devices */ kept?: string[] }

export const MAX_RECORD = 1_100_000;
const BATCH_BYTES = 1_000_000, BATCH_COUNT = 150;
const hashOf = (data: unknown) => contentHash({ name: '', updatedAt: '', data });

export async function syncOnce(keys: SyncKeys, st: SyncState, local: LocalStore, call: Call, now = () => new Date().toISOString()): Promise<SyncResult> {
  const state: SyncState = { cursor: st.cursor, sent: { ...st.sent }, ...(st.epoch ? { epoch: st.epoch } : {}), ...(st.fullAt ? { fullAt: st.fullAt } : {}), ...(st.pendingFull ? { pendingFull: true } : {}) };
  const res: SyncResult = { pulled: 0, applied: 0, pushed: 0, deleted: 0, deletedNames: [], tooLarge: [], state };
  const auth = { id: keys.id, auth: keys.auth };

  // Review 97b: a tombstone is always newer than the copy it deletes, even when this device's clock is behind.
  const after = (u: string) => { const n = now(), t = Date.parse(u); return Number.isFinite(t) && new Date(t + 1).toISOString() > n ? new Date(t + 1).toISOString() : n; };

  // 1. pull everything newer than the cursor
  // Review 97e: when the mailbox is new (deleted, swept after 90 days, or made again by another device), read it from
  // the start and push everything this device has again, so a device joining later gets this device's chats too.
  // Tombstones stay in `sent`, so an old copy cannot bring back a chat deleted here.
  // Review 98a: (1) a chat deleted here since the last round becomes a tombstone before anything is forgotten, and all
  // tombstones are pushed into the new mailbox, so the reset can bring back nothing this device deleted; (2) a full
  // re-upload happens at most once a day, so a server that keeps claiming resets cannot make a device re-send its whole
  // history every round (it still reads the new mailbox from the start).
  // Review 105a: a full re-upload that is due but was held back by the daily limit is kept as `pendingFull` and runs on
  // the first round after the limit, so a device's chats always reach the new mailbox, only later.
  let reset = false, full = false;
  const runFull = async () => {
    const t = Date.parse(now());
    if (!state.pendingFull || (state.fullAt && t - Date.parse(state.fullAt) < 86400_000)) return;
    full = true; delete state.pendingFull;
    state.fullAt = new Date(t).toISOString();
    const here = new Set((await local.snapshot()).map((i) => i.name));
    for (const [n, s] of Object.entries(state.sent)) {
      if (s.d) continue;
      if (n.startsWith('chat:') && !here.has(n)) state.sent[n] = { u: after(s.u), h: '', d: 1 };
      else delete state.sent[n];
    }
  };
  const restart = async () => {
    reset = res.reset = true; state.cursor = 0; delete state.epoch;
    state.pendingFull = true;
    await runFull();
  };
  for (let page = 0; page < 100; page++) {
    const r = await call('/sync/pull', { ...auth, since: state.cursor });
    if (r.status === 404) { if (state.cursor > 0 || state.epoch || Object.keys(state.sent).length) await restart(); break; } // no mailbox (any more): the first push creates it
    if (r.status !== 200) throw new Error(r.data?.error ?? `sync pull failed (${r.status})`);
    const epoch = typeof r.data.epoch === 'string' ? r.data.epoch : undefined;
    if (!reset && epoch && state.epoch && epoch !== state.epoch) { await restart(); state.epoch = epoch; page--; continue; }
    if (epoch) state.epoch = epoch;
    // Review 97a: a mailbox that was deleted (or swept) and made again starts its versions at 0. A cursor beyond the
    // mailbox's top version would skip everything in it, so start from the beginning once (gateways without epochs).
    const top = Number(r.data.top ?? r.data.seq ?? 0);
    if (!reset && !r.data.records?.length && top < state.cursor) { await restart(); if (epoch) state.epoch = epoch; page--; continue; }
    for (const w of r.data.records as WireRecord[]) {
      let p: SyncPlain;
      try { p = openRecord(keys, w); } catch { continue; } // not ours or changed: ignore
      res.pulled++;
      // Review 97b: skip a copy this device already has a newer word on: one it deleted after that copy was made (a
      // server replaying the old record must not bring it back; the tombstone stays in `sent`), or its own record
      // coming back (applying it would re-add a chat deleted here since the last push).
      const mine = state.sent[p.name];
      if (mine && !p.deleted && p.updatedAt <= mine.u && (mine.d || hashOf(p.data) === mine.h)) continue;
      const a = await local.apply(p, mine && !mine.d ? { u: mine.u } : undefined);
      if (a === 'applied') { res.applied++; if (p.deleted) { res.deleted++; res.deletedNames.push(p.name); } }
      if (a === 'rejected') { res.rejected = (res.rejected ?? 0) + 1; continue; } // not marked as seen: a fixed copy is taken later
      if (a !== 'older') state.sent[p.name] = { u: p.updatedAt, h: hashOf(p.data), ...(p.deleted ? { d: 1 as const } : {}) };
    }
    // Review 97a: advance to the last version received when more pages follow (older gateways sent the top version
    // there, which skipped every page after the first).
    const last = (r.data.records as WireRecord[]).reduce((m, w: any) => Math.max(m, Number(w.ver) || 0), 0);
    state.cursor = Math.max(state.cursor, r.data.more ? last : (r.data.seq ?? 0));
    if (!r.data.more) break;
  }

  if (!full) await runFull(); // a re-upload held back earlier
  // 2. push what changed here (and tombstones for what was deleted here)
  const items = await local.snapshot();
  const names = new Set(items.map((i) => i.name));
  const out: SyncPlain[] = [];
  for (const it of items) {
    const s = state.sent[it.name], h = hashOf(it.data);
    const changed = !s || (it.updatedAt ? it.updatedAt > s.u || (it.updatedAt === s.u && !!s.d) : h !== s.h);
    if (changed) out.push({ name: it.name, updatedAt: it.updatedAt ?? now(), data: it.data });
  }
  for (const [name, s] of Object.entries(state.sent)) if (!s.d && !names.has(name) && name.startsWith('chat:')) out.push({ name, updatedAt: after(s.u), deleted: true });
  // Review 106: tombstones go into a new mailbox on every reset (they are small); only re-sending chats waits a day.
  if (reset || full) for (const [name, s] of Object.entries(state.sent)) if (s.d && name.startsWith('chat:')) out.push({ name, updatedAt: s.u, deleted: true });

  let batch: WireRecord[] = [], plains: SyncPlain[] = [], bytes = 0;
  const flush = async () => {
    if (!batch.length) return;
    const r = await call('/sync/push', { ...auth, records: batch });
    if (r.status !== 200) throw new Error(r.data?.error ?? `sync push failed (${r.status})`);
    if (typeof r.data?.epoch === 'string' && !state.epoch) state.epoch = r.data.epoch;
    for (const p of plains) state.sent[p.name] = { u: p.updatedAt, h: hashOf(p.data), ...(p.deleted ? { d: 1 as const } : {}) };
    res.pushed += batch.length;
    batch = []; plains = []; bytes = 0;
  };
  for (const p of out) {
    const w = sealRecord(keys, p);
    if (w.v.length > MAX_RECORD) { res.tooLarge.push(p.name); continue; }
    if (bytes + w.v.length > BATCH_BYTES || batch.length >= BATCH_COUNT) await flush();
    batch.push(w); plains.push(p); bytes += w.v.length;
  }
  await flush();
  return res;
}
