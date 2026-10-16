import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { loadFont as loadFredoka } from '@remotion/google-fonts/Fredoka';
import { loadFont as loadAtkinson } from '@remotion/google-fonts/AtkinsonHyperlegible';
import { loadFont as loadMono } from '@remotion/google-fonts/JetBrainsMono';

export const C = {
  orange: '#FF5A1F',
  deep: '#D9400A',
  shade: '#EC4A10',
  ink: '#2B1306',
  white: '#FFFFFF',
  led: '#FFD23F',
  blush: '#FF8A5C',
  green: '#2FCB6E',
  tint: '#FFF1E8',
  muted: '#8A6A5A',
};
export const display = loadFredoka('normal', { weights: ['500', '600', '700'] }).fontFamily;
export const body = loadAtkinson('normal', { weights: ['400', '700'] }).fontFamily;
export const mono = loadMono('normal', { weights: ['400', '600'] }).fontFamily;

export const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

export function usePop(delay = 0, damping = 12) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay, fps, config: { damping, mass: 0.6 } });
}

type Mood = 'happy' | 'talk' | 'wink' | 'sad';

/** The WokiToki mascot (same geometry as assets/logo.svg). */
export const Mascot: React.FC<{ size: number; mood?: Mood; flip?: boolean; mouthOpen?: boolean; dim?: boolean; style?: React.CSSProperties }> = ({
  size,
  mood = 'happy',
  flip = false,
  mouthOpen = true,
  dim = false,
  style,
}) => {
  const eyes =
    mood === 'wink' ? (
      <>
        <ellipse cx="216" cy="298" rx="19" ry="26" fill={C.white} />
        <path d="M276 300 q18 -16 36 0" stroke={C.white} strokeWidth="11" fill="none" strokeLinecap="round" />
      </>
    ) : (
      <>
        <ellipse cx="216" cy="298" rx="19" ry={mood === 'sad' ? 20 : 26} fill={C.white} />
        <ellipse cx="296" cy="298" rx="19" ry={mood === 'sad' ? 20 : 26} fill={C.white} />
      </>
    );
  const mouth =
    mood === 'talk' && mouthOpen ? (
      <ellipse cx="256" cy="345" rx="15" ry="11" fill={C.white} />
    ) : mood === 'sad' ? (
      <path d="M238 350 q18 -14 36 0" stroke={C.white} strokeWidth="9" fill="none" strokeLinecap="round" />
    ) : (
      <path d="M238 338 q18 16 36 0" stroke={C.white} strokeWidth="9" fill="none" strokeLinecap="round" />
    );
  return (
    <svg viewBox="0 0 512 512" width={size} height={size} style={{ overflow: 'visible', filter: dim ? 'grayscale(1) opacity(.35)' : undefined, ...style }}>
      <g transform={flip ? 'translate(512 0) scale(-1 1)' : undefined}>
        <rect x="140" y="86" width="34" height="126" rx="17" fill={C.deep} />
        <circle cx="157" cy="90" r="29" fill={C.led} />
        <rect x="398" y="262" width="26" height="86" rx="13" fill={C.deep} />
        <clipPath id="body">
          <rect x="104" y="168" width="304" height="320" rx="104" />
        </clipPath>
        <g clipPath="url(#body)">
          <rect x="104" y="168" width="304" height="320" fill={C.orange} />
          <rect x="104" y="440" width="304" height="60" fill={C.shade} />
          <ellipse cx="170" cy="212" rx="52" ry="20" fill={C.white} opacity=".28" transform="rotate(-24 170 212)" />
        </g>
        <rect x="156" y="226" width="200" height="156" rx="60" fill={C.ink} />
        <ellipse cx="190" cy="342" rx="16" ry="9" fill={C.blush} opacity=".85" />
        <ellipse cx="322" cy="342" rx="16" ry="9" fill={C.blush} opacity=".85" />
        {eyes}
        {mouth}
        <path d="M206 414 H306 M206 440 H306" stroke={C.ink} strokeWidth="13" strokeLinecap="round" opacity=".9" />
      </g>
    </svg>
  );
};

/** Antenna-tip position of a mascot rendered at (x, y) with the given size. */
export const tip = (x: number, y: number, size: number, flip = false): [number, number] => [x + ((flip ? 355 : 157) * size) / 512, y + (90 * size) / 512];

