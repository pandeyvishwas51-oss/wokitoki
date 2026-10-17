// Contract between the bridge core (pairing state, crypto, outbox) and a network transport.
// Two transports exist: P2P over HyperDHT (default, no server) and the self-hostable relay.
import type { Bundle, MailboxItem, SignedBundle } from '@wokitoki/protocol';
import type { Invite, MailboxKeys } from '@wokitoki/crypto';
import type { OutboxRow, PeerRow } from './store.ts';

export class BridgeError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** A delivery failure. permanent = retrying the same item can never succeed. */
export class TransportError extends BridgeError {
  readonly permanent: boolean;
  constructor(status: number, code: string, message: string, permanent: boolean) {
    super(status, code, message);
    this.permanent = permanent;
  }
}

export type ItemResult = { ok: true } | { ok: false; permanent: boolean; code: string };

export interface JoinRequest {
  pairId: string;
  redeemToken: string;
  joiner: SignedBundle;
  mac: string;
}

export interface TransportHost {
  readonly me: Bundle;
  readonly signSk: string;
  readonly signedBundle: SignedBundle;
  /** authenticatedSender: device id proven by the transport (P2P Noise key); items claiming another sender are refused. */
  handleItem(item: MailboxItem, authenticatedSender?: string): ItemResult;
  handleJoin(remoteSignPub: string, req: { pairId: string; joiner: SignedBundle; mac: string }): SignedBundle;
  allowInbound(remoteSignPub: string): boolean;
  isLivePeer(deviceId: string): boolean;
  livePeers(): PeerRow[];
  signPubOf(peer: PeerRow): string;
  peerOnline(deviceId: string): void;
  transportReady(): void;
  /** DHT mailbox (P2P offline delivery): keys per direction, our pending envelopes, acks. */
  mailboxKeys(peer: PeerRow): { out: MailboxKeys; in: MailboxKeys };
  pendingEnvelopes(peerId: string): { seq: number; body: string }[];
  recvSeqOf(peerId: string): number;
  ackedByPeer(peerId: string, ack: number): void;
  audit(type: string, peerId?: string | null, detail?: Record<string, unknown> | null): void;
  log(line: string): void;
}

export interface Transport {
  readonly kind: 'p2p' | 'relay';
  start(): void;
  stop(): Promise<void>;
  online(): boolean;
  details(): Record<string, unknown>;
  /** null when the transport cannot tell (relay). */
  isPeerConnected(deviceId: string): boolean | null;
  disconnect(deviceId: string): void;
  publishInvite(pairId: string, redeemHash: string, expiresAt: number): Promise<void>;
  redeem(invite: Invite, req: JoinRequest): Promise<unknown>;
  deliver(peer: PeerRow, row: OutboxRow): Promise<void>;
}
