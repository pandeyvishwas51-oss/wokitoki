// AgentMesh relay: rendezvous, invite registry, pair ACL and store-and-forward
// mailbox. It only ever handles public keys, hashes, signatures and ciphertext;
// it holds no decryption keys and has no execution rights on any machine.
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket, { type WebSocket } from '@fastify/websocket';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ChallengeRequest,
  ClientFrame,
  CreateInviteRequest,
  LIMITS,
  RedeemInviteRequest,
  SendEnvelopeRequest,
  SignedBundle,
  SignedDecision,
  type MailboxItem,
  type ServerFrame,
  TokenRequest,
} from '@agentmesh/protocol';
import { redeemHashMatches, verifyBundle, verifyObject } from '@agentmesh/crypto';

export interface RelayOptions {
  dbPath: string;
  now?: () => number;
  pingMs?: number;
  logger?: boolean;
  /** Number of reverse-proxy hops to trust for client IPs (0 = none). */
  trustProxyHops?: number;
}

const SESSION_TTL_MS = 24 * 60 * 60_000;
const CHALLENGE_TTL_MS = 60_000;
const MAX_REDEEM_FAILURES = 5;

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, 'invalid_request', z.prettifyError(r.error));
  return r.data;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, signed_bundle TEXT NOT NULL, sign_pub TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites (
  pair_id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES devices(id), redeem_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('open','redeemed','locked')),
  failures INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pairs (
  id TEXT PRIMARY KEY, inviter TEXT NOT NULL, joiner TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','active','rejected','revoked')),
  inviter_ok INTEGER NOT NULL DEFAULT 0, joiner_ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS pairs_live ON pairs (min(inviter, joiner), max(inviter, joiner))
  WHERE state IN ('pending','active');
CREATE TABLE IF NOT EXISTS mailbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, recipient TEXT NOT NULL,
  pair_id TEXT, kind TEXT NOT NULL, item TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS mailbox_recipient ON mailbox (recipient, seq);
`;

interface PairRow {
  id: string;
  inviter: string;
  joiner: string;
  state: string;
  inviter_ok: number;
  joiner_ok: number;
}

interface Conn {
  deviceId: string;
  socket: WebSocket;
  cursor: number;
}

export async function buildRelay(opts: RelayOptions): Promise<FastifyInstance> {
  const now = opts.now ?? Date.now;
  const db = new DatabaseSync(opts.dbPath, { timeout: 5_000 });
  db.exec(SCHEMA);

  // ponytail: in-memory challenges and rate-limit windows; lost on restart (clients just re-auth). Move to Redis for multi-instance relays.
  const challenges = new Map<string, { deviceId: string; expiresAt: number }>();
  const windows = new Map<string, { n: number; reset: number }>();
  const conns = new Set<Conn>();

  const allow = (key: string, max: number, windowMs = 60_000) => {
    const t = now();
    let w = windows.get(key);
    if (!w || w.reset <= t) windows.set(key, (w = { n: 0, reset: t + windowMs }));
    return ++w.n <= max;
  };
  const limit = (key: string, max: number) => {
    if (!allow(key, max)) throw new HttpError(429, 'rate_limited', 'too many requests, slow down');
  };

  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  const signedBundleOf = (deviceId: string): z.infer<typeof SignedBundle> | undefined => {
    const row = db.prepare('SELECT signed_bundle FROM devices WHERE id = ?').get(deviceId) as { signed_bundle: string } | undefined;
    return row ? (JSON.parse(row.signed_bundle) as z.infer<typeof SignedBundle>) : undefined;
  };

  const enqueue = (recipient: string, item: MailboxItem, pairId: string | null, expiresAt: number): boolean => {
    const r = db
      .prepare('INSERT OR IGNORE INTO mailbox (id, recipient, pair_id, kind, item, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(item.id, recipient, pairId, item.kind, JSON.stringify(item), expiresAt);
    return r.changes === 1;
  };

  const send = (socket: WebSocket, frame: ServerFrame) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
  };

  const flush = (conn: Conn) => {
    const rows = db
      .prepare('SELECT seq, item FROM mailbox WHERE recipient = ? AND seq > ? AND expires_at > ? ORDER BY seq')
      .all(conn.deviceId, conn.cursor, now()) as { seq: number; item: string }[];
    for (const row of rows) {
      send(conn.socket, { t: 'item', item: JSON.parse(row.item) as MailboxItem });
      conn.cursor = row.seq;
    }
  };
  const push = (deviceId: string) => {
    for (const c of conns) if (c.deviceId === deviceId) flush(c);
  };

  const app = Fastify({
    bodyLimit: LIMITS.bodyBytes,
    trustProxy: (_addr: string, hop: number) => hop < (opts.trustProxyHops ?? 0),
    logger: opts.logger ? { level: 'info', redact: ['req.headers.authorization'] } : false,
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    const message = status >= 500 ? 'internal error' : String((err as Error).message);
    return reply.code(status).send({ error: status >= 500 ? 'internal' : 'bad_request', message });
  });

  const authed = (req: FastifyRequest): string => {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
    const deviceId = m?.[1] ? sessionDevice(m[1]) : undefined;
    if (!deviceId) throw new HttpError(401, 'unauthorized', 'missing or invalid session token');
    return deviceId;
  };
  const sessionDevice = (token: string): string | undefined => {
    const row = db.prepare('SELECT device_id FROM sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(token), now()) as
      | { device_id: string }
      | undefined;
    return row?.device_id;
  };

  app.get('/healthz', async () => ({ ok: true, protocol: 1 }));

  // Register (or refresh) a device's public bundle. deviceId is derived from its key, so it cannot be squatted.
  app.post('/v1/devices', async (req) => {
    limit(`register:${req.ip}`, 60);
    const signed = parse(SignedBundle, req.body);
    if (!verifyBundle(signed)) throw new HttpError(400, 'invalid_bundle', 'bundle signature or device id invalid');
    db.prepare(
      `INSERT INTO devices (id, signed_bundle, sign_pub, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET signed_bundle = excluded.signed_bundle`,
    ).run(signed.bundle.deviceId, JSON.stringify(signed), signed.bundle.signPub, now());
    return { deviceId: signed.bundle.deviceId };
  });

  app.post('/v1/auth/challenge', async (req) => {
    limit(`auth:${req.ip}`, 120);
    const { deviceId } = parse(ChallengeRequest, req.body);
    if (!signedBundleOf(deviceId)) throw new HttpError(404, 'unknown_device', 'device not registered');
    const challenge = randomBytes(32).toString('base64url');
    challenges.set(challenge, { deviceId, expiresAt: now() + CHALLENGE_TTL_MS });
    return { challenge };
  });

  app.post('/v1/auth/token', async (req) => {
    limit(`auth:${req.ip}`, 120);
    const { deviceId, challenge, sig } = parse(TokenRequest, req.body);
    const c = challenges.get(challenge);
    challenges.delete(challenge); // single use, success or not
    const signed = signedBundleOf(deviceId);
    if (!c || c.deviceId !== deviceId || c.expiresAt < now() || !signed) throw new HttpError(401, 'bad_challenge');
    if (!verifyObject({ t: 'agentmesh-auth-v1', challenge, deviceId }, sig, signed.bundle.signPub)) {
      throw new HttpError(401, 'bad_signature');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = now() + SESSION_TTL_MS;
    db.prepare('INSERT INTO sessions (token_hash, device_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), deviceId, expiresAt);
    return { token, expiresAt };
  });

  app.post('/v1/invites', async (req, reply) => {
    const owner = authed(req);
    limit(`invite:${owner}`, 20);
    const { pairId, redeemHash, expiresAt } = parse(CreateInviteRequest, req.body);
    const ttl = expiresAt - now();
    if (ttl < LIMITS.inviteTtlMinMs || ttl > LIMITS.inviteTtlMaxMs) {
      throw new HttpError(400, 'invalid_ttl', `invite TTL must be between ${LIMITS.inviteTtlMinMs / 1000}s and ${LIMITS.inviteTtlMaxMs / 60_000}m`);
    }
    const r = db
      .prepare(`INSERT OR IGNORE INTO invites (pair_id, owner, redeem_hash, expires_at, state, created_at) VALUES (?, ?, ?, ?, 'open', ?)`)
      .run(pairId, owner, redeemHash, expiresAt, now());
    if (r.changes !== 1) throw new HttpError(409, 'invite_exists');
    return reply.code(201).send({ pairId, expiresAt });
  });

  app.post('/v1/invites/redeem', async (req) => {
    const joiner = authed(req);
    limit(`redeem:${joiner}`, 10);
    limit(`redeem-ip:${req.ip}`, 120);
    const body = parse(RedeemInviteRequest, req.body);
    if (body.joiner.bundle.deviceId !== joiner) throw new HttpError(403, 'bundle_mismatch', 'joiner bundle must belong to the caller');
    if (!verifyBundle(body.joiner)) throw new HttpError(400, 'invalid_bundle');

    const inv = db.prepare('SELECT * FROM invites WHERE pair_id = ?').get(body.pairId) as
      | { owner: string; redeem_hash: string; expires_at: number; state: string; failures: number }
      | undefined;
    if (!inv) throw new HttpError(404, 'invite_not_found', 'invalid invite');
    if (inv.state === 'locked') throw new HttpError(423, 'invite_locked', 'invite locked after repeated failed attempts');
    if (inv.state !== 'open') throw new HttpError(409, 'invite_used', 'invite already redeemed');
    if (inv.expires_at <= now()) throw new HttpError(410, 'invite_expired', 'invite expired');
    if (!redeemHashMatches(body.redeemToken, inv.redeem_hash)) {
      db.prepare(
        `UPDATE invites SET failures = failures + 1, state = CASE WHEN failures + 1 >= ? THEN 'locked' ELSE state END WHERE pair_id = ?`,
      ).run(MAX_REDEEM_FAILURES, body.pairId);
      throw new HttpError(403, 'invite_invalid', 'invalid invite secret');
    }
    if (inv.owner === joiner) throw new HttpError(400, 'self_pair', 'cannot pair a device with itself');
    const inviter = signedBundleOf(inv.owner);
    if (!inviter) throw new HttpError(500, 'owner_missing');

    tx(() => {
      // Atomic single-use consume: only one redeemer can flip open -> redeemed.
      const consumed = db
        .prepare(`UPDATE invites SET state = 'redeemed' WHERE pair_id = ? AND state = 'open' AND expires_at > ?`)
        .run(body.pairId, now());
      if (consumed.changes !== 1) throw new HttpError(409, 'invite_used', 'invite already redeemed');
      try {
        db.prepare(`INSERT INTO pairs (id, inviter, joiner, state, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)`).run(
          body.pairId,
          inv.owner,
          joiner,
          now(),
          now(),
        );
      } catch (e) {
        if (String(e).includes('UNIQUE')) throw new HttpError(409, 'already_paired', 'these devices already have a pending or active pairing');
        throw e;
      }
      enqueue(
        inv.owner,
        { id: randomUUID(), kind: 'pair_request', pairId: body.pairId, joiner: body.joiner, mac: body.mac },
        body.pairId,
        now() + LIMITS.envelopeTtlMs,
      );
    });
    push(inv.owner);
    return { inviter };
  });

  app.post('/v1/pairs/decision', async (req) => {
    const caller = authed(req);
    limit(`decision:${caller}`, 60);
    const signed = parse(SignedDecision, req.body);
    const s = signed.statement;
    if (s.from !== caller) throw new HttpError(403, 'not_signer', 'decision must be signed by the caller');
    const pair = db.prepare('SELECT * FROM pairs WHERE id = ?').get(s.pairId) as PairRow | undefined;
    if (!pair || ![pair.inviter, pair.joiner].includes(caller)) throw new HttpError(404, 'pair_not_found');
    const peer = pair.inviter === caller ? pair.joiner : pair.inviter;
    if (s.to !== peer) throw new HttpError(403, 'wrong_peer');
    const me = signedBundleOf(caller);
    if (!me || !verifyObject(s, signed.sig, me.bundle.signPub)) throw new HttpError(400, 'bad_signature');

    const state = tx(() => {
      const col = pair.inviter === caller ? 'inviter_ok' : 'joiner_ok';
      let next = pair.state;
      if (s.decision === 'approve') {
        if (pair.state === 'active') return pair.state; // idempotent
        if (pair.state !== 'pending') throw new HttpError(409, 'pair_closed', `pair is ${pair.state}`);
        const other = col === 'inviter_ok' ? pair.joiner_ok : pair.inviter_ok;
        next = other ? 'active' : 'pending';
        db.prepare(`UPDATE pairs SET ${col} = 1, state = ?, updated_at = ? WHERE id = ?`).run(next, now(), pair.id);
      } else if (s.decision === 'reject') {
        if (pair.state === 'rejected') return pair.state;
        if (pair.state !== 'pending') throw new HttpError(409, 'pair_closed', `pair is ${pair.state}; use revoke`);
        next = 'rejected';
        db.prepare(`UPDATE pairs SET state = 'rejected', updated_at = ? WHERE id = ?`).run(now(), pair.id);
      } else {
        if (pair.state === 'revoked' || pair.state === 'rejected') return pair.state;
        next = 'revoked';
        db.prepare(`UPDATE pairs SET state = 'revoked', updated_at = ? WHERE id = ?`).run(now(), pair.id);
        // Undelivered traffic of a revoked pair is destroyed, in both directions.
        db.prepare(`DELETE FROM mailbox WHERE pair_id = ? AND kind = 'envelope'`).run(pair.id);
      }
      enqueue(peer, { id: randomUUID(), kind: 'pair_decision', decision: signed }, pair.id, now() + LIMITS.envelopeTtlMs);
      return next;
    });
    push(peer);
    return { state };
  });

  app.post('/v1/envelopes', async (req) => {
    const sender = authed(req);
    limit(`send:${sender}`, 600);
    const { envelope } = parse(SendEnvelopeRequest, req.body);
    if (envelope.from !== sender) throw new HttpError(403, 'not_sender', 'envelope sender must be the caller');
    const pair = db
      .prepare(`SELECT * FROM pairs WHERE id = ? AND state = 'active'`)
      .get(envelope.pairId) as PairRow | undefined;
    const members = pair ? [pair.inviter, pair.joiner] : [];
    if (!pair || !members.includes(sender) || !members.includes(envelope.to)) {
      throw new HttpError(403, 'not_paired', 'no active pairing between sender and recipient');
    }
    const t = now();
    if (envelope.expiresAt <= t || envelope.expiresAt > t + LIMITS.envelopeTtlMs + LIMITS.clockSkewMs) {
      throw new HttpError(400, 'invalid_expiry');
    }
    const queued = db.prepare('SELECT count(*) AS n FROM mailbox WHERE recipient = ?').get(envelope.to) as { n: number };
    if (queued.n >= LIMITS.mailboxMaxItems) throw new HttpError(429, 'mailbox_full', 'recipient mailbox full, retry later');
    const fresh = enqueue(envelope.to, { id: envelope.id, kind: 'envelope', envelope }, pair.id, envelope.expiresAt);
    if (fresh) push(envelope.to);
    return { status: fresh ? 'queued' : 'duplicate' };
  });

  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  app.get('/v1/ws', { websocket: true }, (socket) => {
    let conn: Conn | undefined;
    // Token goes in the first frame, never in the URL.
    const authTimer = setTimeout(() => socket.close(4401, 'auth timeout'), 5_000);
    socket.on('message', (raw) => {
      let frame: z.infer<typeof ClientFrame>;
      try {
        frame = ClientFrame.parse(JSON.parse(raw.toString()));
      } catch {
        socket.close(4400, 'invalid frame');
        return;
      }
      if (!conn) {
        const deviceId = frame.t === 'auth' ? sessionDevice(frame.token) : undefined;
        if (!deviceId) {
          socket.close(4401, 'unauthorized');
          return;
        }
        clearTimeout(authTimer);
        conn = { deviceId, socket, cursor: 0 };
        conns.add(conn);
        send(socket, { t: 'ready' });
        flush(conn);
        return;
      }
      if (frame.t === 'ack') db.prepare('DELETE FROM mailbox WHERE id = ? AND recipient = ?').run(frame.id, conn.deviceId);
    });
    socket.on('close', () => {
      clearTimeout(authTimer);
      if (conn) conns.delete(conn);
    });
  });

  const ping = setInterval(() => {
    for (const c of conns) send(c.socket, { t: 'ping' });
  }, opts.pingMs ?? 15_000);
  const purge = setInterval(() => {
    const t = now();
    db.prepare('DELETE FROM mailbox WHERE expires_at <= ?').run(t);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(t);
    db.prepare(`DELETE FROM invites WHERE state <> 'redeemed' AND expires_at <= ?`).run(t - 24 * 60 * 60_000);
    for (const [k, v] of challenges) if (v.expiresAt <= t) challenges.delete(k);
    for (const [k, v] of windows) if (v.reset <= t) windows.delete(k);
  }, 60_000);

  app.addHook('onClose', async () => {
    clearInterval(ping);
    clearInterval(purge);
    for (const c of conns) c.socket.terminate();
    db.close();
  });

  return app;
}
