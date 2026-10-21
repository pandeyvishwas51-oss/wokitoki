// Local control API for the CLI (and later MCP/console): HTTP over a Unix socket inside
// the 0700 WokiToki home (a named pipe on Windows). No TCP port is opened; filesystem permissions are the auth.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Agent, createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { z } from 'zod';
import { Decision } from '@wokitoki/protocol';
import { Bridge, BridgeError, type BridgeOptions } from './bridge.ts';
import { homePaths, pipeKeys } from './home.ts';

const MAX_BODY = 64 * 1024;
const PeerState = z.enum(['pending', 'active', 'rejected', 'revoked']);
const Limit = z.coerce.number().int().min(1).max(1000).optional();

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BridgeError(413, 'too_large', 'request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BridgeError(400, 'invalid_json', 'request body is not valid JSON');
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BridgeError(400, 'invalid_request', z.prettifyError(r.error));
  return r.data;
}

export function startControlServer(bridge: Bridge, socketPath: string, onShutdown: () => void): Promise<Server> {
  const routes: Record<string, (body: unknown, q: URLSearchParams) => unknown> = {
    'GET /status': () => ({ ...bridge.status(), pid: process.pid }),
    'GET /identity': () => bridge.identityView(),
    'POST /invites': (b) => bridge.createInvite(parse(z.strictObject({ ttlMs: z.number().int().optional() }), b).ttlMs),
    'POST /invites/join': (b) => bridge.joinInvite(parse(z.strictObject({ token: z.string().max(512) }), b).token),
    'GET /peers': (_b, q) => bridge.listPeers(parse(PeerState.optional(), q.get('state') ?? undefined)),
    'POST /peers/decision': (b) => {
      const { ref, decision } = parse(z.strictObject({ ref: z.string().min(1).max(128), decision: Decision }), b);
      return bridge.decide(ref, decision);
    },
    'POST /messages': (b) => {
      const m = parse(z.strictObject({ to: z.string().min(1).max(128), text: z.string(), replyTo: z.string().optional(), ttlMs: z.number().int().optional() }), b);
      return bridge.send(m.to, m.text, m.replyTo, m.ttlMs);
    },
    'GET /messages': (_b, q) =>
      bridge.listMessages(q.get('peer') ?? undefined, parse(Limit, q.get('limit') ?? undefined), q.get('unread') === '1'),
    'POST /messages/read': (b) => ({ marked: bridge.markRead(parse(z.strictObject({ ids: z.array(z.uuid()).max(1000) }), b).ids) }),
    'GET /events': (_b, q) => bridge.listEvents(parse(Limit, q.get('limit') ?? undefined)),
    'POST /shutdown': () => {
      setImmediate(onShutdown);
      return { ok: true };
    },
  };

  const key = pipeKeys.get(socketPath);
  if (key) routes['GET /hello'] = (_b, q) => ({ proof: proof(key, q.get('n') ?? '') });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://wokitokid');
      const route = routes[`${req.method} ${url.pathname}`];
      try {
        if (!route) throw new BridgeError(404, 'not_found', `no route ${req.method} ${url.pathname}`);
        const body = req.method === 'POST' ? await readJson(req) : undefined;
        const result = await route(body, url.searchParams);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      } catch (e) {
        const err = e instanceof BridgeError ? e : new BridgeError(500, 'internal', (e as Error).message);
        res.writeHead(err.status >= 400 && err.status < 600 ? err.status : 502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.code, message: err.message }));
      }
    })();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      if (process.platform !== 'win32') chmodSync(socketPath, 0o600); // a named pipe is not a file
      resolve(server);
    });
  });
}

export class DaemonUnavailable extends Error {}
export class DaemonAlreadyRunning extends Error {}

const proof = (key: Buffer, nonce: string) => createHmac('sha256', key).update(`wokitoki-hello\0${nonce}`).digest('hex');

