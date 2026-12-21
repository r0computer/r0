// Whisper's audio front end, in plain TypeScript: 16 kHz mono samples -> 80 x 3000 log-mel spectrogram.
// Matches the reference: 400-point Hann window (periodic), hop 160, reflect padding, power spectrum,
// Slaney-style mel filters (0-8 kHz), log10, floor at max - 8, then (x + 4) / 4. Runs on this device only.

export const SAMPLE_RATE = 16000;
export const N_FFT = 400;
export const HOP = 160;
export const N_MELS = 80;
export const N_SAMPLES = 30 * SAMPLE_RATE; // one 30 s window
export const N_FRAMES = N_SAMPLES / HOP; // 3000
const N_BINS = N_FFT / 2 + 1; // 201

const hzToMel = (f: number) => (f < 1000 ? (3 * f) / 200 : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
const melToHz = (m: number) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));

/** [N_MELS][N_BINS] filterbank, row-major. */
export function melFilters(): Float32Array {
  const fftFreqs = Array.from({ length: N_BINS }, (_, k) => (k * SAMPLE_RATE) / N_FFT);
  const mMin = hzToMel(0), mMax = hzToMel(SAMPLE_RATE / 2);
  const hz = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(mMin + ((mMax - mMin) * i) / (N_MELS + 1)));
  const w = new Float32Array(N_MELS * N_BINS);
  for (let i = 0; i < N_MELS; i++) {
    const enorm = 2 / (hz[i + 2] - hz[i]);
    for (let k = 0; k < N_BINS; k++) {
      const lower = (fftFreqs[k] - hz[i]) / (hz[i + 1] - hz[i]);
      const upper = (hz[i + 2] - fftFreqs[k]) / (hz[i + 2] - hz[i + 1]);
      w[i * N_BINS + k] = Math.max(0, Math.min(lower, upper)) * enorm;
    }
  }
  return w;
}

let tables: { cos: Float32Array; sin: Float32Array; win: Float32Array; mel: Float32Array } | undefined;
function getTables() {
  if (tables) return tables;
  const cos = new Float32Array(N_BINS * N_FFT), sin = new Float32Array(N_BINS * N_FFT);
  for (let k = 0; k < N_BINS; k++) for (let n = 0; n < N_FFT; n++) {
    const a = (2 * Math.PI * k * n) / N_FFT;
    cos[k * N_FFT + n] = Math.cos(a); sin[k * N_FFT + n] = Math.sin(a);
  }
  const win = new Float32Array(N_FFT);
  for (let n = 0; n < N_FFT; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT); // periodic Hann
  return (tables = { cos, sin, win, mel: melFilters() });
}

/** Log-mel features [N_MELS * N_FRAMES], mel-major (the layout the encoder expects for shape [1, 80, 3000]). */
export function logMel(input: Float32Array): Float32Array {
  const { cos, sin, win, mel } = getTables();
  // pad or trim to 30 s, then reflect-pad N_FFT/2 on both sides (centered frames)
  const audio = new Float32Array(N_SAMPLES);
  audio.set(input.subarray(0, N_SAMPLES));
  const pad = N_FFT / 2;
  const x = new Float32Array(N_SAMPLES + 2 * pad);
  x.set(audio, pad);
  for (let i = 0; i < pad; i++) { x[pad - 1 - i] = audio[i + 1]; x[pad + N_SAMPLES + i] = audio[N_SAMPLES - 2 - i]; }
  // frames that only see zero padding have zero power; skip their DFT
  const lastLive = Math.min(N_FRAMES - 1, Math.ceil((Math.min(input.length, N_SAMPLES) + pad) / HOP));
  const out = new Float32Array(N_MELS * N_FRAMES);
  const power = new Float32Array(N_BINS);
  const frame = new Float32Array(N_FFT);
  let max = -Infinity;
  for (let t = 0; t < N_FRAMES; t++) {
    if (t <= lastLive) {
      const off = t * HOP;
      for (let n = 0; n < N_FFT; n++) frame[n] = x[off + n] * win[n];
      for (let k = 0; k < N_BINS; k++) {
        let re = 0, im = 0;
        const b = k * N_FFT;
        for (let n = 0; n < N_FFT; n++) { re += frame[n] * cos[b + n]; im -= frame[n] * sin[b + n]; }
        power[k] = re * re + im * im;
      }
    } else power.fill(0);
    for (let m = 0; m < N_MELS; m++) {
      let s = 0;
      const b = m * N_BINS;
      for (let k = 0; k < N_BINS; k++) s += mel[b + k] * power[k];
      const v = Math.log10(Math.max(s, 1e-10));
      out[m * N_FRAMES + t] = v;
      if (v > max) max = v;
    }
  }
  const floor = max - 8;
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], floor) + 4) / 4;
  return out;
}
