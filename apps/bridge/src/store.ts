// Durable bridge state: peers (pinned keys + approval state), messages, outbox, audit events.
// ponytail: plaintext of local messages is protected by 0600 file perms only; at-rest DB encryption is planned.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import type { SignedBundle } from '@wokitoki/protocol';

export type PeerState = 'pending' | 'active' | 'rejected' | 'revoked';
export type MessageState = 'queued' | 'relayed' | 'delivered' | 'failed' | 'received';

export interface PeerRow {
  device_id: string;
  pair_id: string;
  role: 'inviter' | 'joiner';
  name: string;
  signed_bundle: string;
  fingerprint: string;
  sas: string;
  state: PeerState;
  local_ok: number;
  remote_ok: number;
  send_seq: number;
  recv_seq: number;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  peer_id: string;
  pair_id: string;
  direction: 'in' | 'out';
  text: string;
  reply_to: string | null;
  state: MessageState;
  error: string | null;
  read_at: number | null;
  /** When the sender wrote it; null for rows from before 0.5 (use created_at). */
  sent_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface OutboxRow {
  rowid: number;
  peer_id: string;
  kind: 'envelope' | 'decision';
  message_id: string | null;
  body: string;
  attempts: number;
  next_at: number;
}

export interface EventRow {
  seq: number;
  at: number;
  type: string;
  peer_id: string | null;
  detail: string | null;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS invites (
  pair_id TEXT PRIMARY KEY, secret TEXT, expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','used','failed')), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS peers (
  device_id TEXT PRIMARY KEY, pair_id TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK (role IN ('inviter','joiner')),
  name TEXT NOT NULL, signed_bundle TEXT NOT NULL, fingerprint TEXT NOT NULL, sas TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','active','rejected','revoked')),
  local_ok INTEGER NOT NULL DEFAULT 0, remote_ok INTEGER NOT NULL DEFAULT 0,
  send_seq INTEGER NOT NULL DEFAULT 0, recv_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, peer_id TEXT NOT NULL, pair_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')), text TEXT NOT NULL, reply_to TEXT,
  state TEXT NOT NULL, error TEXT, read_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_peer ON messages (peer_id, created_at);
CREATE TABLE IF NOT EXISTS outbox (
  rowid INTEGER PRIMARY KEY AUTOINCREMENT, peer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('envelope','decision')), message_id TEXT, body TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, peer_id TEXT, detail TEXT);
`;

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 5_000 }); // wait on locks instead of failing (concurrent starts)
    chmodSync(path, 0o600);
    this.db.exec(SCHEMA);
    try {
      this.db.exec('ALTER TABLE messages ADD COLUMN sent_at INTEGER'); // added in 0.5
    } catch (e) {
      if (!/duplicate column/.test(String(e))) throw e;
    }
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // --- invites
  addInvite(pairId: string, secret: string, expiresAt: number) {
    this.db
      .prepare(`INSERT INTO invites (pair_id, secret, expires_at, state, created_at) VALUES (?, ?, ?, 'open', ?)`)
      .run(pairId, secret, expiresAt, Date.now());
  }
  getInvite(pairId: string) {
    return this.db.prepare('SELECT * FROM invites WHERE pair_id = ?').get(pairId) as
      | { pair_id: string; secret: string | null; expires_at: number; state: string }
      | undefined;
  }
  hasOpenInvite(now: number): boolean {
    return !!this.db.prepare(`SELECT 1 FROM invites WHERE state = 'open' AND expires_at > ? LIMIT 1`).get(now);
  }
  closeInvite(pairId: string, state: 'used' | 'failed') {
    // The secret is useless after one redemption; don't keep it around.
    this.db.prepare('UPDATE invites SET state = ?, secret = NULL WHERE pair_id = ?').run(state, pairId);
  }

  // --- peers
  getPeer(deviceId: string) {
    return this.db.prepare('SELECT * FROM peers WHERE device_id = ?').get(deviceId) as PeerRow | undefined;
  }
  peerByPair(pairId: string) {
    return this.db.prepare('SELECT * FROM peers WHERE pair_id = ?').get(pairId) as PeerRow | undefined;
  }
  listPeers() {
    return this.db.prepare('SELECT * FROM peers ORDER BY created_at').all() as unknown as PeerRow[];
  }
  /** Insert a pending peer; replaces only a previously closed (rejected/revoked) pairing with that device. */
  putPendingPeer(p: { deviceId: string; pairId: string; role: 'inviter' | 'joiner'; signed: SignedBundle; fingerprint: string; sas: string }) {
    const t = Date.now();
    const r = this.db
      .prepare(
        `INSERT INTO peers (device_id, pair_id, role, name, signed_bundle, fingerprint, sas, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET pair_id = excluded.pair_id, role = excluded.role, name = excluded.name,
           signed_bundle = excluded.signed_bundle, fingerprint = excluded.fingerprint, sas = excluded.sas, state = 'pending',
           local_ok = 0, remote_ok = 0, send_seq = 0, recv_seq = 0, created_at = excluded.created_at, updated_at = excluded.updated_at
         WHERE peers.state IN ('rejected','revoked')`,
      )
      .run(p.deviceId, p.pairId, p.role, p.signed.bundle.name, JSON.stringify(p.signed), p.fingerprint, p.sas, t, t);
    return r.changes === 1;
  }
  updatePeer(deviceId: string, fields: Partial<Pick<PeerRow, 'state' | 'local_ok' | 'remote_ok' | 'send_seq' | 'recv_seq'>>) {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    const set = keys.map((k) => `${k} = ?`).join(', ');
    this.db
      .prepare(`UPDATE peers SET ${set}, updated_at = ? WHERE device_id = ?`)
      .run(...keys.map((k) => fields[k] as string | number), Date.now(), deviceId);
  }

  // --- messages
  addMessage(m: Omit<MessageRow, 'created_at' | 'updated_at' | 'error' | 'read_at' | 'sent_at'> & { sent_at?: number }) {
    const t = Date.now();
    this.db
      .prepare(
        `INSERT INTO messages (id, peer_id, pair_id, direction, text, reply_to, state, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(m.id, m.peer_id, m.pair_id, m.direction, m.text, m.reply_to, m.state, m.sent_at ?? t, t, t);
  }
  countUnread(peerId: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE peer_id = ? AND direction = 'in' AND read_at IS NULL`).get(peerId) as { n: number }).n;
  }
  peerActivity(peerId: string): { queued: number; lastMessageAt: number | null } {
    const queued = (this.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE peer_id = ?').get(peerId) as { n: number }).n;
    const last = (this.db.prepare('SELECT MAX(created_at) AS t FROM messages WHERE peer_id = ?').get(peerId) as { t: number | null }).t;
    return { queued, lastMessageAt: last };
  }
  getMessage(id: string) {
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
  }
  /** Moves an outgoing message forward only (queued -> relayed -> delivered); never downgrades. */
  advanceMessage(id: string, peerId: string, state: 'relayed' | 'delivered') {
    const from = state === 'relayed' ? `('queued')` : `('queued','relayed')`;
    this.db
      .prepare(`UPDATE messages SET state = ?, updated_at = ? WHERE id = ? AND peer_id = ? AND direction = 'out' AND state IN ${from}`)
      .run(state, Date.now(), id, peerId);
  }
  failMessage(id: string, error: string) {
    this.db
      .prepare(`UPDATE messages SET state = 'failed', error = ?, updated_at = ? WHERE id = ? AND state IN ('queued','relayed')`)
      .run(error, Date.now(), id);
  }
  listMessages(opts: { peerId?: string; limit?: number; unreadOnly?: boolean } = {}) {
    const where = [opts.peerId ? 'peer_id = ?' : '', opts.unreadOnly ? `direction = 'in' AND read_at IS NULL` : ''].filter(Boolean);
    const sql = `SELECT * FROM messages ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    const params = [...(opts.peerId ? [opts.peerId] : []), opts.limit ?? 100];
    return (this.db.prepare(sql).all(...params) as unknown as MessageRow[]).reverse();
  }
  markRead(ids: string[]) {
    const stmt = this.db.prepare(`UPDATE messages SET read_at = ? WHERE id = ? AND direction = 'in' AND read_at IS NULL`);
    const t = Date.now();
    return ids.reduce((n, id) => n + Number(stmt.run(t, id).changes), 0);
  }

  // --- outbox
  addOutbox(peerId: string, kind: 'envelope' | 'decision', body: unknown, messageId: string | null = null) {
    this.db
      .prepare('INSERT INTO outbox (peer_id, kind, message_id, body, next_at) VALUES (?, ?, ?, ?, ?)')
      .run(peerId, kind, messageId, JSON.stringify(body), Date.now());
  }
  listOutbox() {
    return this.db.prepare('SELECT * FROM outbox ORDER BY rowid').all() as unknown as OutboxRow[];
  }
  deleteOutbox(rowid: number) {
    this.db.prepare('DELETE FROM outbox WHERE rowid = ?').run(rowid);
  }
  retryOutbox(rowid: number, attempts: number, nextAt: number) {
    this.db.prepare('UPDATE outbox SET attempts = ?, next_at = ? WHERE rowid = ?').run(attempts, nextAt, rowid);
  }
  resetOutboxBackoff(peerId?: string) {
    if (peerId) this.db.prepare('UPDATE outbox SET next_at = 0 WHERE peer_id = ?').run(peerId);
    else this.db.prepare('UPDATE outbox SET next_at = 0').run();
  }
  dropQueuedEnvelopes(peerId: string) {
    this.db.prepare(`DELETE FROM outbox WHERE peer_id = ? AND kind = 'envelope'`).run(peerId);
  }
  /** Fail every outgoing message to a peer that was not confirmed delivered. */
  failUnconfirmed(peerId: string, error: string) {
    this.db
      .prepare(
        `UPDATE messages SET state = 'failed', error = ?, updated_at = ? WHERE peer_id = ? AND direction = 'out' AND state IN ('queued','relayed')`,
      )
      .run(error, Date.now(), peerId);
  }

  // --- audit events (metadata only, never message plaintext or secrets)
  audit(type: string, peerId: string | null = null, detail: Record<string, unknown> | null = null) {
    this.db
      .prepare('INSERT INTO events (at, type, peer_id, detail) VALUES (?, ?, ?, ?)')
      .run(Date.now(), type, peerId, detail ? JSON.stringify(detail) : null);
  }
  listEvents(limit = 50) {
    return (this.db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT ?').all(limit) as unknown as EventRow[]).reverse();
  }

  close() {
    this.db.close();
  }
}
