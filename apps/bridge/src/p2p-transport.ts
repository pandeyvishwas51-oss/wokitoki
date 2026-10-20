// Peer-to-peer transport: no relay, no server, no account.
// Each bridge listens on the public HyperDHT under its own Ed25519 identity key and peers
// dial each other by that key (UDP hole punching through NATs). Every connection is a
// Noise-encrypted, mutually authenticated stream; our AEAD envelopes ride inside it.
// The firewall drops every key that is not a pending/active peer unless an invite is open.
// When a peer is not connected, the DHT mailbox (dht-mailbox.ts) carries queued envelopes and
// acks through records stored on the DHT itself, so both bridges need not be online at once.
import DHT, { type KeyPair, type NodeAddress, type NoiseStream, type Server } from 'hyperdht';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { type MailboxItem, P2P_MAX_FRAME_BYTES, P2PFrame, type SignedBundle } from '@wokitoki/protocol';
import { deviceIdFor, fromB64, type Invite, toB64 } from '@wokitoki/crypto';
import { BridgeError, TransportError, type JoinRequest, type Transport, type TransportHost } from './transport.ts';
import { DhtMailbox } from './dht-mailbox.ts';
import type { OutboxRow, PeerRow } from './store.ts';

const CONNECT_TIMEOUT_MS = 30_000;
const WAKE_CHECK_MS = 10_000;
const WAKE_GAP_MS = 30_000; // a timer this late means the machine slept
const REQUEST_TIMEOUT_MS = 20_000;

interface Conn {
  stream: NoiseStream;
  deviceId: string;
  signPub: string;
  pending: Map<string, { resolve: (f: P2PFrame) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
}

export class P2PTransport implements Transport {
  readonly kind = 'p2p' as const;
  private dht?: DHT;
  private server?: Server;
  private listening = false;
  private stopped = false;
  private readonly conns = new Map<string, Conn>();
  private readonly dialing = new Map<string, Promise<Conn>>();
  private readonly keyPair: KeyPair;
  private readonly host: TransportHost;
  private readonly bootstrap?: NodeAddress[];
  private readonly mailboxIntervalMs: number;
  private mailbox?: DhtMailbox;
  private wakeTimer?: NodeJS.Timeout;
  private startup?: Promise<void>;

  constructor(host: TransportHost, bootstrap?: NodeAddress[], mailboxIntervalMs = 30_000) {
    this.host = host;
    this.bootstrap = bootstrap;
    this.mailboxIntervalMs = mailboxIntervalMs;
    this.keyPair = { publicKey: Buffer.from(fromB64(host.me.signPub)), secretKey: Buffer.from(fromB64(host.signSk)) };
  }

  start(): void {
    this.startup = this.listenLoop();
  }

