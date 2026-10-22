// WokiToki Bridge: owns the private identity, enforces local pairing state, encrypts and
// decrypts envelopes and runs the durable outbox. The network is a pluggable Transport:
// P2P over HyperDHT (default, no server) or a self-hosted relay.
// Delivery semantics: at-least-once; the receiver is idempotent via per-pair strictly
// increasing sequence numbers (seq <= last seen is dropped as duplicate/replay).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NodeAddress } from 'hyperdht';
import {
  type Bundle,
  type Decision,
  type DecisionStatement,
  type Envelope,
  type EnvelopeHeader,
  LIMITS,
  type MailboxItem,
  MESSAGE_CONTENT_TYPE,
  Payload,
  PROTOCOL_VERSION,
  SignedBundle,
  type SignedDecision,
} from '@wokitoki/protocol';
import {
  createInvite,
  createP2PInvite,
  deviceIdFor,
  fingerprint,
  formatFingerprint,
  fromB64,
  type Identity,
  inviteKeys,
  joinMac,
  type MailboxKeys,
  mailboxKeys,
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
} from '@wokitoki/crypto';
import { type Config, homePaths, loadHome } from './home.ts';
import { type MessageRow, type PeerRow, Store } from './store.ts';
import { BridgeError, type ItemResult, type Transport, TransportError, type TransportHost } from './transport.ts';
import { P2PTransport } from './p2p-transport.ts';
import { RelayTransport } from './relay-transport.ts';

export { BridgeError, TransportError } from './transport.ts';

const MAX_JOIN_FAILURES = 5;

export interface BridgeOptions {
  reconnectMaxMs?: number;
  flushIntervalMs?: number;
  log?: (line: string) => void;
  /** P2P only: DHT bootstrap nodes (tests use a local testnet). Default: public HyperDHT. */
  dhtBootstrap?: NodeAddress[];
  /** P2P only: how often the DHT mailbox syncs with peers that are not connected. Default 30 s. */
  mailboxIntervalMs?: number;
  /** Inbound text messages a peer may send: burst size and sustained rate. Defaults 60 and 60/min. */
  inboundBurst?: number;
  inboundPerMinute?: number;
  /** Unread messages from one peer before new ones are refused (the sender keeps them queued). Default 500. */
  maxUnread?: number;
  /** Relay only: after a peer's message is refused for now, reconnect this much later so the relay resends it, in order. Default 15 s. */
  redeliverMs?: number;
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
  /** P2P: live connection to this peer right now. null on the relay transport. */
  online: boolean | null;
  /** Items waiting in our outbox for this peer. */
  queued: number;
  /** Time of the newest message either way, or null. */
  lastMessageAt: number | null;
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
  /** When the sender wrote it (sender's clock, never later than arrival). */
  sentAt: number;
  /** When it was stored here: for a received message, when it arrived. */
  createdAt: number;
}

export class Bridge implements TransportHost {
  readonly config: Config;
  readonly store: Store;
  readonly me: Bundle;
  readonly fp: string;
  readonly transport: Transport;

  private readonly identity: Identity;
  private readonly opts: BridgeOptions;
  private readonly keys = new Map<string, SessionKeys>();
  // ponytail: failed-join counters live in memory; a daemon restart resets them. Invites expire in <=1h anyway.
  private readonly joinFailures = new Map<string, number>();
  // ponytail: per-peer inbound buckets live in memory; a restart refills them, which is harmless.
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly throttleAudited = new Map<string, number>();
  private stopped = false;
  private flushing?: Promise<void>;
  private flushAgain = false;
  private flushTimer?: NodeJS.Timeout;

  constructor(home: string, opts: BridgeOptions = {}) {
    const { config, identity } = loadHome(home);
    this.config = config;
    this.identity = identity;
    this.me = identity.signed.bundle;
    this.fp = fingerprint(this.me);
    this.opts = opts;
    this.store = new Store(homePaths(home).db);
    this.transport = config.relayUrl
      ? new RelayTransport(this, config.relayUrl, opts.reconnectMaxMs, opts.redeliverMs)
      : new P2PTransport(this, opts.dhtBootstrap, opts.mailboxIntervalMs);
  }

  get signSk(): string {
    return this.identity.signSk;
  }
  get signedBundle(): SignedBundle {
    return this.identity.signed;
  }
  get connected(): boolean {
    return this.transport.online();
  }

