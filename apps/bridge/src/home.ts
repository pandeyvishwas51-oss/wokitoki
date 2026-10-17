// Local WokiToki home: config, private identity, bridge DB and control socket.
// ponytail: private keys live in a 0600 file inside a 0700 dir (ssh-style). OS keychain storage is planned (docs/ROADMAP.md).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { DisplayName, SignedBundle } from '@wokitoki/protocol';
import { generateIdentity, type Identity, verifyBundle } from '@wokitoki/crypto';

// No relayUrl = peer-to-peer mode (default). With relayUrl, all traffic goes through that relay.
export const Config = z.strictObject({ name: DisplayName, relayUrl: z.url({ protocol: /^https?$/ }).optional() });
export type Config = z.infer<typeof Config>;

const IdentityFile = z.strictObject({
  version: z.literal(1),
  signSk: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  kxSk: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  signed: SignedBundle,
});

export function resolveHome(explicit?: string): string {
  const env = process.env.WOKITOKI_HOME ?? process.env.AGENTMESH_HOME; // AGENTMESH_HOME: pre-rename name
  if (explicit ?? env) return resolve((explicit ?? env)!);
  // Installs from before the WokiToki rename keep working from their original home.
  const current = join(homedir(), '.wokitoki');
  const legacy = join(homedir(), '.agentmesh');
  return !existsSync(current) && existsSync(join(legacy, 'identity.json')) ? legacy : current;
}

/**
 * Windows only: pipe name -> per-home key that the daemon must prove it holds before a client sends anything
 * (control.ts). Any local user can list pipe names and could grab ours while the daemon is down; only this user
 * can read the identity file the key comes from. Filled by homePaths, which every caller uses to get the pipe name.
 */
export const pipeKeys = new Map<string, Buffer>();

function pipeName(home: string): string {
  const h = createHash('sha256').update(resolve(home).toLowerCase()); // Windows paths are case-insensitive
  let key: Buffer | undefined;
  try {
    const id = readFileSync(join(home, 'identity.json'));
    h.update(id);
    key = createHash('sha256').update('wokitoki-control-v1\0').update(id).digest();
  } catch (e) {
    // Not set up yet: no daemon can run, nothing to protect. Any other failure must not silently skip the handshake.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const name = `\\\\.\\pipe\\wokitoki-${h.digest('hex').slice(0, 32)}`;
  if (key) pipeKeys.set(name, key);
  return name;
}

export function homePaths(home: string) {
  return {
    config: join(home, 'config.json'),
    identity: join(home, 'identity.json'),
    db: join(home, 'bridge.db'),
    // Windows: a named pipe per home; the daemon authenticates itself on it (pipeKeys).
    socket: process.platform === 'win32' ? pipeName(home) : join(home, 'wokitoki.sock'),
    log: join(home, 'wokitoki.log'),
  };
}

export function initHome(home: string, config: Config): Identity {
  const p = homePaths(home);
  if (existsSync(p.identity)) throw new Error(`already initialized: ${p.identity} exists (refusing to overwrite an identity)`);
  const cfg = Config.parse(config);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const identity = generateIdentity(cfg.name);
  writeFileSync(p.identity, JSON.stringify({ version: 1, ...identity }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  writeFileSync(p.config, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return identity;
}

export function loadHome(home: string): { config: Config; identity: Identity } {
  const p = homePaths(home);
  if (!existsSync(p.identity)) throw new Error(`not set up: run \`wokitoki setup --name "<your name>"\` (home: ${home})`);
  // Fail closed like ssh: refuse a private key readable by group/others. Windows has no POSIX modes
  // (stat reports 0o666 for any writable file); the default home is under the user profile, which its ACL keeps per user.
  if (process.platform !== 'win32' && (statSync(p.identity).mode & 0o077) !== 0) {
    throw new Error(`refusing to use ${p.identity}: permissions too open (run: chmod 600 ${p.identity})`);
  }
  const identity = IdentityFile.parse(JSON.parse(readFileSync(p.identity, 'utf8')));
  if (!verifyBundle(identity.signed)) throw new Error(`identity file ${p.identity} is corrupt (bundle signature invalid)`);
  const config = Config.parse(JSON.parse(readFileSync(p.config, 'utf8')));
  return { config, identity };
}

export function saveConfig(home: string, config: Config): void {
  writeFileSync(homePaths(home).config, JSON.stringify(Config.parse(config), null, 2) + '\n', { mode: 0o600 });
}