  private async listenLoop() {
    for (let delay = 1_000; !this.stopped; delay = Math.min(delay * 2, 30_000)) {
      try {
        this.dht = new DHT(this.bootstrap ? { bootstrap: this.bootstrap } : {});
        this.server = this.dht.createServer(
          // true = reject. Unknown keys only get through while an invite is open (to join).
          { firewall: (remote) => !this.host.allowInbound(toB64(remote)) },
          (stream) => {
            const conn = this.attach(stream);
            this.host.peerOnline(conn.deviceId);
          },
        );
        await this.server.listen(this.keyPair);
        if (this.stopped) return;
        this.listening = true;
        this.host.audit('p2p_online', null, { firewalled: this.dht.firewalled });
        this.mailbox = new DhtMailbox(this.dht, this.host, (id) => this.conns.has(id), this.mailboxIntervalMs);
        this.mailbox.start();
        this.watchForWake();
        // Announce ourselves to every live peer so they flush anything queued for us.
        for (const peer of this.host.livePeers()) {
          this.dial(peer.device_id, this.host.signPubOf(peer)).then(
            () => this.host.peerOnline(peer.device_id),
            () => {},
          );
        }
        return;
      } catch (e) {
        this.host.log(`p2p listen failed (retrying): ${(e as Error).message}`);
        await this.dht?.destroy().catch(() => {});
        if (this.stopped) return;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  /** After sleep, connections are stale and queues wait on long backoffs: reconnect and flush right away. */
  private watchForWake() {
    let last = Date.now();
    this.wakeTimer = setInterval(() => {
      const now = Date.now();
      if (now - last > WAKE_GAP_MS) {
        this.host.log(`woke after ${Math.round((now - last) / 1000)} s; reconnecting to peers`);
        this.host.audit('p2p_wake', null, { gapMs: now - last });
        for (const peer of this.host.livePeers()) {
          this.disconnect(peer.device_id);
          this.dial(peer.device_id, this.host.signPubOf(peer)).then(
            () => this.host.peerOnline(peer.device_id),
            () => {},
          );
        }
        this.host.transportReady();
        this.mailbox?.poke();
      }
      last = now;
    }, WAKE_CHECK_MS);
    this.wakeTimer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.startup?.catch(() => {});
    clearInterval(this.wakeTimer);
    await this.mailbox?.stop();
    for (const c of this.conns.values()) c.stream.destroy();
    this.conns.clear();
    await this.server?.close().catch(() => {});
    await this.dht?.destroy().catch(() => {});
    this.listening = false;
  }

  online(): boolean {
    return this.listening && !this.stopped;
  }

  details() {
    return { network: 'p2p (HyperDHT)', behindNat: this.dht?.firewalled ?? null };
  }

  isPeerConnected(deviceId: string): boolean {
    return this.conns.has(deviceId);
  }

  disconnect(deviceId: string): void {
    this.conns.get(deviceId)?.stream.destroy();
    this.conns.delete(deviceId);
  }

  private async waitOnline(ms = 20_000): Promise<void> {
    for (const end = Date.now() + ms; !this.online() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
    if (!this.online()) throw new BridgeError(503, 'p2p_offline', 'not connected to the P2P network yet; check your internet connection and retry');
  }

  async publishInvite(): Promise<void> {
    await this.waitOnline();
  }

  async redeem(invite: Invite, req: JoinRequest): Promise<unknown> {
    if (invite.version !== 2) throw new BridgeError(400, 'invalid_invite', 'this is a relay invite (amp1); ask for a P2P invite (amp2)');
    const signPub = invite.inviterSignPub;
    const deviceId = deviceIdFor(fromB64(signPub));
    await this.waitOnline();
    // Joins are idempotent on the inviter side, so transient failures (lost connection, timeout) are retried.
    for (let attempt = 1; ; attempt++) {
      let conn: Conn;
      try {
        conn = await this.dial(deviceId, signPub);
      } catch (e) {
        throw new BridgeError(
          504,
          'inviter_unreachable',
          `could not reach the inviter (${(e as Error).message}). Either their wokitoki daemon is not running, or this invite was already used, expired or locked: ask for a new one`,
        );
      }
      let reply: P2PFrame;
      try {
        reply = await this.request(conn, { t: 'join', pairId: req.pairId, joiner: req.joiner, mac: req.mac }, `join:${req.pairId}`);
      } catch (e) {
        this.disconnect(deviceId);
        if (attempt < 3 && e instanceof TransportError && !e.permanent) {
          this.host.log(`join attempt ${attempt} failed (${e.message}); retrying`);
          continue;
        }
        throw e;
      }
      if (reply.t === 'join_err') {
        this.disconnect(deviceId); // the inviter closes it too; never reuse a refused connection
        throw new BridgeError(reply.status, reply.code, reply.message);
      }
      if (reply.t !== 'join_ok') throw new BridgeError(502, 'protocol_error', 'unexpected reply to join');
      return reply.inviter;
    }
  }

  async deliver(peer: PeerRow, row: OutboxRow): Promise<void> {
    let conn: Conn;
    try {
      conn = await this.dial(peer.device_id, this.host.signPubOf(peer));
    } catch (e) {
      throw new TransportError(0, 'peer_unreachable', `${peer.name} is offline or unreachable (${(e as Error).message})`, false);
    }
    const body = JSON.parse(row.body) as unknown;
    const item = (
      row.kind === 'envelope'
        ? { id: (body as { id: string }).id, kind: 'envelope', envelope: body }
        : { id: randomUUID(), kind: 'pair_decision', decision: body }
    ) as MailboxItem;
    const reply = await this.request(conn, { t: 'item', item }, item.id);
    if (reply.t === 'nack') throw new TransportError(409, reply.code, reply.message, reply.permanent);
  }

  // ---------------------------------------------------------------- streams

  private dial(deviceId: string, signPub: string): Promise<Conn> {
    const open = this.conns.get(deviceId);
    if (open) return Promise.resolve(open);
    if (!this.dht || !this.listening) return Promise.reject(new Error('P2P network not ready'));
    let p = this.dialing.get(deviceId);
    if (!p) {
      const dht = this.dht;
      p = new Promise<Conn>((resolve, reject) => {
        const stream = dht.connect(Buffer.from(fromB64(signPub)), { keyPair: this.keyPair });
        const timer = setTimeout(() => stream.destroy(new Error('connect timeout')), CONNECT_TIMEOUT_MS);
        stream.once('open', () => {
          clearTimeout(timer);
          resolve(this.attach(stream));
        });
        stream.once('error', (e: Error) => {
          clearTimeout(timer);
          reject(e);
        });
        stream.once('close', () => {
          clearTimeout(timer);
          reject(new Error('connection closed'));
        });
      }).finally(() => this.dialing.delete(deviceId));
      this.dialing.set(deviceId, p);
    }
    return p;
  }

  private attach(stream: NoiseStream): Conn {
    const signPub = toB64(stream.remotePublicKey);
    const conn: Conn = { stream, signPub, deviceId: deviceIdFor(stream.remotePublicKey), pending: new Map() };
    this.conns.set(conn.deviceId, conn);
    stream.setKeepAlive(5_000);
    const decoder = new StringDecoder('utf8');
    let buf = '';
    stream.on('data', (chunk: Buffer) => {
      buf += decoder.write(chunk);
      if (buf.length > P2P_MAX_FRAME_BYTES * 2 && !buf.includes('\n')) {
        stream.destroy(new Error('frame too large'));
        return;
      }
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line) this.onLine(conn, line);
      }
    });
    let lastError = '';
    stream.on('error', (e: Error) => {
      lastError = e.message;
    });
    stream.on('end', () => stream.destroy()); // peer half-closed: finish closing both ways
    stream.on('close', () => {
      if (this.conns.get(conn.deviceId) === conn) this.conns.delete(conn.deviceId);
      if (conn.pending.size) this.host.log(`connection to ${conn.deviceId} closed with ${conn.pending.size} pending request(s)${lastError ? `: ${lastError}` : ''}`);
      for (const p of conn.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new TransportError(0, 'connection_lost', `connection to peer lost${lastError ? ` (${lastError})` : ''}`, false));
      }
      conn.pending.clear();
    });
    return conn;
  }

  private send(conn: Conn, frame: P2PFrame) {
    conn.stream.write(JSON.stringify(frame) + '\n');
  }

  private request(conn: Conn, frame: P2PFrame, key: string): Promise<P2PFrame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(key);
        reject(new TransportError(0, 'timeout', 'peer did not answer in time', false));
      }, REQUEST_TIMEOUT_MS);
      conn.pending.set(key, { resolve, reject, timer });
      this.send(conn, frame);
    });
  }

  private settle(conn: Conn, key: string, frame: P2PFrame) {
    const p = conn.pending.get(key);
    if (!p) return;
    conn.pending.delete(key);
    clearTimeout(p.timer);
    p.resolve(frame);
  }

  private onLine(conn: Conn, line: string) {
    let frame: P2PFrame;
    try {
      frame = P2PFrame.parse(JSON.parse(line));
    } catch {
      this.host.audit('security.p2p_protocol_violation', conn.deviceId, null);
      conn.stream.destroy();
      return;
    }
    switch (frame.t) {
      case 'item': {
        if (!this.host.isLivePeer(conn.deviceId)) {
          this.send(conn, { t: 'nack', id: frame.item.id, code: 'not_paired', message: 'not paired', permanent: true });
          conn.stream.end();
          break;
        }
        const r = this.host.handleItem(frame.item, conn.deviceId);
        if (r.ok) this.send(conn, { t: 'ack', id: frame.item.id });
        // A transient refusal (throttled, inbox full) tells the sender to back off and retry.
        else this.send(conn, { t: 'nack', id: frame.item.id, code: r.code, message: r.code, permanent: r.permanent });
        break;
      }
      case 'ack':
      case 'nack':
        this.settle(conn, frame.id, frame);
        break;
      case 'join': {
        let reply: P2PFrame;
        try {
          const inviter: SignedBundle = this.host.handleJoin(conn.signPub, frame);
          reply = { t: 'join_ok', pairId: frame.pairId, inviter };
        } catch (e) {
          const err = e instanceof BridgeError ? e : new BridgeError(500, 'internal', 'join failed');
          reply = { t: 'join_err', pairId: frame.pairId, status: err.status, code: err.code, message: err.message };
        }
        this.send(conn, reply);
        // Strangers get exactly one answer per connection; they must pass the firewall again to retry.
        if (reply.t === 'join_err') conn.stream.end();
        break;
      }
      case 'join_ok':
      case 'join_err':
        this.settle(conn, `join:${frame.pairId}`, frame);
        break;
    }
  }
}
