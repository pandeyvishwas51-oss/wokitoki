// AgentMesh Bridge: owns the private identity, keeps an outbound relay connection,
// enforces local pairing state, encrypts/decrypts envelopes and runs the durable outbox.
// Delivery semantics: at-least-once from relay; receiver is idempotent via per-pair
// strictly increasing sequence numbers (seq <= last seen is dropped as duplicate/replay).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  type Decision,
  type DecisionStatement,
  type Envelope,
  type EnvelopeHeader,
  LIMITS,
  type MailboxItem,
  MESSAGE_CONTENT_TYPE,
  Payload,
  PROTOCOL_VERSION,
  ServerFrame,
  SignedBundle,
  type Bundle,
  type SignedDecision,
} from '@agentmesh/protocol';
import {
  createInvite,
  fingerprint,
  formatFingerprint,
  type Identity,
  inviteKeys,
  joinMac,
  openEnvelope,
  parseInvite,
  redeemHash,
  sas,
  sealEnvelope,
  type SessionKeys,
  sessionKeys,
  signObject,
  verifyBundle,
  verifyJoinMac,
  verifyObject,
} from '@agentmesh/crypto';
import { type Config, homePaths, loadHome } from './home.ts';
import { type MessageRow, type PeerRow, Store } from './store.ts';

export class BridgeError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** status 0 = relay unreachable. */
export class RelayError extends BridgeError {}

// Relay answers that retrying the same request can never fix.
const PERMANENT = new Set([400, 403, 404, 409, 410, 413, 423]);
const RECONNECT_MIN_MS = 250;

export interface BridgeOptions {
  reconnectMaxMs?: number;
  flushIntervalMs?: number;
  log?: (line: string) => void;
}

export interface PeerView {
  deviceId: string;
  pairId: string;
  name: string;
  fingerprint: string;
  fingerprintFull: string;
  verifyCode: string;
  state: PeerRow['state'];
  localApproved: boolean;
  remoteApproved: boolean;
  role: PeerRow['role'];
  createdAt: number;
  updatedAt: number;
}

export interface MessageView {
  id: string;
  peer: string;
  peerName: string;
  direction: 'in' | 'out';
  text: string;
  replyTo: string | null;
  state: MessageRow['state'];
  error: string | null;
  read: boolean;
  createdAt: number;
}

export class Bridge {
  readonly config: Config;
  readonly store: Store;
  readonly me: Bundle;
  readonly fp: string;
  connected = false;

  private readonly identity: Identity;
  private readonly opts: BridgeOptions;
  private readonly keys = new Map<string, SessionKeys>();
  private stopped = false;
  private ws?: WebSocket;
  private token?: string;
  private tokenPromise?: Promise<string>;
  private flushing?: Promise<void>;
  private flushAgain = false;
  private flushTimer?: NodeJS.Timeout;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(home: string, opts: BridgeOptions = {}) {
    const { config, identity } = loadHome(home);
    this.config = config;
    this.identity = identity;
    this.me = identity.signed.bundle;
    this.fp = fingerprint(this.me);
    this.opts = opts;
    this.store = new Store(homePaths(home).db);
  }

  start(): void {
    this.loop = this.connectLoop();
    this.flushTimer = setInterval(() => void this.flush(), this.opts.flushIntervalMs ?? 1_000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.flushTimer);
    this.ws?.close();
    this.wake?.();
    await this.loop;
    await this.flushing;
    this.store.close();
  }

  private log(line: string) {
    (this.opts.log ?? ((l) => console.error(`[agentmeshd ${new Date().toISOString()}] ${l}`)))(line);
  }

  // ------------------------------------------------------------------ views

  identityView() {
    return {
      deviceId: this.me.deviceId,
      name: this.me.name,
      fingerprint: formatFingerprint(this.fp),
      fingerprintFull: this.fp,
      relayUrl: this.config.relayUrl,
    };
  }

  status() {
    const peers = this.store.listPeers();
    const count = (s: string) => peers.filter((p) => p.state === s).length;
    return {
      ...this.identityView(),
      connected: this.connected,
      outbox: this.store.listOutbox().length,
      peers: { pending: count('pending'), active: count('active'), rejected: count('rejected'), revoked: count('revoked') },
    };
  }

