// U1: how fast each model answers, as measured on this device: time from sending (after the enclave check) to the
// first words of the answer, and words per second while it streams. Kept only in the encrypted vault (record "speed",
// last 20 answers per model), never sent, never for incognito chats, not in backups or sync. With the answer pace on,
// this is the paced speed: what you actually see.
import * as vault from './vault.ts';

export interface SpeedSample { at: string; firstMs: number; wps?: number }
export type SpeedLog = Record<string, SpeedSample[]>;
export interface SpeedSummary { firstS: number; wps?: number; n: number }

export const SPEED_KEY = 'speed';
export const SAMPLES_PER_MODEL = 20;
const MIN_WORDS = 20, MIN_STREAM_MS = 500;

/** One answer's sample, or undefined when it says nothing about speed (no text, or stopped/failed). */
export function sampleOf(startMs: number, firstMs: number | undefined, endMs: number, text: string, at = new Date().toISOString()): SpeedSample | undefined {
  if (firstMs === undefined || firstMs < startMs || endMs < firstMs) return undefined;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const stream = endMs - firstMs;
  return { at, firstMs: Math.round(firstMs - startMs), ...(words >= MIN_WORDS && stream >= MIN_STREAM_MS ? { wps: Math.round((words / (stream / 1000)) * 10) / 10 } : {}) };
}

/** Adds a sample, keeping the newest SAMPLES_PER_MODEL per model. Pure. */
export function addSample(log: SpeedLog, model: string, s: SpeedSample): SpeedLog {
  const list = [...(log[model] ?? []), s];
  return { ...log, [model]: list.slice(-SAMPLES_PER_MODEL) };
}

const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/** Median time to first words (seconds, one decimal) and median words per second over the kept samples. */
export function summary(list: SpeedSample[] | undefined): SpeedSummary | undefined {
  const ok = (list ?? []).filter((s) => Number.isFinite(s.firstMs) && s.firstMs >= 0);
  if (!ok.length) return undefined;
  const w = ok.map((s) => s.wps).filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0);
  return { firstS: Math.round(median(ok.map((s) => s.firstMs)) / 100) / 10, ...(w.length ? { wps: Math.round(median(w)) } : {}), n: ok.length };
}

export function speedLabel(s: SpeedSummary): string {
  return `First words in ${s.firstS < 10 ? s.firstS.toFixed(1) : Math.round(s.firstS)} s${s.wps ? ` · ${s.wps} words a second` : ''}`;
}

export async function loadSpeeds(): Promise<SpeedLog> {
  try { const x = await vault.get<SpeedLog>(SPEED_KEY); return x && typeof x === 'object' && !Array.isArray(x) ? x : {}; } catch { return {}; }
}
export async function recordSpeed(model: string, s: SpeedSample): Promise<void> {
  await vault.update<SpeedLog>(SPEED_KEY, (old) => addSample(old && typeof old === 'object' ? old : {}, model, s));
}
