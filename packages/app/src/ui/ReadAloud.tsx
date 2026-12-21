// P6h: "Read aloud" on an answer. Shows the cost first (in the button), then reads part by part; Stop ends it.
// Only one answer is read at a time.
import { useEffect, useState } from 'preact/hooks';
import { nCredits, type Config } from '../lib/api.ts';
import { speakModel, speechPlan, SpeechPlayer } from '../lib/speak.ts';
import { Icon } from './icons.tsx';

let current: { stop: () => void } | undefined;

export function ReadAloud({ cfg, text, incognito, onSpent, onNote }: { cfg: Config; text: string; incognito: boolean; onSpent: () => void; onNote: (s: string) => void }) {
  const m = speakModel(cfg);
  const [st, setSt] = useState<{ part: number; of: number; phase: string }>();
  const [player, setPlayer] = useState<SpeechPlayer>();
  useEffect(() => () => player?.stop(), [player]);
  if (!m) return null;
  const plan = speechPlan(text, m);
  if (!plan.parts.length) return null;
  const demo = m.provider.startsWith('r0-demo');
  const busy = !!player && st?.phase !== 'done' && st?.phase !== 'error';
  function start() {
    current?.stop();
    const p = new SpeechPlayer(cfg, m!, plan.parts, { incognito, onState: (s) => {
      setSt(s);
      if (s.phase === 'done' || s.phase === 'error') { setPlayer(undefined); onSpent(); if (current === p) current = undefined; }
      if (s.phase === 'error') onNote(s.error ?? 'Reading aloud failed.');
    } });
    p.unlock(); // during the tap (iPhone)
    current = p; setPlayer(p);
    if (plan.cut) onNote('This answer is long: only its first part is read aloud.');
    void p.run();
  }
  function stop() { player?.stop(); setPlayer(undefined); setSt(undefined); onSpent(); if (current === player) current = undefined; }
  const label = busy ? (st?.phase === 'fetching' ? 'Preparing…' : `Reading${st && st.of > 1 ? ` ${st.part}/${st.of}` : ''}`) : 'Read aloud';
  return busy
    ? <button class="act read-aloud on" onClick={stop} aria-label="Stop reading aloud" aria-live="polite"><Icon name="stop" size={13} />{label} · Stop</button>
    : <button class="act read-aloud" onClick={start} aria-label={`Read this answer aloud (${nCredits(plan.credits)})`} title={demo ? `Demo mode: a simulator on r0's server plays a tone for each part (${m.credits} credit${m.credits === 1 ? '' : 's'} each) and could read the text.` : `${m.name} at Tinfoil reads it, ${m.credits} credit${m.credits === 1 ? '' : 's'} per part of up to ${m.maxChars ?? 600} characters. The text is encrypted on this device to the checked enclave; r0 cannot read or hear it.`}><Icon name="speaker" size={13} />Read aloud · {plan.credits} cr</button>;
}