  peerView(p: PeerRow): PeerView {
    return {
      deviceId: p.device_id,
      pairId: p.pair_id,
      name: p.name,
      fingerprint: formatFingerprint(p.fingerprint),
      fingerprintFull: p.fingerprint,
      verifyCode: p.sas,
      state: p.state,
      localApproved: p.local_ok === 1,
      remoteApproved: p.remote_ok === 1,
      role: p.role,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    };
  }

  listPeers(state?: PeerRow['state']): PeerView[] {
    return this.store
      .listPeers()
      .filter((p) => !state || p.state === state)
      .map((p) => this.peerView(p));
  }

  listMessages(peerRef?: string, limit?: number, unreadOnly = false): MessageView[] {
    const names = new Map(this.store.listPeers().map((p) => [p.device_id, p.name]));
    const peerId = peerRef ? this.resolvePeer(peerRef).device_id : undefined;
    return this.store.listMessages({ peerId, limit, unreadOnly }).map((m) => ({
      id: m.id,
      peer: m.peer_id,
      peerName: names.get(m.peer_id) ?? m.peer_id,
      direction: m.direction,
      text: m.text,
      replyTo: m.reply_to,
      state: m.state,
      error: m.error,
      read: m.direction === 'out' || m.read_at !== null,
      createdAt: m.created_at,
    }));
  }

  markRead(ids: string[]): number {
    return this.store.markRead(ids);
  }

  listEvents(limit?: number) {
    return this.store.listEvents(limit).map((e) => ({ ...e, detail: e.detail ? (JSON.parse(e.detail) as unknown) : null }));
  }

  /** Accepts device id, pair id, a >=6 char prefix of either, or an exact (case-insensitive) display name. */
  resolvePeer(ref: string): PeerRow {
    const peers = this.store.listPeers();
    const exact = peers.filter((p) => p.device_id === ref || p.pair_id === ref);
    if (exact.length === 1 && exact[0]) return exact[0];
    const r = ref.toLowerCase();
    const matches = peers.filter(
      (p) => (r.length >= 6 && (p.device_id.startsWith(r) || p.pair_id.startsWith(r))) || p.name.toLowerCase() === r,
    );
    if (matches.length === 0) throw new BridgeError(404, 'unknown_peer', `no peer matches "${ref}"`);
    if (matches.length > 1 || !matches[0]) {
      throw new BridgeError(409, 'ambiguous_peer', `"${ref}" matches ${matches.length} peers; use the device id (${matches.map((m) => m.device_id).join(', ')})`);
    }
    return matches[0];
  }

  // ---------------------------------------------------------------- pairing

  async createInvite(ttlMs: number = LIMITS.inviteTtlDefaultMs) {
    if (!Number.isInteger(ttlMs) || ttlMs < LIMITS.inviteTtlMinMs || ttlMs > LIMITS.inviteTtlMaxMs) {
      throw new BridgeError(400, 'invalid_ttl', `invite expiry must be between ${LIMITS.inviteTtlMinMs / 1000}s and ${LIMITS.inviteTtlMaxMs / 60_000}m`);
    }
    const inv = createInvite(this.fp);
    const expiresAt = Date.now() + ttlMs;
    await this.api('/v1/invites', { pairId: inv.pairId, redeemHash: redeemHash(inviteKeys(inv.secret).redeemToken), expiresAt });
    this.store.addInvite(inv.pairId, inv.secret, expiresAt);
    this.store.audit('invite_created', null, { pairId: inv.pairId, expiresAt });
    return { token: inv.token, pairId: inv.pairId, expiresAt };
  }

