// APP-look: one line says who can read this chat. Large on an empty chat, with the robot standing on it; after the
// first message a small one (62x20) left of the model name in the top bar. Both take their state from the same check
// the badge used (stateLabel), so the words and the spoken label stay those of today.
import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Verified } from '../lib/verify.ts';
import { stateLabel } from './Badge.tsx';
import { plainSummary } from '../lib/plainChecks.ts';

export type LineKind = 'ok' | 'check' | 'warn' | 'shield' | 'bad' | 'unreached' | 'demo';

/** Which of the README's states the chat is in. `busy`: the device is checking now. */
export function lineKind(v: Verified | undefined, busy: boolean, shielded: boolean, demo: boolean): LineKind {
  if (shielded) return 'shield';
  if (demo || v?.state === 'demo') return 'demo';
  if (busy && !v) return 'check';
  if (!v) return busy ? 'check' : 'unreached';
  const s = stateLabel(v);
  if (v.unreached) return 'unreached';
  if (s.cls === 'ok') return 'ok';
  if (s.cls === 'warn') return 'warn';
  return 'bad';
}

/** "just now", "2 minutes ago", "3 hours ago", from the time of the check; ticks while shown. */
export function useAgo(iso?: string): string {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  if (!iso) return 'just now';
  const min = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min) || min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return `${d} days ago`;
}

const PICTURE: Partial<Record<LineKind, [string, string]>> = {
  ok: ['covered', 'The r0 robot with both hands over its eyes'],
  check: ['covered', 'The r0 robot with both hands over its eyes'],
  warn: ['covered', 'The r0 robot with both hands over its eyes'],
  shield: ['open', 'The r0 robot with its eyes open'],
  bad: ['stop', 'The r0 robot holding up a hand'],
};

/** The big line on an empty chat: robot, line, the three columns, headline and the sentence below. */
export function BigLine({ kind, model, reader, below, children, onLine, lineLabel }: {
  kind: LineKind; model: string; /** who reads it in Shielded (the provider's name) */ reader?: string;
  /** a tap on the line opens the check sheet, as the badge did; absent in Shielded (nothing to check) */ onLine?: () => void; lineLabel: string;
  /** the sentence under the headline, with its links */ below: ComponentChildren; children?: ComponentChildren;
}) {
  const pic = PICTURE[kind];
  const right = kind === 'bad' ? 'doesn’t get it' : kind === 'check' ? 'being checked' : kind === 'unreached' ? 'not checked' : 'reads it';
  const head: [string, string] = kind === 'bad' ? ['Stopped.', 'Nothing left your device.']
    : kind === 'unreached' ? ['Not checked yet.', 'Nothing is sent.']
    : kind === 'shield' ? ['Ask anything.', `${reader || model} can read it.`]
    : kind === 'demo' ? ['Ask anything.', '']
    : ['Ask anything.', 'r0 can’t read it.'];
  const line = <>
    <span class="line-track" aria-hidden="true"><span class="rail" /><span class="dot you" /><span class="dot them" /></span>
    <span class="line-cols" aria-hidden="true">
      <span><strong>you</strong><span>read it</span></span>
      <span><strong>r0</strong><span>{kind === 'shield' ? 'passes it on' : 'can’t'}</span></span>
      <span><strong>{model}</strong><span>{right}</span></span>
    </span>
  </>;
  return (
    <div class={`bigline k-${kind}`}>
      {pic && <img class="robot" src={`${import.meta.env.BASE_URL}robot/${pic[0]}.webp`} alt={pic[1]} width={250} height={206} decoding="async" />}
      {kind !== 'demo' && (onLine
        ? <button class="line-btn" onClick={onLine} aria-label={lineLabel}>{line}</button>
        : <div class="line-btn" role="img" aria-label={lineLabel}>{line}</div>)}
      <h2 class={`headline ${head[1].length > 20 ? 'long' : ''}`}>{head[0]}{head[1] && <><br />{head[1]}</>}</h2>
      <p class="below">{below}</p>
      {children}
    </div>
  );
}

/** The small line in the top bar. A button that opens the check sheet; its label is the full state. */
export function MiniLine({ kind, label, onClick, arrive }: { kind: LineKind; label: string; /** absent: not a button (Shielded) */ onClick?: () => void; arrive?: boolean }) {
  const end = kind === 'ok' ? 'var(--ok)' : kind === 'warn' ? 'var(--warn)' : kind === 'shield' ? 'var(--shield)' : undefined;
  const cls = `miniline k-${kind} ${arrive ? 'arrive' : ''}`;
  const svg = (
      <svg width="62" height="20" viewBox="0 0 62 20" fill="none" aria-hidden="true" focusable="false">
        <path d={kind === 'bad' ? 'M7 14H44' : 'M7 14H55'} stroke="var(--dot-off)" stroke-width="1.5" />
        <circle cx="4" cy="14" r="4" fill="var(--fg-strong)" />
        {kind === 'bad' ? <circle cx="57" cy="14" r="3.25" stroke="var(--bad)" stroke-width="1.5" fill="none" />
          : end ? <circle cx="58" cy="14" r="4" fill={end} />
          : <circle cx="58" cy="14" r="3.25" stroke="var(--dot-off)" stroke-width="1.5" fill="none" />}
        {kind === 'shield'
          ? <path d="M24.5 6q6.5-6.2 13 0q-6.5 6.2-13 0zM31 4.6a1.4 1.4 0 100 2.8 1.4 1.4 0 000-2.8z" stroke="var(--rule)" stroke-width="1.5" stroke-linejoin="round" />
          : <path d="M24.5 4q6.5 6.2 13 0M26.9 7.4l-1.2 2M31 8.6v2.3M35.1 7.4l1.2 2" stroke="var(--rule)" stroke-width="1.5" stroke-linecap="round" />}
      </svg>
  );
  return onClick ? <button class={cls} onClick={onClick} aria-label={label} title={label}>{svg}</button>
    : <span class={cls} role="img" aria-label={label} title={label}>{svg}</span>;
}

/** Today's words for the states that have no fixed sentence (partly, blocked, unreached). */
export function stateWords(v?: Verified): string {
  if (!v) return stateLabel(v).text + '.';
  if (v.unreached) return stateLabel(v).text + '.';
  if (v.state === 'failed') return plainSummary(v);
  return stateLabel(v).text + '.';
}

/** True while the media query matches (follows rotation and resizing). */
export function useMedia(q: string): boolean {
  const m = typeof matchMedia === 'function' ? matchMedia(q) : undefined;
  const [on, setOn] = useState(!!m?.matches);
  useEffect(() => { if (!m) return; const f = () => setOn(m.matches); m.addEventListener?.('change', f); f(); return () => m.removeEventListener?.('change', f); }, [q]);
  return on;
}
