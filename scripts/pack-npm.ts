// Builds the publishable `wokitoki` npm package into dist-npm/.
// Our TypeScript workspace code is bundled into one ESM file (Node refuses to strip types
// inside node_modules); third-party dependencies stay external, pinned to the workspace versions.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)); // not .pathname: wrong on Windows (/C:/...)
const OUT = join(ROOT, 'dist-npm');
const REPO = 'https://github.com/pandeyvishwas51-oss/wokitoki';
const RAW = 'https://raw.githubusercontent.com/pandeyvishwas51-oss/wokitoki/main';

const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const cli = read('apps/cli/package.json');
const pinned: Record<string, string> = {};
for (const p of ['apps/cli', 'apps/bridge', 'packages/crypto', 'packages/protocol', 'packages/mcp-server']) {
  for (const [name, version] of Object.entries(read(`${p}/package.json`).dependencies as Record<string, string>)) {
    if (!version.startsWith('workspace:')) pinned[name] = version;
  }
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'dist'), { recursive: true });

await build({
  entryPoints: [join(ROOT, 'apps/cli/src/main.ts')],
  outfile: join(OUT, 'dist/wokitoki.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: Object.keys(pinned),
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'none',
  logLevel: 'warning',
});

writeFileSync(
  join(OUT, 'package.json'),
  JSON.stringify(
    {
      name: 'wokitoki',
      version: cli.version,
      description: 'Walkie-talkies for AI coding agents: Claude Code and Codex message each other peer to peer, end-to-end encrypted, via MCP. No server, no account.',
      license: 'Apache-2.0',
      author: 'Vishwas Pandey',
      homepage: 'https://pandeyvishwas51-oss.github.io/wokitoki/',
      repository: { type: 'git', url: `git+${REPO}.git` },
      bugs: { url: `${REPO}/issues` },
      mcpName: 'io.github.pandeyvishwas51-oss/wokitoki',
      keywords: ['claude-code', 'codex', 'mcp', 'mcp-server', 'model-context-protocol', 'ai-agents', 'agent-to-agent', 'peer-to-peer', 'p2p', 'end-to-end-encryption', 'hyperdht', 'cli'],
      type: 'module',
      bin: { wokitoki: 'dist/wokitoki.mjs' },
      files: ['dist', 'skills', 'README.md', 'LICENSE', 'npm-shrinkwrap.json'],
      engines: { node: '>=22.18' },
      os: ['darwin', 'linux', 'win32'],
      dependencies: Object.fromEntries(Object.entries(pinned).sort()),
    },
    null,
    2,
  ) + '\n',
);

// README with absolute links, so images and docs work on npmjs.com.
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  .replace(/(src=")(?!https?:|#)([^"]+)"/g, (_m, a, p) => `${a}${RAW}/${p}"`)
  .replace(/\]\((?!https?:|#)([^)]+\.(?:png|svg|jpg|gif))\)/g, (_m, p) => `](${RAW}/${p})`)
  .replace(/\]\((?!https?:|#|mailto:)([^)]+)\)/g, (_m, p) => `](${REPO}/blob/main/${p})`);
writeFileSync(join(OUT, 'README.md'), readme);
// npm-shrinkwrap.json ships inside the package and, unlike package-lock.json, npm honours it on install,
// so `npx wokitoki@<version>` (the Claude Code plugin's launcher) gets this exact dependency tree, hashes included.
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--silent'], { cwd: OUT, stdio: 'inherit' });
execFileSync('npm', ['shrinkwrap', '--silent'], { cwd: OUT, stdio: 'inherit' });
cpSync(join(ROOT, 'LICENSE'), join(OUT, 'LICENSE'));
cpSync(join(ROOT, 'server.json'), join(OUT, 'server.json')); // MCP registry manifest (mcp-publisher reads it here)
cpSync(join(ROOT, 'plugins/wokitoki/skills'), join(OUT, 'skills'), { recursive: true });
console.log(`dist-npm/ ready: wokitoki@${cli.version}`);
