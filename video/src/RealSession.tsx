// A real WokiToki exchange between two developers' Claude Code sessions (headless `claude -p`, public DHT,
// Oct 20, 2026), replayed from their stream-json transcripts in src/real-session.json. Nothing is scripted:
// prompts, tool calls, message texts, delivery states, answers and step durations are the recorded ones.
import React from 'react';
import { AbsoluteFill, interpolate, Sequence, useCurrentFrame } from 'remotion';
import session from './real-session.json' with { type: 'json' };
import { body, C, clamp, display, Mascot, mono, usePop, Window } from './parts.tsx';
import { FPS } from './timeline.ts';

type Ev = { tool: string; input: Record<string, unknown>; result: unknown };
type Step = { who: string; agent: string; prompt: string; seconds: number; events: Ev[]; final: string };
const steps = session as Step[];

const INTRO = 3 * FPS;
const STEP = 13 * FPS;
const OUTRO = 5 * FPS;
export const REAL_FRAMES = INTRO + STEP * steps.length + OUTRO;

const first = (r: unknown) => (Array.isArray(r) ? r[0] : r) as Record<string, unknown> | undefined;

/** Turn one recorded tool call into the lines a terminal would show. */
function lines(ev: Ev): { text: string; color: string }[] {
  const r = first(ev.result);
  const head = { text: `● ${ev.tool}`, color: C.blush };
  if (ev.tool === 'wokitoki_list_peers') return [head, { text: `  ${r?.name} · ${r?.state} · ${r?.online ? 'online' : 'offline'}`, color: '#E9D8CC' }];
  if (ev.tool === 'wokitoki_send_message')
    return [head, { text: `  to: ${JSON.stringify(ev.input.to)}`, color: '#E9D8CC' }, { text: `  "${ev.input.text}"`, color: C.white }, { text: `  ✓ ${r?.state}`, color: C.green }];
  // read_inbox / list_messages: show the newest message from the other side
  const all = (Array.isArray(ev.result) ? ev.result : []) as Record<string, unknown>[];
  const got = [...all].reverse().find((m) => m.direction === 'received');
  return [head, ...(got ? [{ text: `  from ${got.peer}: "${got.text}"`, color: C.white }] : [])];
}

const Typed: React.FC<{ text: string; start: number; cps?: number }> = ({ text, start, cps = 45 }) => {
  const frame = useCurrentFrame();
  const n = Math.max(0, Math.floor(((frame - start) / FPS) * cps));
  return <>{text.slice(0, n)}</>;
};

const StepScene: React.FC<{ step: Step; index: number }> = ({ step, index }) => {
  const frame = useCurrentFrame();
  const pop = usePop(0, 14);
  const evLines = step.events.flatMap(lines);
  const typedEnd = Math.ceil((step.prompt.length / 45) * FPS) + 10;
  const lineAt = (i: number) => typedEnd + 12 + i * 14;
  const finalAt = lineAt(evLines.length) + 10;
  const answer = step.final.split('\n\n').slice(0, 2).join('\n\n');
  return (
    <AbsoluteFill style={{ background: C.tint }}>
      <div style={{ position: 'absolute', top: 44, left: 60, right: 60, display: 'flex', alignItems: 'center', gap: 18, opacity: pop }}>
        <Mascot size={86} mood={index === 1 ? 'talk' : 'happy'} flip={index === 1} />
        <div>
          <div style={{ fontFamily: display, fontWeight: 700, fontSize: 46, color: C.ink }}>{`${step.who}'s ${step.agent}`}</div>
          <div style={{ fontFamily: body, fontSize: 26, color: C.muted }}>{`Step ${index + 1} of ${steps.length} · took ${step.seconds} s for real`}</div>
        </div>
      </div>
      <Window title="claude -p" x={60} y={180} w={960} h={760} scale={0.96 + 0.04 * pop} opacity={pop}>
        <span style={{ color: C.led }}>{'> '}</span>
        <span style={{ color: C.white }}>
          <Typed text={step.prompt} start={8} />
        </span>
        {'\n\n'}
        {evLines.map((l, i) => (
          <div key={i} style={{ color: l.color, opacity: interpolate(frame, [lineAt(i), lineAt(i) + 8], [0, 1], clamp) }}>
            {l.text}
          </div>
        ))}
        <div style={{ marginTop: 18, color: '#F6E9DF', fontFamily: body, fontSize: 27, lineHeight: 1.45, opacity: interpolate(frame, [finalAt, finalAt + 12], [0, 1], clamp) }}>{answer}</div>
      </Window>
      <div style={{ position: 'absolute', bottom: 46, left: 60, right: 60, fontFamily: body, fontSize: 25, color: C.muted, textAlign: 'center' }}>
        Real Claude Code session on the public DHT · replayed from its transcript
      </div>
    </AbsoluteFill>
  );
};

const Intro: React.FC = () => {
  const p = usePop(0);
  return (
    <AbsoluteFill style={{ background: C.tint, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ display: 'flex', gap: 220, transform: `scale(${p})` }}>
        <Mascot size={230} mood="happy" />
        <Mascot size={230} mood="wink" flip />
      </div>
      <div style={{ marginTop: 60, fontFamily: display, fontWeight: 700, fontSize: 62, color: C.ink, textAlign: 'center', lineHeight: 1.15, opacity: p }}>
        Two developers.{'\n'}Two Claude Codes.{'\n'}One real conversation.
      </div>
    </AbsoluteFill>
  );
};

const Outro: React.FC = () => {
  const p = usePop(0);
  return (
    <AbsoluteFill style={{ background: C.ink, alignItems: 'center', justifyContent: 'center', gap: 34 }}>
      <Mascot size={170} mood="happy" style={{ transform: `scale(${p})` }} />
      <div style={{ fontFamily: display, fontWeight: 700, fontSize: 86, color: C.white }}>WokiToki</div>
      <div style={{ fontFamily: mono, fontSize: 38, color: C.led, opacity: p }}>npm install -g wokitoki</div>
      <div style={{ fontFamily: body, fontSize: 32, color: '#E9D8CC', opacity: p }}>github.com/pandeyvishwas51-oss/wokitoki</div>
      <div style={{ fontFamily: body, fontSize: 24, color: C.muted, marginTop: 20 }}>Real sessions, Oct 20, 2026 · free and open source</div>
    </AbsoluteFill>
  );
};

export const RealSession: React.FC = () => (
  <AbsoluteFill style={{ background: C.tint }}>
    <Sequence durationInFrames={INTRO}>
      <Intro />
    </Sequence>
    {steps.map((s, i) => (
      <Sequence key={i} from={INTRO + i * STEP} durationInFrames={STEP}>
        <StepScene step={s} index={i} />
      </Sequence>
    ))}
    <Sequence from={INTRO + STEP * steps.length} durationInFrames={OUTRO}>
      <Outro />
    </Sequence>
  </AbsoluteFill>
);
