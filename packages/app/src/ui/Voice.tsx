// Voice input: record, transcribe on this device, put the text in the message box (never sent automatically).
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { startRecording, MAX_SECONDS, type Recording } from '../lib/voice/record.ts';

type Phase = 'idle' | 'consent' | 'downloading' | 'starting' | 'recording' | 'transcribing';
// The model code is loaded only when voice is used, so the app stays small for everyone else.
const whisper = () => import('../lib/voice/whisper.ts');
const MB = 56; // sum of the pinned file sizes in whisper.ts (DOWNLOAD_MB); a unit test keeps them in step

export interface VoiceState {
  phase: Phase; progress: number; secs: number; error: string;
  click(): void; consent(): void; cancel(): void; stop(): void;
}

export function useVoice(onText: (t: string) => void, onNote: (s: string) => void): VoiceState {
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [secs, setSecs] = useState(0);
  const [error, setError] = useState('');
  const rec = useRef<Recording | undefined>(undefined);
  // U-micrace: a tap while the browser asks for the microphone used to open a second stream that nothing closed.
  // busy blocks a second start synchronously; gen changes on Cancel and unmount, so a stream granted after the
  // user gave up is closed at once.
  const busy = useRef(false);
  const gen = useRef(0);
  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => setSecs(Math.floor((Date.now() - (rec.current?.startedAt ?? Date.now())) / 1000)), 250);
    return () => clearInterval(t);
  }, [phase]);
  useEffect(() => () => { gen.current++; rec.current?.cancel(); rec.current = undefined; }, []);

  async function record() {
    setError(''); setSecs(0);
    const my = ++gen.current;
    setPhase('starting');
    try {
      const r = await startRecording(() => finish());
      if (my !== gen.current) { r.cancel(); return; } // cancelled (or gone) while access was being asked for
      rec.current?.cancel();
      rec.current = r;
      setPhase('recording');
      (await whisper()).load().catch(() => {}); // warm up while the user speaks
    } catch (e: any) { if (my === gen.current) { setError(e.message); setPhase('idle'); } }
  }
  async function finish() {
    const r = rec.current; rec.current = undefined;
    if (!r) return;
    setPhase('transcribing');
    try {
      const audio = await r.stop();
      if (audio.length < 1600) { onNote('Nothing was recorded.'); setPhase('idle'); return; }
      const text = await (await whisper()).transcribe(audio);
      if (text) onText(text); else onNote('No speech was recognised.');
      setPhase('idle');
    } catch (e: any) { setError(e.message || 'Transcription failed.'); setPhase('idle'); }
  }
  async function download() {
    if (busy.current) return;
    busy.current = true;
    const my = gen.current;
    setPhase('downloading'); setProgress(0); setError('');
    try { await (await whisper()).load((p) => setProgress(p)); if (my === gen.current) await record(); }
    catch (e: any) { if (my === gen.current) { setError(e.message || 'Could not load the voice model.'); setPhase('idle'); } }
    finally { busy.current = false; }
  }
  return {
    phase, progress, secs, error,
    async click() {
      if (phase === 'recording') return finish();
      if (phase !== 'idle' || busy.current) return;
      busy.current = true;
      setError('');
      try { if (await (await whisper()).isDownloaded()) await record(); else setPhase('consent'); }
      finally { busy.current = false; }
    },
    consent() { download(); },
    cancel() { gen.current++; rec.current?.cancel(); rec.current = undefined; setPhase('idle'); setError(''); },
    stop() { finish(); },
  };
}

export function VoiceButton({ v, disabled }: { v: VoiceState; disabled?: boolean }) {
  const rec = v.phase === 'recording';
  return (
    <button class={`icon voice-btn ${rec ? 'rec' : ''}`} onClick={v.click} disabled={disabled || v.phase === 'downloading' || v.phase === 'starting' || v.phase === 'transcribing'}
      aria-label={rec ? 'Stop recording and transcribe' : 'Voice input'} aria-pressed={rec} title="Voice input, transcribed on this device">
      <Icon name={rec ? 'stop' : 'mic'} size={18} />
    </button>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export const VOICE_MB = MB;

export function VoicePanel({ v }: { v: VoiceState }) {
  if (v.phase === 'consent') return (
    <div class="voice-panel" role="region" aria-label="Voice input" aria-describedby="voice-desc">
      <p class="guard-h"><Icon name="mic" size={14} />Voice input on this device</p>
      <p id="voice-desc">A small speech model runs in your browser and turns your voice into text in the message box. Your audio never leaves this device.</p>
      <p class="small muted">First use downloads the model once from r0 (about {MB} MB). Each file is checked against a fixed fingerprint and kept on this device. English only, up to {MAX_SECONDS} seconds per recording. You can remove it in Settings.</p>
      <div class="guard-actions">
        <button class="btn" onClick={v.consent}>Download and start</button>
        <button class="btn ghost" onClick={v.cancel}>Not now</button>
      </div>
    </div>
  );
  if (v.phase === 'downloading') return (
    <div class="voice-panel" role="status">
      <p>Downloading the voice model… {Math.round(v.progress * 100)}%</p>
      <div class="bar" role="progressbar" aria-label="Voice model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v.progress * 100)}><span style={{ width: `${v.progress * 100}%` }} /></div>
    </div>
  );
  if (v.phase === 'recording') return (
    <div class="chip voice-chip" role="status">
      <span><span class="rec-dot" aria-hidden="true" />Listening {mmss(v.secs)} / {mmss(MAX_SECONDS)}. Audio stays on this device.</span>
      <span class="voice-acts"><button class="link" onClick={v.stop}>Done</button><button class="link" onClick={v.cancel}>Cancel</button></span>
    </div>
  );
  if (v.phase === 'starting') return (
    <div class="chip voice-chip" role="status">
      <span>Asking for the microphone…</span>
      <span class="voice-acts"><button class="link" onClick={v.cancel}>Cancel</button></span>
    </div>
  );
  if (v.phase === 'transcribing') return <div class="chip voice-chip" role="status"><span>Transcribing on this device…</span></div>;
  if (v.error) return <div class="chip notice" role="alert"><span>{v.error}</span><button class="x" onClick={v.cancel} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>;
  return null;
}

export function VoiceSettings() {
  const [state, setState] = useState<'checking' | 'yes' | 'no'>('checking');
  useEffect(() => { whisper().then((w) => w.isDownloaded()).then((d) => setState(d ? 'yes' : 'no')); }, []);
  return (
    <div>
      <p class="small muted">Speech is turned into text in your browser. Audio never leaves this device.
        {state === 'yes' ? ' The voice model is stored on this device.' : state === 'no' ? ' The voice model is not downloaded; it is fetched the first time you use the microphone button.' : ''}</p>
      {state === 'yes' && <button class="btn ghost" onClick={async () => { await (await whisper()).removeDownload(); setState('no'); }}>Remove voice model</button>}
    </div>
  );
}