  async joinInvite(token: string): Promise<PeerView> {
    let inv: ReturnType<typeof parseInvite>;
    try {
      inv = parseInvite(token);
    } catch (e) {
      throw new BridgeError(400, 'invalid_invite', (e as Error).message);
    }
    if (inv.inviterFp === this.fp) throw new BridgeError(400, 'self_pair', 'this invite was created by this device');
    const { redeemToken, macKey } = inviteKeys(inv.secret);
    const res = await this.api<{ inviter: unknown }>('/v1/invites/redeem', {
      pairId: inv.pairId,
      redeemToken,
      joiner: this.identity.signed,
      mac: joinMac(macKey, inv.pairId, this.identity.signed),
    });
    // The invite commits to the inviter's fingerprint: a relay cannot substitute another key.
    const parsed = SignedBundle.safeParse(res.inviter);
    if (!parsed.success || !verifyBundle(parsed.data) || fingerprint(parsed.data.bundle) !== inv.inviterFp) {
      const claimed = parsed.success ? parsed.data.bundle.deviceId : null;
      this.store.audit('security.inviter_mismatch', claimed, { pairId: inv.pairId });
      if (claimed) this.enqueueDecision(inv.pairId, claimed, 'reject');
      throw new BridgeError(502, 'inviter_mismatch', 'relay returned an inviter identity that does not match the invite; pairing aborted');
    }
    const inviter = parsed.data;
    const peerFp = fingerprint(inviter.bundle);
    const ok = this.store.putPendingPeer({
      deviceId: inviter.bundle.deviceId,
      pairId: inv.pairId,
      role: 'joiner',
      signed: inviter,
      fingerprint: peerFp,
      sas: sas(inv.pairId, peerFp, this.fp),
    });
    if (!ok) throw new BridgeError(409, 'already_paired', 'a pending or active pairing with this device already exists');
    this.store.audit('pair_joined', inviter.bundle.deviceId, { pairId: inv.pairId });
    return this.peerView(this.mustPeer(inviter.bundle.deviceId));
  }

  /** approve / reject a pending pairing, or revoke a pending/active one. Applied locally at once, then sent to the relay via the outbox. */
  decide(ref: string, decision: Decision): PeerView {
    const peer = this.resolvePeer(ref);
    return this.store.tx(() => {
      if (decision === 'approve') {
        if (peer.state !== 'pending') throw new BridgeError(409, 'not_pending', `pairing with ${peer.name} is ${peer.state}`);
        if (!peer.local_ok) {
          const active = peer.remote_ok === 1;
          this.store.updatePeer(peer.device_id, active ? { local_ok: 1, state: 'active' } : { local_ok: 1 });
          this.enqueueDecision(peer.pair_id, peer.device_id, 'approve');
          this.store.audit(active ? 'pair_active' : 'pair_local_approved', peer.device_id, { pairId: peer.pair_id });
        }
      } else if (decision === 'reject') {
        if (peer.state !== 'pending') throw new BridgeError(409, 'not_pending', `pairing with ${peer.name} is ${peer.state}; use revoke`);
        this.closePeer(peer, 'rejected');
        this.enqueueDecision(peer.pair_id, peer.device_id, 'reject');
        this.store.audit('pair_rejected', peer.device_id, { pairId: peer.pair_id });
      } else {
        if (peer.state !== 'pending' && peer.state !== 'active') {
          throw new BridgeError(409, 'already_closed', `pairing with ${peer.name} is already ${peer.state}`);
        }
        this.closePeer(peer, 'revoked');
        this.enqueueDecision(peer.pair_id, peer.device_id, 'revoke');
        this.store.audit('pair_revoked', peer.device_id, { pairId: peer.pair_id });
      }
      return this.peerView(this.mustPeer(peer.device_id));
    });
  }

  // -------------------------------------------------------------- messaging

  send(ref: string, text: string, replyTo?: string): MessageView {
    const peer = this.resolvePeer(ref);
    if (peer.state !== 'active') {
      const hint = peer.state === 'pending' ? ' (both sides must approve first)' : '';
      throw new BridgeError(409, 'peer_not_active', `cannot send: pairing with ${peer.name} is ${peer.state}${hint}`);
    }
    const payload = Payload.safeParse({ type: 'text', text, ...(replyTo ? { replyTo } : {}) });
    if (!payload.success) throw new BridgeError(400, 'invalid_message', z.prettifyError(payload.error));
    const id = randomUUID();
    this.store.tx(() => {
      this.store.addMessage({ id, peer_id: peer.device_id, pair_id: peer.pair_id, direction: 'out', text, reply_to: replyTo ?? null, state: 'queued' });
      this.enqueueEnvelope(peer.device_id, payload.data, id);
      this.store.audit('message_sent', peer.device_id, { id });
    });
    return this.listMessages(peer.device_id).find((m) => m.id === id)!;
  }

  // ------------------------------------------------------- inbound handling

  /** Returns true when the item is fully handled (or permanently rejected) and may be acked. */
  handleItem(item: MailboxItem): boolean {
    try {
      if (item.kind === 'pair_request') this.onPairRequest(item);
      else if (item.kind === 'pair_decision') this.onDecision(item.decision);
      else this.onEnvelope(item.envelope);
      return true;
    } catch (e) {
      this.log(`failed to process ${item.kind} ${item.id}: ${(e as Error).message}`);
      return false;
    }
  }

