// Synthesizes the soundtrack and sound effects from scratch (no samples, no licensing):
// an upbeat 104 BPM loop in F major (pluck arpeggio, soft pad, sine bass, light drums)
// plus walkie-talkie squelch/roger beep, blip, pop, ding and key ticks.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { timeline, type VoLine } from '../src/timeline.ts';

const SR = 48_000;

function writeWav(path: string, left: Float32Array, right: Float32Array = left) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i]!)) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i]!)) * 32767), 46 + i * 4);
  }
  writeFileSync(path, buf);
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
// Deterministic noise so renders are reproducible.
let seed = 12345;
const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;

/** RBJ biquad band-pass, applied in place. */
function bandpass(x: Float32Array, f0: number, q: number) {
  const w = (2 * Math.PI * f0) / SR, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i]! + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]!; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

// ---------------------------------------------------------------- music
const lines = JSON.parse(readFileSync('src/vo.json', 'utf8')).lines as VoLine[];
const { total } = timeline(lines);
const seconds = Math.ceil(total + 1);
const N = seconds * SR;
const L = new Float32Array(N), R = new Float32Array(N);
const BPM = 104, beat = 60 / BPM, bar = beat * 4;

function addTone(t0: number, dur: number, f: number, gain: number, pan: number, kind: 'pluck' | 'pad' | 'bass') {
  const s0 = Math.floor(t0 * SR), len = Math.floor(dur * SR);
  for (let i = 0; i < len && s0 + i < N; i++) {
    const t = i / SR;
    let env: number, v: number;
    if (kind === 'pluck') {
      env = Math.min(1, t / 0.004) * Math.exp(-t * 7);
      v = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) * Math.exp(-t * 14) + 0.12 * Math.sin(6 * Math.PI * f * t) * Math.exp(-t * 20);
    } else if (kind === 'pad') {
      env = Math.min(1, t / 0.35) * Math.min(1, (dur - t) / 0.4);
      v = Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(2 * Math.PI * f * 2.003 * t) + 0.15 * Math.sin(2 * Math.PI * f * 0.997 * t);
    } else {
      env = Math.min(1, t / 0.01) * Math.exp(-t * 2.2);
      v = Math.sin(2 * Math.PI * f * t) + 0.2 * Math.sin(4 * Math.PI * f * t);
    }
    const s = v * env * gain;
    L[s0 + i]! += s * (1 - Math.max(0, pan));
    R[s0 + i]! += s * (1 + Math.min(0, pan));
  }
}

function addKick(t0: number, gain: number) {
  const s0 = Math.floor(t0 * SR), len = Math.floor(0.28 * SR);
  let phase = 0;
  for (let i = 0; i < len && s0 + i < N; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * (48 + 90 * Math.exp(-t * 28))) / SR;
    const s = Math.sin(phase) * Math.exp(-t * 11) * gain;
    L[s0 + i]! += s; R[s0 + i]! += s;
  }
}

function addNoiseHit(t0: number, dur: number, f0: number, q: number, decay: number, gain: number, pan = 0) {
  const len = Math.floor(dur * SR), s0 = Math.floor(t0 * SR);
  const x = new Float32Array(len).map(() => noise());
  bandpass(x, f0, q);
  for (let i = 0; i < len && s0 + i < N; i++) {
    const s = x[i]! * Math.exp(-(i / SR) * decay) * gain;
    L[s0 + i]! += s * (1 - Math.max(0, pan));
    R[s0 + i]! += s * (1 + Math.min(0, pan));
  }
}

