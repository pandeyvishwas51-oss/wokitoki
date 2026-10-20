import React from 'react';
import { Composition } from 'remotion';
import { FPS, SIZE } from './timeline.ts';
import { TOTAL_FRAMES, WokiTokiDemo } from './Video.tsx';
import { REAL_FRAMES, RealSession } from './RealSession.tsx';

export const Root: React.FC = () => (
  <>
    <Composition id="WokiTokiDemo" component={WokiTokiDemo} durationInFrames={TOTAL_FRAMES} fps={FPS} width={SIZE} height={SIZE} />
    <Composition id="RealSession" component={RealSession} durationInFrames={REAL_FRAMES} fps={FPS} width={SIZE} height={SIZE} />
  </>
);
