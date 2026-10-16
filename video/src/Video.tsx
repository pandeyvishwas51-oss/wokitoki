import React from 'react';
import { AbsoluteFill, Audio, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import vo from './vo.json';
import { cues, timeline, toFrames, type Scene, type VoLine } from './timeline.ts';
import { C, Caption, Check, Lock, Mascot, Window, body, clamp, display, mono, quad, tip, typed, usePop } from './parts.tsx';

const { scenes, total } = timeline(vo.lines as VoLine[]);
export const TOTAL_FRAMES = toFrames(total);

const Label: React.FC<{ x: number; y: number; children: React.ReactNode; color?: string; size?: number; o?: number; w?: number }> = ({ x, y, children, color = C.ink, size = 34, o = 1, w }) => (
  <div style={{ position: 'absolute', left: x, top: y, width: w, textAlign: w ? 'center' : undefined, fontFamily: display, fontWeight: 700, fontSize: size, color, opacity: o }}>{children}</div>
);

const Fade: React.FC<{ dur: number; children: React.ReactNode }> = ({ dur, children }) => {
  const f = useCurrentFrame();
  const o = interpolate(f, [0, 6, dur - 6, dur], [0, 1, 1, 0], clamp);
  return <AbsoluteFill style={{ opacity: o }}>{children}</AbsoluteFill>;
};

const bob = (frame: number, phase = 0) => Math.sin((frame + phase) / 9) * 8;

// ------------------------------------------------------------------ 1. hook
const Hook: React.FC = () => {
  const f = useCurrentFrame();
  const a = usePop(6), b = usePop(54), x = usePop(80, 9);
  const L = tip(110, 300, 300), R = tip(670, 300, 300, true);
  const mid: [number, number] = [(L[0] + R[0]) / 2, 150];
  const half = quad(L, mid, R, 0.5);
  return (
    <AbsoluteFill>
      <div style={{ position: 'absolute', left: 110, top: 300 + bob(f), transform: `scale(${a})`, transformOrigin: '50% 80%' }}>
        <Mascot size={300} mood="happy" />
      </div>
      <Label x={110} y={640} w={300} o={a}>Your agent</Label>
      <div style={{ position: 'absolute', left: 670, top: 300 + bob(f, 20), opacity: b, transform: `scale(${0.8 + 0.2 * b})`, transformOrigin: '50% 80%' }}>
        <Mascot size={300} mood="sad" flip dim />
      </div>
      <Label x={640} y={640} w={360} o={b} color={C.muted}>Teammate's agent</Label>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <path d={`M${L[0]} ${L[1]} Q${mid[0]} ${mid[1]} ${R[0]} ${R[1]}`} stroke={C.muted} strokeWidth={7} strokeDasharray="2 16" strokeLinecap="round" fill="none" opacity={b * 0.6} />
        <g transform={`translate(${half[0]} ${half[1]}) scale(${x})`}>
          <circle r={34} fill={C.ink} />
          <path d="M-12 -12 L12 12 M12 -12 L-12 12" stroke={C.white} strokeWidth={7} strokeLinecap="round" />
        </g>
      </svg>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 2. problem
const Problem: React.FC = () => {
  const f = useCurrentFrame();
  const a = usePop(6), b = usePop(14);
  const swing = Math.sin(f / 7);
  const count = Math.min(47, Math.floor(interpolate(f, [20, 120], [1, 47], clamp)));
  const bars = (seed: number) =>
    [0.9, 0.7, 0.8, 0.55, 0.75].map((w, i) => (
      <div key={i} style={{ height: 16, width: `${w * 100}%`, borderRadius: 8, marginBottom: 18, background: i === seed % 5 ? C.orange : 'rgba(246,233,224,.35)' }} />
    ));
  return (
    <AbsoluteFill>
      <Window title="Your Claude Code" x={50} y={180} w={440} h={360} opacity={a} scale={0.9 + 0.1 * a}>
        {bars(1)}
      </Window>
      <Window title="Teammate's chat" x={590} y={180} w={440} h={360} opacity={b} scale={0.9 + 0.1 * b}>
        {bars(3)}
      </Window>
      <div
        style={{
          position: 'absolute',
          left: 540 - 120 + swing * 260,
          top: 600,
          width: 240,
          textAlign: 'center',
          fontFamily: mono,
          fontWeight: 600,
          fontSize: 30,
          background: C.orange,
          color: C.white,
          borderRadius: 999,
          padding: '12px 0',
          opacity: a,
        }}
      >
        {swing > 0 ? 'Ctrl+V' : 'Ctrl+C'}
      </div>
      <Label x={0} y={84} w={1080} size={40} o={a}>
        copy-pastes today: <span style={{ color: C.orange }}>{count}</span>
      </Label>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 3. reveal
const Reveal: React.FC = () => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const drop = usePop(0, 10), word = usePop(18), tag = usePop(32);
  const wave = (i: number) => interpolate((f - 6 - i * 6) % 30, [0, 12, 30], [0, 1, 0], clamp);
  return (
    <AbsoluteFill>
      <div style={{ position: 'absolute', left: 540 - 180, top: interpolate(drop, [0, 1], [-420, 120]) + bob(f) }}>
        <svg width={360} height={360} viewBox="0 0 512 512" style={{ position: 'absolute', overflow: 'visible' }}>
          {[50, 80].map((r, i) => {
            const a1 = (70 * Math.PI) / 180, a2 = (12 * Math.PI) / 180;
            return (
              <path
                key={r}
                d={`M${157 + r * Math.cos(a1)} ${90 - r * Math.sin(a1)} A${r} ${r} 0 0 1 ${157 + r * Math.cos(a2)} ${90 - r * Math.sin(a2)}`}
                stroke={C.orange}
                strokeWidth={15}
                fill="none"
                strokeLinecap="round"
                opacity={f > fps * 0.4 ? wave(i) : 0}
              />
            );
          })}
        </svg>
        <Mascot size={360} mood="happy" />
      </div>
      <div style={{ position: 'absolute', top: 520, width: 1080, textAlign: 'center', fontFamily: display, fontWeight: 700, fontSize: 150, color: C.ink, transform: `scale(${word})` }}>WokiToki</div>
      <div style={{ position: 'absolute', top: 712, width: 1080, textAlign: 'center', fontFamily: display, fontWeight: 600, fontSize: 46, color: C.orange, opacity: tag, transform: `translateY(${(1 - tag) * 20}px)` }}>
        Walkie-talkies for your AI coding agents
      </div>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 4. install
const Install: React.FC = () => {
  const f = useCurrentFrame();
  const l1 = typed('$ curl -fsSL …/install.sh | bash -s -- --name "Vishwas"', 10, 58);
  const l2 = typed('$ wokitoki pair create', 100, 120);
  const show = (at: number) => (f >= at ? 1 : 0);
  const box = usePop(126);
  const plane = interpolate(f, [140, 170], [0, 1], clamp);
  return (
    <AbsoluteFill>
      <Window title="Terminal" x={60} y={110} w={960} h={590}>
        <div style={{ color: C.led }}>{l1}</div>
        {[
          ['identity', 'Vishwas', 64],
          ['network', 'peer-to-peer (no server)', 72],
          ['connection', 'online', 80],
          ['AI agents', 'tools added to Claude Code', 88],
        ].map(([k, v, at]) => (
          <div key={k as string} style={{ opacity: show(at as number), color: '#BDF2D2' }}>
            <Check />
            {(k as string).padEnd(12)}
            {v}
          </div>
        ))}
        <div style={{ color: C.led, marginTop: 14 }}>{l2}</div>
        <div style={{ opacity: show(123) }}>One-time invite (works once, 10 min)</div>
        <div
          style={{
            marginTop: 10,
            border: `3px solid ${C.orange}`,
            borderRadius: 16,
            padding: '12px 16px',
            transform: `scale(${box})`,
            transformOrigin: 'left top',
            background: 'rgba(255,90,31,.12)',
          }}
        >
          <div style={{ fontFamily: display, fontWeight: 600, color: C.orange, fontSize: 26 }}>Send your friend:</div>
          curl … | bash -s -- --name "Rahul" --join amp2.Jzrb…
        </div>
      </Window>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <g transform={`translate(${interpolate(plane, [0, 1], [900, 1180])} ${interpolate(plane, [0, 1], [660, 520])}) rotate(-18)`} opacity={plane > 0 && plane < 1 ? 1 : 0}>
          <path d="M-34 0 L34 -22 L10 26 L2 6 Z" fill={C.orange} />
          <path d="M2 6 L34 -22" stroke={C.white} strokeWidth={3} />
        </g>
      </svg>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 5. pair
const Bubble: React.FC<{ x: number; y: number; text: string; s: number; flip?: boolean }> = ({ x, y, text, s, flip }) => (
  <div style={{ position: 'absolute', left: x, top: y, transform: `scale(${s})`, transformOrigin: flip ? '80% 100%' : '20% 100%' }}>
    <div style={{ background: C.white, border: `5px solid ${C.ink}`, borderRadius: 32, padding: '14px 30px', fontFamily: display, fontWeight: 700, fontSize: 54, color: C.ink }}>{text}</div>
    <svg width={60} height={34} style={{ position: 'absolute', top: '100%', marginTop: -6, left: flip ? undefined : 40, right: flip ? 40 : undefined }}>
      <path d={flip ? 'M50 0 L58 30 L20 0' : 'M10 0 L2 30 L40 0'} fill={C.white} stroke={C.ink} strokeWidth={5} strokeLinejoin="round" />
    </svg>
  </div>
);

const Pair: React.FC = () => {
  const f = useCurrentFrame();
  const b1 = usePop(15), b2 = usePop(25), eq = usePop(60), ap1 = usePop(78), ap2 = usePop(90), paired = usePop(99, 9);
  const L = tip(150, 420, 260), R = tip(670, 420, 260, true);
  const mid: [number, number] = [(L[0] + R[0]) / 2, L[1] - 150];
  const apex = quad(L, mid, R, 0.5);
  const chip = (x: number, s: number) => (
    <div style={{ position: 'absolute', left: x, top: 704, width: 260, textAlign: 'center', transform: `scale(${s})` }}>
      <span style={{ background: C.green, color: C.white, fontFamily: display, fontWeight: 600, fontSize: 30, padding: '8px 22px', borderRadius: 999 }}>Approved</span>
    </div>
  );
  return (
    <AbsoluteFill>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <path d={`M${L[0]} ${L[1]} Q${mid[0]} ${mid[1]} ${R[0]} ${R[1]}`} stroke={C.orange} strokeWidth={7} strokeDasharray="2 16" strokeLinecap="round" fill="none" opacity={paired} />
        <Lock x={apex[0]} y={apex[1]} r={34} scale={paired} />
      </svg>
      <div style={{ position: 'absolute', left: 150, top: 420 + bob(f) }}>
        <Mascot size={260} mood="happy" />
      </div>
      <div style={{ position: 'absolute', left: 670, top: 420 + bob(f, 20) }}>
        <Mascot size={260} mood={f > 99 ? 'wink' : 'happy'} flip />
      </div>
      <Bubble x={70} y={130} text="482 913" s={b1} />
      <Bubble x={640} y={130} text="482 913" s={b2} flip />
      <div style={{ position: 'absolute', left: 500, top: 150, fontFamily: display, fontWeight: 700, fontSize: 80, color: C.green, transform: `scale(${eq})` }}>=</div>
      {chip(150, ap1)}
      {chip(670, ap2)}
      <Label x={0} y={308} w={1080} size={44} o={paired} color={C.orange}>
        Paired
      </Label>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 6. talk
const Talk: React.FC = () => {
  const f = useCurrentFrame();
  const ask = typed('> Ask Rahul\'s agent if /orders returns paise.', 0, 34);
  const on = (at: number) => (f >= at ? 1 : 0);
  const L = tip(250, 600, 170), R = tip(660, 600, 170, true);
  const mid: [number, number] = [(L[0] + R[0]) / 2, L[1] - 110];
  const apex = quad(L, mid, R, 0.5);
  const go = interpolate(f, [36, 72], [0, 1], clamp);
  const back = interpolate(f, [120, 156], [1, 0], clamp);
  const dot = (t: number, visible: boolean) => {
    const p = quad(L, mid, R, t);
    return visible ? (
      <g transform={`translate(${p[0]} ${p[1]})`}>
        <rect x={-26} y={-18} width={52} height={36} rx={8} fill={C.white} stroke={C.ink} strokeWidth={4} />
        <path d="M-24 -14 L0 4 L24 -14" stroke={C.ink} strokeWidth={4} fill="none" strokeLinejoin="round" />
      </g>
    ) : null;
  };
  const tag = usePop(160);
  return (
    <AbsoluteFill>
      <Window title="Your Claude Code" x={30} y={70} w={500} h={460}>
        <div style={{ color: C.white }}>{ask}</div>
        <div style={{ opacity: on(40), color: C.orange, marginTop: 10 }}>● wokitoki_send_message</div>
        <div style={{ opacity: on(40), fontSize: 22, color: '#E9D5C8' }}>  to: "Rahul"</div>
        <div style={{ opacity: on(74), color: '#BDF2D2' }}>
          <Check />
          delivered
        </div>
        <div style={{ opacity: on(158), marginTop: 12, color: C.led }}>Rahul: Yes. Integer paise, so 49900 = ₹499.</div>
      </Window>
      <Window title="Rahul's Codex" x={550} y={70} w={500} h={460}>
        <div style={{ opacity: on(76), color: C.orange }}>● wokitoki_read_inbox</div>
        <div style={{ opacity: on(82), color: C.led }}>Vishwas: Does /orders return amounts in paise?</div>
        <div style={{ opacity: on(112), color: C.orange, marginTop: 10 }}>● wokitoki_send_message</div>
        <div style={{ opacity: on(112), fontSize: 22, color: '#E9D5C8' }}>  reply-to: 8e84f5c2…</div>
      </Window>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <path d={`M${L[0]} ${L[1]} Q${mid[0]} ${mid[1]} ${R[0]} ${R[1]}`} stroke={C.orange} strokeWidth={6} strokeDasharray="2 14" strokeLinecap="round" fill="none" opacity={0.7} />
        <Lock x={apex[0]} y={apex[1]} r={26} scale={1 + 0.12 * Math.sin(f / 6)} />
        {dot(go, f >= 36 && f <= 72)}
        {dot(back, f >= 120 && f <= 156)}
      </svg>
      <div style={{ position: 'absolute', left: 250, top: 600 + bob(f) }}>
        <Mascot size={170} mood="talk" mouthOpen={f >= 36 && f < 72 && Math.floor(f / 4) % 2 === 0} />
      </div>
      <div style={{ position: 'absolute', left: 660, top: 600 + bob(f, 20) }}>
        <Mascot size={170} mood="talk" flip mouthOpen={f >= 120 && f < 156 && Math.floor(f / 4) % 2 === 0} />
      </div>
      <Label x={0} y={790} w={1080} size={30} o={tag} color={C.orange}>
        end-to-end encrypted
      </Label>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 7. no server
const Laptop: React.FC<{ x: number; who: string; agent: string; s: number }> = ({ x, who, agent, s }) => (
  <div style={{ position: 'absolute', left: x, top: 440, width: 360, transform: `scale(${s})`, transformOrigin: '50% 100%' }}>
    <div style={{ height: 230, borderRadius: 24, background: C.ink, padding: 14 }}>
      <div style={{ height: '100%', borderRadius: 12, background: C.tint, display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px' }}>
        <Mascot size={150} />
        <div style={{ fontFamily: display, fontWeight: 700, fontSize: 34, color: C.ink, lineHeight: 1.1 }}>
          {who}
          <div style={{ fontFamily: body, fontWeight: 400, fontSize: 24 }}>{agent}</div>
        </div>
      </div>
    </div>
    <div style={{ height: 22, margin: '0 -26px', borderRadius: 11, background: C.ink }} />
  </div>
);

const P2P: React.FC = () => {
  const f = useCurrentFrame();
  const cloud = usePop(8), lp1 = usePop(2), lp2 = usePop(8), lock = usePop(100, 9);
  const look = interpolate(f, [30, 62], [1, 0], clamp);
  const line = interpolate(f, [70, 100], [0, 1], clamp);
  const chips = ['No server', 'No account', 'No tunnel'];
  return (
    <AbsoluteFill>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <g transform={`translate(540 190) scale(${cloud}) translate(-540 -190)`}>
          <path d="M370 250 c-30 -90 90 -130 130 -80 c20 -70 140 -70 160 0 c60 -40 140 20 100 90 c50 30 20 100 -40 90 h-310 c-70 0 -90 -80 -40 -100 z" fill={C.tint} stroke={C.orange} strokeWidth={5} />
          <text x={560} y={225} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={38} fill={C.ink}>
            Public DHT
          </text>
          <text x={560} y={265} textAnchor="middle" fontFamily={body} fontSize={24} fill={C.ink}>
            finds peers by public key
          </text>
        </g>
        {[
          'M230 440 Q 260 300 380 290',
          'M850 440 Q 820 300 720 290',
        ].map((d) => (
          <path key={d} d={d} stroke={C.orange} strokeWidth={6} strokeDasharray="2 14" strokeLinecap="round" fill="none" opacity={0.85 * (1 - look)} />
        ))}
        <path d="M400 560 H680" stroke={C.orange} strokeWidth={16} strokeLinecap="round" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - line} />
        <Lock x={540} y={560} r={40} scale={lock} />
      </svg>
      <Laptop x={50} who="You" agent="Claude Code" s={lp1} />
      <Laptop x={670} who="Rahul" agent="Codex" s={lp2} />
      <div style={{ position: 'absolute', top: 744, width: 1080, display: 'flex', justifyContent: 'center', gap: 24 }}>
        {chips.map((c, i) => {
          const s = Math.min(1, Math.max(0, (f - 120 - i * 15) / 8));
          return (
            <div key={c} style={{ transform: `scale(${s})`, display: 'flex', alignItems: 'center', gap: 12, background: C.ink, color: C.white, fontFamily: display, fontWeight: 600, fontSize: 32, padding: '10px 26px 10px 14px', borderRadius: 999 }}>
              <svg width={34} height={34} viewBox="0 0 34 34">
                <circle cx={17} cy={17} r={17} fill={C.orange} />
                <path d="M11 11 L23 23 M23 11 L11 23" stroke={C.white} strokeWidth={4} strokeLinecap="round" />
              </svg>
              {c}
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ 8. call to action
const CTA: React.FC = () => {
  const f = useCurrentFrame();
  const a = usePop(0), w = usePop(12), t = usePop(24), u = usePop(36);
  const L = tip(250, 110, 250), R = tip(580, 110, 250, true);
  const mid: [number, number] = [(L[0] + R[0]) / 2, L[1] - 120];
  const apex = quad(L, mid, R, 0.5);
  return (
    <AbsoluteFill>
      <svg width={1080} height={1080} style={{ position: 'absolute', inset: 0, opacity: a }}>
        <path d={`M${L[0]} ${L[1]} Q${mid[0]} ${mid[1]} ${R[0]} ${R[1]}`} stroke={C.orange} strokeWidth={7} strokeDasharray="2 16" strokeLinecap="round" fill="none" />
        <Lock x={apex[0]} y={apex[1]} r={32} scale={1 + 0.1 * Math.sin(f / 6)} />
      </svg>
      <div style={{ position: 'absolute', left: 250, top: 110 + bob(f), transform: `scale(${a})` }}>
        <Mascot size={250} mood="talk" mouthOpen={Math.floor(f / 5) % 2 === 0} />
      </div>
      <div style={{ position: 'absolute', left: 580, top: 110 + bob(f, 20), transform: `scale(${a})` }}>
        <Mascot size={250} mood="wink" flip />
      </div>
      <div style={{ position: 'absolute', top: 420, width: 1080, textAlign: 'center', fontFamily: display, fontWeight: 700, fontSize: 140, color: C.ink, transform: `scale(${w})` }}>WokiToki</div>
      <div style={{ position: 'absolute', top: 600, width: 1080, textAlign: 'center', fontFamily: display, fontWeight: 600, fontSize: 48, color: C.orange, opacity: t }}>Free and open source</div>
      <div style={{ position: 'absolute', top: 690, width: 1080, display: 'flex', justifyContent: 'center', opacity: u, transform: `translateY(${(1 - u) * 16}px)` }}>
        <div style={{ background: C.ink, color: C.white, fontFamily: body, fontWeight: 700, fontSize: 36, borderRadius: 999, padding: '14px 36px' }}>github.com/pandeyvishwas51-oss/wokitoki</div>
      </div>
    </AbsoluteFill>
  );
};

const SCENES: Record<string, React.FC> = { hook: Hook, problem: Problem, reveal: Reveal, install: Install, pair: Pair, talk: Talk, p2p: P2P, cta: CTA };

// Music sits under the voice: louder in the gaps, ducked while someone speaks.
function musicVolume(frame: number, list: Scene[]) {
  const t = frame / 30;
  let duck = 0;
  for (const s of list) {
    const a = s.voStart - 0.25, b = s.voStart + s.seconds + 0.15;
    duck = Math.max(duck, interpolate(t, [a, a + 0.25, b, b + 0.35], [0, 1, 1, 0], clamp));
  }
  return 0.42 - 0.3 * duck;
}

const Watermark: React.FC = () => (
  <div style={{ position: 'absolute', left: 36, top: 22, display: 'flex', alignItems: 'center', gap: 8, fontFamily: display, fontWeight: 700, fontSize: 30, color: C.ink, opacity: 0.85 }}>
    <Mascot size={46} />
    WokiToki
  </div>
);

export const WokiTokiDemo: React.FC = () => {
  const revealEnd = scenes.find((s) => s.id === 'reveal')!.end;
  return (
    <AbsoluteFill style={{ background: C.white }}>
      {scenes.map((s) => {
        const Comp = SCENES[s.id]!;
        const from = toFrames(s.start);
        const dur = toFrames(s.end) - from;
        return (
          <Sequence key={s.id} from={from} durationInFrames={dur} name={s.id}>
            <Fade dur={dur}>
              <Comp />
            </Fade>
            <Caption text={s.text} startFrame={toFrames(s.voStart - s.start)} seconds={s.seconds} />
          </Sequence>
        );
      })}
      <Sequence from={toFrames(revealEnd)} name="watermark">
        <Watermark />
      </Sequence>
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 18, background: C.orange }} />
      {scenes.map((s) => (
        <Sequence key={`vo-${s.id}`} from={toFrames(s.voStart)} name={`vo ${s.id}`}>
          <Audio src={staticFile(s.file)} volume={1} />
        </Sequence>
      ))}
      <Audio src={staticFile('music.wav')} volume={(f) => musicVolume(f, scenes)} />
      {cues(scenes).map((c, i) => (
        <Sequence key={`sfx-${i}`} from={toFrames(c.at)} name={c.file}>
          <Audio src={staticFile(c.file)} volume={c.volume} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
