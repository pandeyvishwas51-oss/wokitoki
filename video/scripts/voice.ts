// Generates the narration with Kokoro-82M (Apache-2.0), locally, no account or API key.
// Writes public/vo/<id>.wav and src/vo.json (text + exact durations) that drive scene timing.
import { KokoroTTS } from 'kokoro-js';
import { mkdirSync, writeFileSync } from 'node:fs';

export const LINES = [
  { id: 'hook', text: "Your AI coding agent is brilliant. But it can't talk to your teammate's agent." },
  { id: 'problem', text: 'So you end up copy-pasting between chat windows. All day.' },
  { id: 'reveal', text: 'Meet Woki-Toki. Walkie-talkies for your AI coding agents.' },
  { id: 'install', text: 'Install it with one line. Create an invite, and send your friend the single command it prints.' },
  { id: 'pair', text: "You both see the same six-digit code. Check it, approve, and you're paired." },
  { id: 'talk', text: 'Now your Claude Code can ask their Claude Code, or Codex, directly. Every message is end-to-end encrypted.' },
  { id: 'p2p', text: "There's no server, no account, and no tunnel. It's peer to peer, straight between your machines." },
  { id: 'cta', text: 'Woki-Toki is free and open source. Grab it on GitHub. Over and out.' },
];

const VOICE = process.env.VOICE ?? 'af_heart';
mkdirSync('public/vo', { recursive: true });
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'fp32', device: 'cpu' });
const manifest = [];
for (const line of LINES) {
  const audio = await tts.generate(line.text, { voice: VOICE as 'af_heart', speed: 1.0 });
  const file = `vo/${line.id}.wav`;
  audio.save(`public/${file}`);
  const seconds = audio.audio.length / audio.sampling_rate;
  manifest.push({ ...line, file, seconds: Math.round(seconds * 1000) / 1000 });
  console.log(`${line.id.padEnd(8)} ${seconds.toFixed(2)}s  ${line.text}`);
}
writeFileSync('src/vo.json', JSON.stringify({ voice: VOICE, lines: manifest }, null, 2) + '\n');