  private onPairRequest(item: Extract<MailboxItem, { kind: 'pair_request' }>) {
    const { pairId, joiner, mac } = item;
    const joinerId = joiner.bundle.deviceId;
    const inv = this.store.getInvite(pairId);
    if (!inv || inv.state !== 'open' || !inv.secret) {
      this.store.audit('pair_request_unexpected', joinerId, { pairId });
      return;
    }
    // MAC key never left the two endpoints: a relay-forged or substituted joiner fails here.
    if (!verifyBundle(joiner) || !verifyJoinMac(inviteKeys(inv.secret).macKey, pairId, joiner, mac)) {
      this.store.tx(() => {
        this.store.closeInvite(pairId, 'failed');
        this.store.audit('security.pair_request_forged', joinerId, { pairId });
        this.enqueueDecision(pairId, joinerId, 'reject');
      });
      return;
    }
    const peerFp = fingerprint(joiner.bundle);
    this.store.tx(() => {
      const ok = this.store.putPendingPeer({
        deviceId: joinerId,
        pairId,
        role: 'inviter',
        signed: joiner,
        fingerprint: peerFp,
        sas: sas(pairId, this.fp, peerFp),
      });
      this.store.closeInvite(pairId, 'used');
      this.store.audit(ok ? 'pair_request_received' : 'pair_request_duplicate_peer', joinerId, { pairId });
      // A live pairing with this device already exists locally: release the new relay-side pair.
      if (!ok) this.enqueueDecision(pairId, joinerId, 'reject');
    });
  }

  private onDecision(signed: SignedDecision) {
    const s = signed.statement;
    const peer = this.store.peerByPair(s.pairId);
    if (s.to !== this.me.deviceId || !peer || peer.device_id !== s.from) {
      this.store.audit('decision_unexpected', s.from, { pairId: s.pairId, decision: s.decision });
      return;
    }
    const bundle = (JSON.parse(peer.signed_bundle) as SignedBundle).bundle;
    if (!verifyObject(s, signed.sig, bundle.signPub)) {
      this.store.audit('security.decision_forged', s.from, { pairId: s.pairId, decision: s.decision });
      return;
    }
    this.store.tx(() => {
      if (s.decision === 'approve' && peer.state === 'pending') {
        const active = peer.local_ok === 1;
        this.store.updatePeer(peer.device_id, active ? { remote_ok: 1, state: 'active' } : { remote_ok: 1 });
        this.store.audit(active ? 'pair_active' : 'pair_remote_approved', peer.device_id, { pairId: s.pairId });
      } else if (s.decision === 'reject' && peer.state === 'pending') {
        this.closePeer(peer, 'rejected');
        this.store.audit('pair_rejected_by_peer', peer.device_id, { pairId: s.pairId });
      } else if (s.decision === 'revoke' && (peer.state === 'pending' || peer.state === 'active')) {
        this.closePeer(peer, 'revoked');
        this.store.audit('pair_revoked_by_peer', peer.device_id, { pairId: s.pairId });
      }
    });
  }

  private onEnvelope(env: Envelope) {
    const peer = this.store.getPeer(env.from);
    const meta = { id: env.id, seq: env.seq, pairId: env.pairId };
    if (env.to !== this.me.deviceId || !peer || peer.state !== 'active' || env.pairId !== peer.pair_id) {
      this.store.audit('envelope_dropped_unauthorized', env.from, meta);
      return;
    }
    if (env.expiresAt + LIMITS.clockSkewMs < Date.now()) {
      this.store.audit('envelope_dropped_expired', env.from, meta);
      return;
    }
    if (env.seq <= peer.recv_seq) {
      this.store.audit('envelope_dropped_duplicate', env.from, meta);
      return;
    }
    let payload: Payload;
    try {
      payload = Payload.parse(openEnvelope(env, this.keysFor(peer).rx));
    } catch {
      // Authentication failure (tampered/forged/wrong key) or invalid plaintext: fail closed.
      this.store.audit('security.envelope_rejected', env.from, meta);
      return;
    }
    this.store.tx(() => {
      this.store.updatePeer(peer.device_id, { recv_seq: env.seq });
      if (payload.type === 'receipt') {
        this.store.advanceMessage(payload.of, peer.device_id, 'delivered');
      } else if (this.store.getMessage(env.id)) {
        this.store.audit('envelope_dropped_duplicate', env.from, meta);
      } else {
        this.store.addMessage({
          id: env.id,
          peer_id: peer.device_id,
          pair_id: peer.pair_id,
          direction: 'in',
          text: payload.text,
          reply_to: payload.replyTo ?? null,
          state: 'received',
        });
        this.enqueueEnvelope(peer.device_id, { type: 'receipt', of: env.id });
        this.store.audit('message_received', peer.device_id, { id: env.id });
      }
    });
  }