export const Lock: React.FC<{ x: number; y: number; r?: number; scale?: number }> = ({ x, y, r = 30, scale = 1 }) => {
  const w = r * 0.27, sTop = y - r * 0.42, sLeg = y - r * 0.02, bw = r * 0.82, bh = r * 0.6, by = y - r * 0.06;
  return (
    <g transform={`translate(${x} ${y}) scale(${scale}) translate(${-x} ${-y})`}>
      <circle cx={x} cy={y} r={r} fill={C.orange} stroke={C.white} strokeWidth={Math.max(4, r * 0.16)} />
      <path d={`M${x - w} ${sLeg} V${sTop + w} A${w} ${w} 0 0 1 ${x + w} ${sTop + w} V${sLeg}`} stroke={C.white} strokeWidth={r * 0.15} fill="none" strokeLinecap="round" />
      <rect x={x - bw / 2} y={by} width={bw} height={bh} rx={r * 0.12} fill={C.white} />
      <circle cx={x} cy={by + bh * 0.45} r={r * 0.08} fill={C.orange} />
    </g>
  );
};

export const quad = (p0: [number, number], p1: [number, number], p2: [number, number], t: number): [number, number] => [
  (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t ** 2 * p2[0],
  (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t ** 2 * p2[1],
];

/** Dark terminal/app window with a title bar. */
export const Window: React.FC<{ title: string; x: number; y: number; w: number; h: number; children: React.ReactNode; opacity?: number; scale?: number; light?: boolean }> = ({
  title,
  x,
  y,
  w,
  h,
  children,
  opacity = 1,
  scale = 1,
  light = false,
}) => (
  <div
    style={{
      position: 'absolute',
      left: x,
      top: y,
      width: w,
      height: h,
      opacity,
      transform: `scale(${scale})`,
      borderRadius: 28,
      background: light ? C.tint : C.ink,
      color: light ? C.ink : '#F6E9E0',
      overflow: 'hidden',
      boxShadow: '0 18px 0 rgba(43,19,6,.08)',
    }}
  >
    <div style={{ height: 58, display: 'flex', alignItems: 'center', gap: 12, padding: '0 22px', background: light ? '#FFE3D2' : '#3A1C0C', fontFamily: display, fontWeight: 600, fontSize: 26, color: light ? C.ink : C.white }}>
      <span style={{ width: 14, height: 14, borderRadius: 7, background: C.led }} />
      {title}
    </div>
    <div style={{ padding: '18px 24px', fontFamily: mono, fontSize: 25, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{children}</div>
  </div>
);

/** Reveals text character by character between two frames (relative to the sequence). */
export function typed(text: string, from: number, to: number) {
  const frame = useCurrentFrame();
  const n = Math.floor(interpolate(frame, [from, to], [0, text.length], clamp));
  return text.slice(0, n);
}

/** Word-by-word caption synced to a narration line. */
export const Caption: React.FC<{ text: string; startFrame: number; seconds: number }> = ({ text, startFrame, seconds }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const words = text.replace(/Woki-Toki/g, 'WokiToki').split(' ');
  const weights = words.map((w) => w.length + 2);
  const totalW = weights.reduce((a, b) => a + b, 0);
  const t = (frame - startFrame) / fps / seconds;
  let acc = 0;
  const shown = words.map((w, i) => {
    const at = acc / totalW;
    acc += weights[i]!;
    return { w, on: t >= at };
  });
  const appear = interpolate(frame - startFrame, [-6, 4], [0, 1], clamp);
  return (
    <div style={{ position: 'absolute', left: 70, right: 70, top: 852, display: 'flex', justifyContent: 'center', opacity: appear }}>
      <div style={{ fontFamily: display, fontWeight: 600, fontSize: 44, lineHeight: 1.25, textAlign: 'center', color: C.ink, maxWidth: 940 }}>
        {shown.map(({ w, on }, i) => (
          <span key={i} style={{ color: on ? C.ink : '#D9C8BE' }}>
            {w}{' '}
          </span>
        ))}
      </div>
    </div>
  );
};

export const Check: React.FC<{ color?: string; size?: number }> = ({ color = C.green, size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: '-4px', marginRight: 10 }}>
    <path d="M4 12.5l5 5L20 6.5" stroke={color} strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
