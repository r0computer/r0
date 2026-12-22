// Records from the microphone into memory and resamples to 16 kHz mono. Nothing is uploaded or stored:
// the recording lives only in this tab until it is transcribed, then it is dropped.
import { SAMPLE_RATE } from './mel.ts';

export const MAX_SECONDS = 30;

export interface Recording { stop(): Promise<Float32Array>; cancel(): void; readonly startedAt: number }

export async function startRecording(onAutoStop?: () => void): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot record audio.');
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (e: any) { throw new Error(e?.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the browser to use voice input.' : 'No microphone found.'); }
  const release = () => stream.getTracks().forEach((t) => t.stop());
  let rec: MediaRecorder;
  const chunks: Blob[] = [];
  let done: Promise<void>;
  try {
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    done = new Promise<void>((res) => { rec.onstop = () => res(); });
    rec.start(250);
  } catch {
    release(); // U-micrace: never leave the microphone on when recording cannot start
    throw new Error('This browser cannot record audio.');
  }
  const timer = setTimeout(() => { if (rec.state === 'recording') { rec.stop(); onAutoStop?.(); } }, MAX_SECONDS * 1000);
  return {
    startedAt: Date.now(),
    async stop() {
      clearTimeout(timer);
      if (rec.state === 'recording') rec.stop();
      await done;
      release();
      const buf = await new Blob(chunks, { type: rec.mimeType }).arrayBuffer();
      chunks.length = 0;
      return toMono16k(buf);
    },
    cancel() { clearTimeout(timer); if (rec.state === 'recording') rec.stop(); release(); chunks.length = 0; },
  };
}

/** Decodes any audio the browser understands and resamples it to 16 kHz mono. */
export async function toMono16k(encoded: ArrayBuffer): Promise<Float32Array> {
  const probe = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await probe.decodeAudioData(encoded.slice(0));
  const len = Math.ceil(decoded.duration * SAMPLE_RATE);
  const ctx = new OfflineAudioContext(1, Math.max(1, len), SAMPLE_RATE);
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(ctx.destination); // multi-channel input is mixed down to the mono destination
  src.start();
  const out = await ctx.startRendering();
  return out.getChannelData(0).slice(0, SAMPLE_RATE * MAX_SECONDS);
}