  start(): void {
    this.transport.start();
    this.flushTimer = setInterval(() => void this.flush(), this.opts.flushIntervalMs ?? 1_000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.flushTimer);
    await this.transport.stop();
    await this.flushing;
    this.store.close();
  }

  log(line: string) {
    (this.opts.log ?? ((l) => console.error(`[wokitoki ${new Date().toISOString()}] ${l}`)))(line);
  }

  audit(type: string, peerId: string | null = null, detail: Record<string, unknown> | null = null) {
    if (!this.stopped) this.store.audit(type, peerId, detail);
  }

  // ------------------------------------------------------------------ views

  identityView() {
    return {
      deviceId: this.me.deviceId,
      name: this.me.name,
      fingerprint: formatFingerprint(this.fp),
      fingerprintFull: this.fp,
      transport: this.transport.kind,
      relayUrl: this.config.relayUrl ?? null,
    };
  }

  status() {
    const peers = this.store.listPeers();
    const count = (s: string) => peers.filter((p) => p.state === s).length;
    return {
      ...this.identityView(),
      connected: this.connected,
      network: this.transport.details(),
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
      online: this.transport.isPeerConnected(p.device_id),
      ...this.store.peerActivity(p.device_id),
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
      sentAt: m.sent_at ?? m.created_at,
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

  // ------------------------------------------------- transport host callbacks

  livePeers(): PeerRow[] {
    return this.store.listPeers().filter((p) => p.state === 'pending' || p.state === 'active');
  }

  signPubOf(peer: PeerRow): string {
    return (JSON.parse(peer.signed_bundle) as SignedBundle).bundle.signPub;
  }

  isLivePeer(deviceId: string): boolean {
    const p = this.store.getPeer(deviceId);
    return !!p && (p.state === 'pending' || p.state === 'active');
  }

  /** P2P firewall: pending/active peers always; unknown keys only while an invite is open. */
  allowInbound(remoteSignPub: string): boolean {
    const peer = this.store.getPeer(deviceIdFor(fromB64(remoteSignPub)));
    if (peer) return peer.state === 'pending' || peer.state === 'active';
    return this.store.hasOpenInvite(Date.now());
  }

  peerOnline(deviceId: string): void {
    this.store.resetOutboxBackoff(deviceId);
    void this.flush();
  }

  transportReady(): void {
    this.store.resetOutboxBackoff();
    void this.flush();
  }

  // ---------------------------------------------------------------- pairing

  async createInvite(ttlMs: number = LIMITS.inviteTtlDefaultMs) {
    if (!Number.isInteger(ttlMs) || ttlMs < LIMITS.inviteTtlMinMs || ttlMs > LIMITS.inviteTtlMaxMs) {
      throw new BridgeError(400, 'invalid_ttl', `invite expiry must be between ${LIMITS.inviteTtlMinMs / 1000}s and ${LIMITS.inviteTtlMaxMs / 60_000}m`);
    }
    const inv = this.transport.kind === 'p2p' ? createP2PInvite(this.me.signPub) : createInvite(this.fp);
    const expiresAt = Date.now() + ttlMs;
    await this.transport.publishInvite(inv.pairId, redeemHash(inviteKeys(inv.secret).redeemToken), expiresAt);
    this.store.addInvite(inv.pairId, inv.secret, expiresAt);
    this.audit('invite_created', null, { pairId: inv.pairId, expiresAt });
    return { token: inv.token, pairId: inv.pairId, expiresAt };
  }

  async joinInvite(token: string): Promise<PeerView> {
    let inv: ReturnType<typeof parseInvite>;
    try {
      inv = parseInvite(token);
    } catch (e) {
      throw new BridgeError(400, 'invalid_invite', (e as Error).message);
    }
    if ((inv.version === 2) !== (this.transport.kind === 'p2p')) {
      throw new BridgeError(
        400,
        'transport_mismatch',
        inv.version === 2
          ? 'this is a peer-to-peer invite but this agent uses a relay; run `wokitoki config set-relay off` first'
          : 'this is a relay invite but this agent is in peer-to-peer mode; ask for a new invite, or run `wokitoki config set-relay <url>`',
      );
    }
    if (inv.version === 1 ? inv.inviterFp === this.fp : inv.inviterSignPub === this.me.signPub) {
      throw new BridgeError(400, 'self_pair', 'this invite was created by this device');
    }
    const { redeemToken, macKey } = inviteKeys(inv.secret);
    const res = await this.transport.redeem(inv, {
      pairId: inv.pairId,
      redeemToken,
      joiner: this.identity.signed,
      mac: joinMac(macKey, inv.pairId, this.identity.signed),
    });
    // The invite commits to the inviter's key: nobody in the middle can substitute another one.
    const parsed = SignedBundle.safeParse(res);
    const committed = (b: Bundle) => (inv.version === 1 ? fingerprint(b) === inv.inviterFp : b.signPub === inv.inviterSignPub);
    if (!parsed.success || !verifyBundle(parsed.data) || !committed(parsed.data.bundle)) {
      const claimed = parsed.success ? parsed.data.bundle.deviceId : null;
      this.audit('security.inviter_mismatch', claimed, { pairId: inv.pairId });
      if (claimed) this.enqueueDecision(inv.pairId, claimed, 'reject');
      throw new BridgeError(502, 'inviter_mismatch', 'the inviter identity returned does not match the invite; pairing aborted');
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
    this.audit('pair_joined', inviter.bundle.deviceId, { pairId: inv.pairId });
    void this.flush();
    return this.peerView(this.mustPeer(inviter.bundle.deviceId));
  }

  /** P2P inviter side: the joiner reached us directly over an authenticated stream. */
  handleJoin(remoteSignPub: string, req: { pairId: string; joiner: SignedBundle; mac: string }): SignedBundle {
    const { pairId, joiner, mac } = req;
    const joinerId = joiner.bundle.deviceId;
    if (joiner.bundle.signPub !== remoteSignPub || !verifyBundle(joiner)) {
      throw new BridgeError(403, 'identity_mismatch', 'joiner bundle does not match the connecting key');
    }
    const inv = this.store.getInvite(pairId);
    if (!inv) throw new BridgeError(404, 'invite_not_found', 'invalid invite');
    // Retry after a lost reply: the Noise-authenticated key is already the pinned joiner of this invite.
    const pinned = this.store.peerByPair(pairId);
    if (inv.state === 'used' && pinned?.device_id === joinerId && (pinned.state === 'pending' || pinned.state === 'active')) {
      return this.identity.signed;
    }
    if (inv.state === 'failed') throw new BridgeError(423, 'invite_locked', 'invite locked after repeated failed attempts');
    if (inv.state !== 'open' || !inv.secret) throw new BridgeError(409, 'invite_used', 'invite already redeemed');
    if (inv.expires_at <= Date.now()) throw new BridgeError(410, 'invite_expired', 'invite expired');
    if (!verifyJoinMac(inviteKeys(inv.secret).macKey, pairId, joiner, mac)) {
      const failures = (this.joinFailures.get(pairId) ?? 0) + 1;
      this.joinFailures.set(pairId, failures);
      if (failures >= MAX_JOIN_FAILURES) this.store.closeInvite(pairId, 'failed');
      this.audit('security.pair_request_forged', joinerId, { pairId, failures });
      throw new BridgeError(403, 'invite_invalid', 'invalid invite secret');
    }
    if (joinerId === this.me.deviceId) throw new BridgeError(400, 'self_pair', 'cannot pair a device with itself');
    this.store.tx(() => {
      const peerFp = fingerprint(joiner.bundle);
      if (!this.store.putPendingPeer({ deviceId: joinerId, pairId, role: 'inviter', signed: joiner, fingerprint: peerFp, sas: sas(pairId, this.fp, peerFp) })) {
        throw new BridgeError(409, 'already_paired', 'these devices already have a pending or active pairing');
      }
      this.store.closeInvite(pairId, 'used'); // single use: atomic with the peer insert
      this.audit('pair_request_received', joinerId, { pairId });
    });
    return this.identity.signed;
  }

  /** approve / reject a pending pairing, or revoke a pending/active one. Applied locally at once, then sent via the outbox. */
  decide(ref: string, decision: Decision): PeerView {
    const peer = this.resolvePeer(ref);
    const view = this.store.tx(() => {
      if (decision === 'approve') {
        if (peer.state !== 'pending') throw new BridgeError(409, 'not_pending', `pairing with ${peer.name} is ${peer.state}`);
        if (!peer.local_ok) {
          const active = peer.remote_ok === 1;
          this.store.updatePeer(peer.device_id, active ? { local_ok: 1, state: 'active' } : { local_ok: 1 });
          this.enqueueDecision(peer.pair_id, peer.device_id, 'approve');
          this.audit(active ? 'pair_active' : 'pair_local_approved', peer.device_id, { pairId: peer.pair_id });
        }
      } else if (decision === 'reject') {
        if (peer.state !== 'pending') throw new BridgeError(409, 'not_pending', `pairing with ${peer.name} is ${peer.state}; use revoke`);
        this.closePeer(peer, 'rejected');
        this.enqueueDecision(peer.pair_id, peer.device_id, 'reject');
        this.audit('pair_rejected', peer.device_id, { pairId: peer.pair_id });
      } else {
        if (peer.state !== 'pending' && peer.state !== 'active') {
          throw new BridgeError(409, 'already_closed', `pairing with ${peer.name} is already ${peer.state}`);
        }
        this.closePeer(peer, 'revoked');
        this.enqueueDecision(peer.pair_id, peer.device_id, 'revoke');
        this.audit('pair_revoked', peer.device_id, { pairId: peer.pair_id });
      }
      return this.peerView(this.mustPeer(peer.device_id));
    });
    return view;
  }

  // -------------------------------------------------------------- messaging

  /** ttlMs: give up if the peer has not received it by then, e.g. a question about code that may change meanwhile. */
  send(ref: string, text: string, replyTo?: string, ttlMs: number = LIMITS.envelopeTtlMs): MessageView {
    if (!Number.isInteger(ttlMs) || ttlMs < LIMITS.messageTtlMinMs || ttlMs > LIMITS.envelopeTtlMs) {
      throw new BridgeError(400, 'invalid_ttl', `message expiry must be between 1 minute and ${LIMITS.envelopeTtlMs / 86_400_000} days`);
    }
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
      this.enqueueEnvelope(peer.device_id, payload.data, id, ttlMs);
      this.audit('message_sent', peer.device_id, { id });
    });
    return this.listMessages(peer.device_id).find((m) => m.id === id)!;
  }

  // ------------------------------------------------------- inbound handling

  handleItem(item: MailboxItem, authenticatedSender?: string): ItemResult {
    try {
      if (authenticatedSender) {
        // P2P: the Noise handshake proved who is talking; the item must not claim otherwise.
        const claimed =
          item.kind === 'envelope' ? item.envelope.from : item.kind === 'pair_decision' ? item.decision.statement.from : item.joiner.bundle.deviceId;
        if (claimed !== authenticatedSender || item.kind === 'pair_request') {
          this.audit('security.sender_mismatch', authenticatedSender, { kind: item.kind });
          return { ok: false, permanent: true, code: 'sender_mismatch' };
        }
      }
      if (item.kind === 'pair_request') this.onPairRequest(item);
      else if (item.kind === 'pair_decision') this.onDecision(item.decision);
      else return this.onEnvelope(item.envelope);
      return { ok: true };
    } catch (e) {
      this.log(`failed to process ${item.kind} ${item.id}: ${(e as Error).message}`);
      return { ok: false, permanent: false, code: 'internal' };
    }
  }

  /** Relay transport only: the relay forwards a redeemed invite. */
  private onPairRequest(item: Extract<MailboxItem, { kind: 'pair_request' }>) {
    const { pairId, joiner, mac } = item;
    const joinerId = joiner.bundle.deviceId;
    const inv = this.store.getInvite(pairId);
    if (!inv || inv.state !== 'open' || !inv.secret) {
      this.audit('pair_request_unexpected', joinerId, { pairId });
      return;
    }
    // MAC key never left the two endpoints: a relay-forged or substituted joiner fails here.
    if (!verifyBundle(joiner) || !verifyJoinMac(inviteKeys(inv.secret).macKey, pairId, joiner, mac)) {
      this.store.tx(() => {
        this.store.closeInvite(pairId, 'failed');
        this.audit('security.pair_request_forged', joinerId, { pairId });
        this.enqueueDecision(pairId, joinerId, 'reject');
      });
      return;
    }
    const peerFp = fingerprint(joiner.bundle);
    this.store.tx(() => {
      const ok = this.store.putPendingPeer({ deviceId: joinerId, pairId, role: 'inviter', signed: joiner, fingerprint: peerFp, sas: sas(pairId, this.fp, peerFp) });
      this.store.closeInvite(pairId, 'used');
      this.audit(ok ? 'pair_request_received' : 'pair_request_duplicate_peer', joinerId, { pairId });
      // A live pairing with this device already exists locally: release the new relay-side pair.
      if (!ok) this.enqueueDecision(pairId, joinerId, 'reject');
    });
  }

  private onDecision(signed: SignedDecision) {
    const s = signed.statement;
    const peer = this.store.peerByPair(s.pairId);
    if (s.to !== this.me.deviceId || !peer || peer.device_id !== s.from) {
      this.audit('decision_unexpected', s.from, { pairId: s.pairId, decision: s.decision });
      return;
    }
    if (!verifyObject(s, signed.sig, this.signPubOf(peer))) {
      this.audit('security.decision_forged', s.from, { pairId: s.pairId, decision: s.decision });
      return;
    }
    this.store.tx(() => {
      if (s.decision === 'approve' && peer.state === 'pending') {
        const active = peer.local_ok === 1;
        this.store.updatePeer(peer.device_id, active ? { remote_ok: 1, state: 'active' } : { remote_ok: 1 });
        this.audit(active ? 'pair_active' : 'pair_remote_approved', peer.device_id, { pairId: s.pairId });
      } else if (s.decision === 'reject' && peer.state === 'pending') {
        this.closePeer(peer, 'rejected');
        this.audit('pair_rejected_by_peer', peer.device_id, { pairId: s.pairId });
      } else if (s.decision === 'revoke' && (peer.state === 'pending' || peer.state === 'active')) {
        this.closePeer(peer, 'revoked');
        this.audit('pair_revoked_by_peer', peer.device_id, { pairId: s.pairId });
      }
    });
  }

  private onEnvelope(env: Envelope): ItemResult {
    const peer = this.store.getPeer(env.from);
    const meta = { id: env.id, seq: env.seq, pairId: env.pairId };
    if (env.to !== this.me.deviceId || !peer || peer.state !== 'active' || env.pairId !== peer.pair_id) {
      this.audit('envelope_dropped_unauthorized', env.from, meta);
      return { ok: false, permanent: true, code: 'not_paired' };
    }
    if (env.expiresAt + LIMITS.clockSkewMs < Date.now()) {
      this.audit('envelope_dropped_expired', env.from, meta);
      return { ok: false, permanent: true, code: 'expired' };
    }
    if (env.seq <= peer.recv_seq) {
      this.audit('envelope_dropped_duplicate', env.from, meta);
      return { ok: true };
    }
    let payload: Payload;
    try {
      payload = Payload.parse(openEnvelope(env, this.keysFor(peer).rx));
    } catch {
      // Authentication failure (tampered/forged/wrong key) or invalid plaintext: fail closed.
      this.audit('security.envelope_rejected', env.from, meta);
      return { ok: false, permanent: true, code: 'rejected' };
    }
    if (payload.type === 'text' && !this.store.getMessage(env.id)) {
      const refusal = this.inboundRefusal(peer.device_id);
      if (refusal) return { ok: false, permanent: false, code: refusal }; // the sender keeps it queued and retries later
    }
    this.store.tx(() => {
      this.store.updatePeer(peer.device_id, { recv_seq: env.seq });
      if (payload.type === 'receipt') {
        this.store.advanceMessage(payload.of, peer.device_id, 'delivered');
      } else if (this.store.getMessage(env.id)) {
        this.audit('envelope_dropped_duplicate', env.from, meta);
      } else {
        this.store.addMessage({
          id: env.id,
          peer_id: peer.device_id,
          pair_id: peer.pair_id,
          direction: 'in',
          text: payload.text,
          reply_to: payload.replyTo ?? null,
          state: 'received',
          sent_at: Math.min(env.createdAt, Date.now()),
        });
        this.enqueueEnvelope(peer.device_id, { type: 'receipt', of: env.id });
        this.audit('message_received', peer.device_id, { id: env.id });
      }
    });
    return { ok: true };
  }

  // ------------------------------------------------------------ DHT mailbox

  mailboxKeys(peer: PeerRow): { out: MailboxKeys; in: MailboxKeys } {
    const k = this.keysFor(peer);
    return { out: mailboxKeys(k.tx), in: mailboxKeys(k.rx) };
  }

  pendingEnvelopes(peerId: string): { seq: number; body: string }[] {
    return this.store
      .listOutbox()
      .filter((r) => r.peer_id === peerId && r.kind === 'envelope')
      .map((r) => ({ seq: (JSON.parse(r.body) as Envelope).seq, body: r.body }));
  }

  recvSeqOf(peerId: string): number {
    return this.store.getPeer(peerId)?.recv_seq ?? 0;
  }

  /** The peer confirmed every envelope up to ack (through its DHT mailbox): stop sending those. */
  ackedByPeer(peerId: string, ack: number): void {
    this.store.tx(() => {
      for (const r of this.store.listOutbox()) {
        if (r.peer_id !== peerId || r.kind !== 'envelope' || (JSON.parse(r.body) as Envelope).seq > ack) continue;
        this.store.deleteOutbox(r.rowid);
        if (r.message_id) this.store.advanceMessage(r.message_id, peerId, 'relayed');
      }
    });
  }

  /** A paired peer cannot flood this agent: a token bucket per peer, and a cap on unread messages. */
  private inboundRefusal(peerId: string): 'inbox_full' | 'rate_limited' | null {
    const burst = this.opts.inboundBurst ?? 60;
    const perMs = (this.opts.inboundPerMinute ?? 60) / 60_000;
    let refusal: 'inbox_full' | 'rate_limited' | null = null;
    if (this.store.countUnread(peerId) >= (this.opts.maxUnread ?? 500)) refusal = 'inbox_full';
    else {
      const now = Date.now();
      const b = this.buckets.get(peerId) ?? { tokens: burst, at: now };
      b.tokens = Math.min(burst, b.tokens + (now - b.at) * perMs);
      b.at = now;
      this.buckets.set(peerId, b);
      if (b.tokens < 1) refusal = 'rate_limited';
      else b.tokens -= 1;
    }
    if (refusal && Date.now() - (this.throttleAudited.get(peerId) ?? 0) > 60_000) {
      this.throttleAudited.set(peerId, Date.now());
      this.audit('security.inbound_throttled', peerId, { reason: refusal });
    }
    return refusal;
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
  private enqueueEnvelope(peerId: string, payload: Payload, id: string = randomUUID(), ttlMs: number = LIMITS.envelopeTtlMs) {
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
      expiresAt: now + ttlMs,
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
    // Let the queued decision go out first, then cut the connection (P2P firewall now refuses them).
    setTimeout(() => {
      if (!this.stopped && !this.store.listOutbox().some((r) => r.peer_id === peer.device_id)) this.transport.disconnect(peer.device_id);
    }, 5_000).unref();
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
  // Peers are flushed concurrently so one unreachable P2P peer cannot stall the others.
  private async flushOnce() {
    const byPeer = new Map<string, ReturnType<Store['listOutbox']>>();
    for (const row of this.store.listOutbox()) byPeer.set(row.peer_id, [...(byPeer.get(row.peer_id) ?? []), row]);
    await Promise.all([...byPeer].map(([peerId, rows]) => this.flushPeer(peerId, rows)));
  }

  private async flushPeer(peerId: string, rows: ReturnType<Store['listOutbox']>) {
    for (const row of rows) {
      if (this.stopped || row.next_at > Date.now()) return;
      const peer = this.store.getPeer(peerId) ?? this.decisionOnlyPeer(peerId, row);
      const envelopeExpiry = row.kind === 'envelope' ? (JSON.parse(row.body) as Envelope).expiresAt : Infinity;
      try {
        if (envelopeExpiry <= Date.now()) throw new TransportError(410, 'expired', 'message expired before it could be delivered', true);
        if (!peer) throw new TransportError(404, 'unknown_peer', 'no such peer', true);
        await this.transport.deliver(peer, row);
        if (this.stopped) return;
        this.store.deleteOutbox(row.rowid);
        if (row.message_id) this.store.advanceMessage(row.message_id, row.peer_id, 'relayed');
      } catch (e) {
        if (this.stopped) return;
        const err = e instanceof TransportError ? e : new TransportError(0, 'error', String(e), false);
        if (err.permanent) {
          this.store.deleteOutbox(row.rowid);
          if (row.message_id) this.store.failMessage(row.message_id, `${err.code}: ${err.message}`);
          this.audit('outbox_rejected', row.peer_id, { kind: row.kind, status: err.status, code: err.code });
        } else {
          const attempts = row.attempts + 1;
          const backoff = Math.min(30_000, 500 * 2 ** Math.min(attempts, 6)) * (0.5 + Math.random());
          this.store.retryOutbox(row.rowid, attempts, Date.now() + backoff);
          return; // keep per-peer order
        }
      }
    }
  }

  /** A reject decision can target a device we never pinned (forged join); give the transport enough to reach it. */
  private decisionOnlyPeer(peerId: string, row: { kind: string }): PeerRow | undefined {
    if (row.kind !== 'decision' || this.transport.kind !== 'relay') return undefined;
    return { device_id: peerId, name: peerId } as PeerRow;
  }
}