// F major: F - C - Dm - Bb (I V vi IV), voiced around middle C.
const CHORDS = [
  [53, 57, 60, 65], // F
  [48, 55, 60, 64], // C
  [50, 57, 62, 65], // Dm
  [46, 53, 58, 62], // Bb
];
const ARP = [0, 1, 2, 3, 2, 1, 2, 3];
const bars = Math.ceil(seconds / bar);
for (let b = 0; b < bars; b++) {
  const t = b * bar;
  const chord = CHORDS[b % 4]!;
  const drums = b >= 2 && t < total - bar; // intro without drums, quiet ending
  addTone(t, bar, hz(chord[0]! + 12), 0.035, 0, 'pad');
  addTone(t, bar, hz(chord[2]! + 12), 0.03, -0.3, 'pad');
  addTone(t, bar, hz(chord[3]! + 12), 0.03, 0.3, 'pad');
  addTone(t, beat * 1.8, hz(chord[0]! - 12), 0.16, 0, 'bass');
  addTone(t + beat * 2, beat * 1.8, hz(chord[0]! - 12), 0.13, 0, 'bass');
  for (let k = 0; k < 8; k++) {
    const note = chord[ARP[k]!]! + 12 + (k === 7 && b % 2 ? 2 : 0);
    addTone(t + (k * beat) / 2, beat * 0.9, hz(note), k % 2 ? 0.07 : 0.09, k % 2 ? 0.35 : -0.35, 'pluck');
  }
  if (drums) {
    addKick(t, 0.32);
    addKick(t + beat * 2, 0.3);
    addKick(t + beat * 2.5, 0.16);
    for (const k of [1, 3]) addNoiseHit(t + k * beat, 0.18, 1800, 0.9, 30, 0.1); // soft clap
    for (let k = 0; k < 8; k++) addNoiseHit(t + (k * beat) / 2 + beat / 4, 0.05, 8000, 1.2, 90, k % 2 ? 0.035 : 0.022, 0.25); // hats
  }
}
// Ending: a final F chord that rings out, then fade.
for (const n of [53, 57, 60, 65, 69]) addTone(total - 1.6, 2.6, hz(n + 12), 0.06, 0, 'pluck');
const fadeStart = (total - 0.4) * SR, fadeEnd = N;
let peak = 0;
for (let i = 0; i < N; i++) {
  const fadeIn = Math.min(1, i / (SR * 0.4));
  const fadeOut = i < fadeStart ? 1 : Math.max(0, 1 - (i - fadeStart) / (fadeEnd - fadeStart));
  L[i]! *= fadeIn * fadeOut;
  R[i]! *= fadeIn * fadeOut;
  peak = Math.max(peak, Math.abs(L[i]!), Math.abs(R[i]!));
}
const norm = 0.6 / peak;
for (let i = 0; i < N; i++) {
  L[i]! *= norm;
  R[i]! *= norm;
}
mkdirSync('public/sfx', { recursive: true });
writeWav('public/music.wav', L, R);

// ---------------------------------------------------------------- sound effects
const make = (dur: number, fn: (t: number) => number) => {
  const x = new Float32Array(Math.floor(dur * SR));
  for (let i = 0; i < x.length; i++) x[i] = fn(i / SR);
  return x;
};
const sweep = (f0: number, f1: number, dur: number) => {
  let ph = 0;
  return (t: number) => {
    ph += (2 * Math.PI * (f0 + (f1 - f0) * Math.min(1, t / dur))) / SR;
    return Math.sin(ph);
  };
};

// Walkie-talkie: short squelch burst, then the classic "roger" beep.
{
  const sq = bandpass(make(0.22, () => noise()), 2200, 0.8).map((v, i) => v * Math.exp(-(i / SR) * 14) * 1.6);
  const beepFn = sweep(1250, 1250, 1);
  const beep = make(0.09, (t) => beepFn(t) * Math.min(1, t / 0.005) * Math.min(1, (0.09 - t) / 0.01) * 0.35);
  const out = new Float32Array(sq.length + beep.length + Math.floor(0.03 * SR));
  out.set(sq, 0);
  out.set(beep, sq.length + Math.floor(0.03 * SR));
  writeWav('public/sfx/squelch.wav', out);
}
{
  const f = sweep(880, 1480, 0.09);
  writeWav('public/sfx/blip.wav', make(0.12, (t) => f(t) * Math.exp(-t * 18) * 0.6));
}
{
  const f = sweep(720, 180, 0.07);
  writeWav('public/sfx/pop.wav', make(0.09, (t) => f(t) * Math.exp(-t * 40) * 0.7));
}
writeWav(
  'public/sfx/ding.wav',
  make(0.9, (t) => (Math.sin(2 * Math.PI * 988 * t) * Math.exp(-t * 5) + (t > 0.11 ? Math.sin(2 * Math.PI * 1319 * (t - 0.11)) * Math.exp(-(t - 0.11) * 4.5) : 0)) * 0.3),
);
writeWav('public/sfx/tick.wav', bandpass(make(0.025, () => noise()), 3500, 1.5).map((v, i) => v * Math.exp(-(i / SR) * 260) * 0.9));

console.log(`music.wav ${seconds}s (video ${total.toFixed(2)}s) + 5 sound effects`);