  // ---------------------------------------------------------------- outbox

  private mustPeer(deviceId: string): PeerRow {
    const p = this.store.getPeer(deviceId);
    if (!p) throw new BridgeError(404, 'unknown_peer', deviceId);
    return p;
  }

  private keysFor(peer: PeerRow): SessionKeys {
    let k = this.keys.get(peer.pair_id);
    if (!k) {
      const bundle = (JSON.parse(peer.signed_bundle) as SignedBundle).bundle;
      k = sessionKeys(this.me, this.identity.kxSk, bundle, peer.pair_id);
      this.keys.set(peer.pair_id, k);
    }
    return k;
  }

  /** Must run inside a store transaction: allocates the next per-pair sequence number. */
  private enqueueEnvelope(peerId: string, payload: Payload, id: string = randomUUID()) {
    const peer = this.mustPeer(peerId);
    const seq = peer.send_seq + 1;
    this.store.updatePeer(peerId, { send_seq: seq });
    const now = Date.now();
    const header: EnvelopeHeader = {
      v: PROTOCOL_VERSION,
      id,
      pairId: peer.pair_id,
      from: this.me.deviceId,
      to: peerId,
      seq,
      createdAt: now,
      expiresAt: now + LIMITS.envelopeTtlMs,
      contentType: MESSAGE_CONTENT_TYPE,
    };
    this.store.addOutbox(peerId, 'envelope', sealEnvelope(header, payload, this.keysFor(peer).tx), payload.type === 'text' ? id : null);
    this.kick();
  }

  private enqueueDecision(pairId: string, to: string, decision: Decision) {
    const statement: DecisionStatement = { t: 'pair-decision', decision, pairId, from: this.me.deviceId, to, ts: Date.now() };
    this.store.addOutbox(to, 'decision', { statement, sig: signObject(statement, this.identity.signSk) });
    this.kick();
  }

  /** Close a pairing deterministically: queued envelopes destroyed, unconfirmed messages failed, keys forgotten. */
  private closePeer(peer: PeerRow, state: 'rejected' | 'revoked') {
    this.store.updatePeer(peer.device_id, { state });
    this.store.dropQueuedEnvelopes(peer.device_id);
    this.store.failUnconfirmed(peer.device_id, `${state}: delivery not confirmed`);
    this.keys.delete(peer.pair_id);
  }

  private kick() {
    setImmediate(() => void this.flush());
  }