export async function callDaemon<T = unknown>(socketPath: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const key = pipeKeys.get(socketPath);
  if (!key) return send<T>(socketPath, method, path, body);
  // Windows pipe: before sending anything, the daemon proves on this same connection that it holds the key.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const nonce = randomBytes(16).toString('hex');
    const impostor = new BridgeError(502, 'daemon_impostor', `the process answering on ${socketPath} is not your wokitoki daemon; nothing was sent`);
    // Until the proof checks out, nothing from the other end (status, error text, body) is passed on.
    const hello = await send<{ proof?: unknown }>(socketPath, 'GET', `/hello?n=${nonce}`, undefined, agent).catch((e: unknown) => {
      throw e instanceof DaemonUnavailable ? e : impostor;
    });
    const want = Buffer.from(proof(key, nonce), 'hex');
    const got = typeof hello.proof === 'string' ? Buffer.from(hello.proof, 'hex') : Buffer.alloc(0);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw impostor;
    return await send<T>(socketPath, method, path, body, agent, true);
  } finally {
    agent.destroy();
  }
}

function send<T>(socketPath: string, method: 'GET' | 'POST', path: string, body?: unknown, agent?: Agent, sameConnection = false): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, method, path, agent, headers: { 'content-type': 'application/json' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        let data: { error?: string; message?: string };
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof data;
        } catch {
          reject(new BridgeError(502, 'bad_response', 'daemon returned invalid JSON'));
          return;
        }
        if ((res.statusCode ?? 500) >= 400) reject(new BridgeError(res.statusCode ?? 500, data.error ?? 'error', data.message));
        else resolve(data as T);
      });
    });
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') {
        reject(new DaemonUnavailable('wokitoki daemon is not running (start it with `wokitoki daemon start`)'));
      } else reject(e);
    });
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (!sameConnection) req.end(payload);
    else
      req.once('socket', () => {
        // Only on the connection the daemon just authenticated; a fresh one could reach someone else.
        if (req.reusedSocket) req.end(payload);
        else req.destroy(new BridgeError(502, 'daemon_connection_changed', 'connection to the daemon changed after it authenticated; retry'));
      });
  });
}

/** Run wokitoki daemon in the foreground until SIGINT/SIGTERM or POST /shutdown. */
export async function runDaemon(home: string, opts: BridgeOptions = {}): Promise<void> {
  const { socket } = homePaths(home);
  const win = process.platform === 'win32'; // named pipe: short fixed name, gone when its process exits, never unlinked
  // macOS sun_path is 104 bytes, Linux 108.
  if (!win && Buffer.byteLength(socket) > 100) throw new Error(`socket path too long for this OS (${socket}); use a shorter WOKITOKI_HOME`);
  if (win || existsSync(socket)) {
    const alive = await callDaemon(socket, 'GET', '/status').then(
      () => true,
      () => false,
    );
    if (alive) throw new DaemonAlreadyRunning(`wokitoki daemon is already running for ${home}`);
    if (!win) rmSync(socket, { force: true });
  }
  process.umask(0o077); // DB, WAL and socket files: owner-only
  // WOKITOKI_DHT_BOOTSTRAP=host:port,host:port points P2P mode at a private DHT (tests, air-gapped LANs).
  const boot = process.env.WOKITOKI_DHT_BOOTSTRAP ?? process.env.AGENTMESH_DHT_BOOTSTRAP;
  const dhtBootstrap = boot
    ? boot.split(',').map((hp) => {
        const [host, port] = hp.trim().split(':');
        return { host: host!, port: Number(port) };
      })
    : undefined;
  const bridge = new Bridge(home, { dhtBootstrap, ...opts });
  let closing: Promise<void> | undefined;
  const shutdown = () =>
    (closing ??= (async () => {
      server.close();
      await bridge.stop();
      if (!win) rmSync(socket, { force: true });
    })());
  let server: Server;
  try {
    // Claim the socket before connecting anywhere: a racing second daemon fails here and exits clean.
    server = await startControlServer(bridge, socket, () => void shutdown().then(() => process.exit(0)));
  } catch (e) {
    bridge.store.close();
    throw e;
  }
  bridge.start();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void shutdown().then(() => process.exit(0)));
  console.log(`wokitoki daemon ready device=${bridge.me.deviceId} socket=${socket}`);
}
