// One timeline drives picture, narration, music and sound effects, derived from the real
// narration durations in vo.json, so nothing drifts out of sync.
export const FPS = 30;
export const SIZE = 1080;

export interface VoLine {
  id: string;
  text: string;
  file: string;
  seconds: number;
}

export interface Scene extends VoLine {
  start: number; // seconds
  voStart: number;
  end: number;
}

// Breathing room after each line, in seconds, sized to what each scene animates.
const TAIL: Record<string, number> = { hook: 0.5, problem: 0.5, reveal: 1.0, install: 1.3, pair: 1.0, talk: 1.7, p2p: 1.0, cta: 2.6 };
const LEAD = 0.3;

export function timeline(lines: VoLine[]): { scenes: Scene[]; total: number } {
  let t = 0;
  const scenes = lines.map((l, i) => {
    const start = t;
    const voStart = start + (i === 0 ? 0.6 : LEAD);
    const end = voStart + l.seconds + (TAIL[l.id] ?? 0.8);
    t = end;
    return { ...l, start, voStart, end };
  });
  return { scenes, total: t };
}

export const toFrames = (seconds: number) => Math.round(seconds * FPS);

/** Sound-effect cues, in seconds from the start of the video. */
export function cues(scenes: Scene[]): { file: string; at: number; volume: number }[] {
  const s = Object.fromEntries(scenes.map((x) => [x.id, x]));
  const out: { file: string; at: number; volume: number }[] = [];
  const add = (file: string, at: number, volume = 0.6) => out.push({ file, at, volume });
  add('sfx/pop.wav', s.hook!.start + 0.25, 0.5);
  add('sfx/pop.wav', s.hook!.start + 1.8, 0.35);
  add('sfx/pop.wav', s.hook!.start + 2.7, 0.45);
  add('sfx/pop.wav', s.problem!.start + 0.2, 0.4);
  add('sfx/pop.wav', s.problem!.start + 0.45, 0.4);
  add('sfx/squelch.wav', s.reveal!.start + 0.05, 0.55);
  for (let i = 0; i < 18; i++) add('sfx/tick.wav', s.install!.start + 0.35 + i * 0.09, 0.22);
  for (let i = 0; i < 7; i++) add('sfx/tick.wav', s.install!.start + 3.35 + i * 0.09, 0.22);
  add('sfx/blip.wav', s.install!.start + 4.7, 0.5);
  add('sfx/pop.wav', s.pair!.start + 0.5, 0.45);
  add('sfx/pop.wav', s.pair!.start + 0.83, 0.45);
  add('sfx/ding.wav', s.pair!.start + 3.3, 0.55);
  add('sfx/blip.wav', s.talk!.start + 1.2, 0.5);
  add('sfx/pop.wav', s.talk!.start + 2.4, 0.5);
  add('sfx/blip.wav', s.talk!.start + 4.0, 0.5);
  add('sfx/pop.wav', s.talk!.start + 5.2, 0.5);
  add('sfx/pop.wav', s.p2p!.start + 3.33, 0.45);
  add('sfx/squelch.wav', s.cta!.start + 0.05, 0.5);
  return out;
}