  flush(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      try {
        do {
          this.flushAgain = false;
          await this.flushOnce();
        } while (this.flushAgain && !this.stopped);
      } finally {
        this.flushing = undefined;
      }
    })();
    return this.flushing;
  }

  // Per peer, rows go strictly in order: a row waiting on backoff blocks later rows to that peer.
  private async flushOnce() {
    const blocked = new Set<string>();
    for (const row of this.store.listOutbox()) {
      if (this.stopped) return;
      if (blocked.has(row.peer_id)) continue;
      if (row.next_at > Date.now()) {
        blocked.add(row.peer_id);
        continue;
      }
      try {
        if (row.kind === 'envelope') await this.api('/v1/envelopes', { envelope: JSON.parse(row.body) as unknown });
        else await this.api('/v1/pairs/decision', JSON.parse(row.body) as unknown);
        this.store.deleteOutbox(row.rowid);
        if (row.message_id) this.store.advanceMessage(row.message_id, row.peer_id, 'relayed');
      } catch (e) {
        const err = e instanceof BridgeError ? e : new RelayError(0, 'error', String(e));
        if (PERMANENT.has(err.status)) {
          this.store.deleteOutbox(row.rowid);
          if (row.message_id) this.store.failMessage(row.message_id, `${err.code}: ${err.message}`);
          this.store.audit('outbox_rejected', row.peer_id, { kind: row.kind, status: err.status, code: err.code });
        } else {
          const attempts = row.attempts + 1;
          const backoff = Math.min(30_000, 500 * 2 ** Math.min(attempts, 6)) * (0.5 + Math.random());
          this.store.retryOutbox(row.rowid, attempts, Date.now() + backoff);
          blocked.add(row.peer_id);
          if (err.status === 0) return; // relay unreachable: the reconnect loop will kick us
        }
      }
    }
  }

  // ------------------------------------------------------------- relay I/O

  private async api<T = unknown>(path: string, body: unknown, auth = true): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (auth) headers.authorization = `Bearer ${await this.getToken()}`;
      let res: Response;
      try {
        res = await fetch(this.config.relayUrl.replace(/\/$/, '') + path, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (e) {
        throw new RelayError(0, 'relay_unreachable', `relay unreachable (${this.config.relayUrl}): ${(e as Error).message}`);
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (res.status === 401 && auth && attempt === 0) {
        this.token = undefined;
        continue;
      }
      if (!res.ok) throw new RelayError(res.status, data.error ?? `http_${res.status}`, data.message ?? `relay returned ${res.status}`);
      return data as T;
    }
  }

  private getToken(): Promise<string> {
    if (this.token) return Promise.resolve(this.token);
    this.tokenPromise ??= (async () => {
      try {
        const deviceId = this.me.deviceId;
        await this.api('/v1/devices', this.identity.signed, false);
        const { challenge } = await this.api<{ challenge: string }>('/v1/auth/challenge', { deviceId }, false);
        const sig = signObject({ t: 'agentmesh-auth-v1', challenge, deviceId }, this.identity.signSk);
        const { token } = await this.api<{ token: string }>('/v1/auth/token', { deviceId, challenge, sig }, false);
        this.token = token;
        return token;
      } finally {
        this.tokenPromise = undefined;
      }
    })();
    return this.tokenPromise;
  }

  private async connectLoop() {
    let delay = RECONNECT_MIN_MS;
    while (!this.stopped) {
      let wasReady = false;
      try {
        wasReady = await this.runSocket(await this.getToken());
      } catch (e) {
        this.log(`relay connect failed: ${(e as Error).message}`);
      }
      if (this.stopped) break;
      if (wasReady) delay = RECONNECT_MIN_MS;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delay * (0.5 + Math.random()));
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      delay = Math.min(delay * 2, this.opts.reconnectMaxMs ?? 5_000);
    }
  }

  /** Resolves when the socket closes; true if it reached the authenticated `ready` state. */
  private runSocket(token: string): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.config.relayUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/v1/ws');
      this.ws = ws;
      let ready = false;
      let watchdog: NodeJS.Timeout | undefined;
      // Relay pings every 15s; silence means a dead path (sleep, NAT timeout).
      const kick = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => ws.close(), 45_000);
      };
      ws.onopen = () => {
        ws.send(JSON.stringify({ t: 'auth', token })); // token in first frame, never in the URL
        kick();
      };
      ws.onmessage = (ev) => {
        kick();
        let raw: unknown;
        try {
          raw = JSON.parse(String(ev.data));
        } catch {
          raw = undefined;
        }
        const frame = ServerFrame.safeParse(raw);
        if (!frame.success) {
          // Ack malformed items so they cannot wedge the mailbox; nothing else is trusted.
          const id = (raw as { item?: { id?: unknown } } | undefined)?.item?.id;
          this.store.audit('relay_item_invalid', null, null);
          if (typeof id === 'string' && z.uuid().safeParse(id).success) ws.send(JSON.stringify({ t: 'ack', id }));
          return;
        }
        const f = frame.data;
        if (f.t === 'ready') {
          ready = true;
          this.connected = true;
          this.store.audit('relay_connected');
          this.store.resetOutboxBackoff();
          void this.flush();
        } else if (f.t === 'item' && this.handleItem(f.item)) {
          ws.send(JSON.stringify({ t: 'ack', id: f.item.id }));
        }
      };
      ws.onclose = (ev) => {
        clearTimeout(watchdog);
        if (ready && !this.stopped) this.store.audit('relay_disconnected', null, { code: ev.code });
        this.connected = false;
        if (ev.code === 4401) this.token = undefined;
        resolve(ready);
      };
      ws.onerror = () => {
        /* close event follows */
      };
    });
  }
}
