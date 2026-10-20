// Offline delivery with no server: a mailbox per pairing direction, stored on the HyperDHT itself.
// For each paired peer we publish one signed mutable record (its key is derived from the pair's
// session keys, so only the two peers can find, write or read it). It carries our ack (the highest
// seq received from that peer) and the envelopes still waiting in our outbox for them, each stored
// as sealed immutable chunks. While a peer is not connected directly we poll its record for us,
// feed its envelopes through handleItem in order (seq-idempotent, like every other path) and drop
// what it acked from our outbox. DHT nodes keep records for up to 48 h, so a message moves even
// when sender and receiver are never online at the same time.
// ponytail: best effort. Nodes can evict records early; the direct connection stays the main path.
import type DHT from 'hyperdht';
import { z } from 'zod';
import { type MailboxKeys, mailboxOpen, mailboxSeal, toB64 } from '@wokitoki/crypto';
import { type Envelope, MailboxItem } from '@wokitoki/protocol';
import type { PeerRow } from './store.ts';
import type { TransportHost } from './transport.ts';

const CHUNK_BYTES = 1000; // the public DHT drops values much over ~1.2 KB (UDP)
const MAX_CHUNKS = 30; // a manifest of 32-byte hashes must fit one value too
const MAX_ITEMS = 12; // keeps the sealed index under the same limit
const REPUBLISH_MS = 60 * 60_000; // refresh well inside the 48 h record lifetime

// Sealed index record: our ack for the peer, then [seq, manifest hash] per pending envelope.
const Index = z.strictObject({
  v: z.literal(1),
  ack: z.number().int().nonnegative(),
  items: z.array(z.tuple([z.number().int().positive(), z.string().regex(/^[A-Za-z0-9_-]{43}$/)])).max(MAX_ITEMS),
});

export class DhtMailbox {
  private readonly dht: DHT;
  private readonly host: TransportHost;
  private readonly connected: (deviceId: string) => boolean;
  private readonly intervalMs: number;
  private readonly published = new Map<string, { sig: string; at: number }>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(dht: DHT, host: TransportHost, connected: (deviceId: string) => boolean, intervalMs: number) {
    this.dht = dht;
    this.host = host;
    this.connected = connected;
    this.intervalMs = intervalMs;
  }

  start(): void {
    this.timer = setInterval(() => this.round(), this.intervalMs);
    this.round();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** Sync now instead of waiting for the next interval (e.g. after the machine wakes from sleep). */
  poke(): void {
    this.round();
  }

  private round() {
    if (this.stopped || this.running) return;
    const peers = this.host.livePeers().filter((p) => p.state === 'active' && !this.connected(p.device_id));
    this.running = Promise.all(peers.map((p) => this.sync(p))).then(
      () => {
        this.running = undefined;
      },
      () => {
        this.running = undefined;
      },
    );
  }

  // Fetch first, so the ack we publish already covers what just arrived.
  private async sync(peer: PeerRow) {
    const keys = this.host.mailboxKeys(peer);
    for (const [what, step] of [
      ['fetch from', () => this.fetch(peer, keys.in)],
      ['publish for', () => this.publish(peer, keys.out)],
    ] as const) {
      if (this.stopped) return;
      try {
        await step();
      } catch (e) {
        this.host.log(`mailbox ${what} ${peer.device_id} failed: ${(e as Error).message}`);
      }
    }
  }

  private async publish(peer: PeerRow, keys: MailboxKeys) {
    const pending = this.host.pendingEnvelopes(peer.device_id).slice(0, MAX_ITEMS);
    const ack = this.host.recvSeqOf(peer.device_id);
    const sig = JSON.stringify([ack, pending.map((p) => p.seq)]);
    const last = this.published.get(peer.device_id);
    if (last?.sig === sig && Date.now() - last.at < REPUBLISH_MS) return;
    const items = await Promise.all(pending.map(async (p): Promise<[number, string]> => [p.seq, toB64(await this.putItem(keys.boxKey, p.body))]));
    const value = mailboxSeal(keys.boxKey, Buffer.from(JSON.stringify({ v: 1, ack, items })));
    await this.dht.mutablePut(keys.keyPair, value, { seq: Date.now() });
    this.published.set(peer.device_id, { sig, at: Date.now() });
    this.host.audit('mailbox_published', peer.device_id, { ack, items: items.length });
  }

  /** Seals one envelope and stores it as chunks plus a manifest of their hashes; returns the manifest hash. */
  private async putItem(boxKey: Uint8Array, body: string): Promise<Buffer> {
    const sealed = mailboxSeal(boxKey, Buffer.from(body));
    const chunks: Buffer[] = [];
    for (let i = 0; i < sealed.length; i += CHUNK_BYTES) chunks.push(sealed.subarray(i, i + CHUNK_BYTES));
    if (chunks.length > MAX_CHUNKS) throw new Error(`envelope too large for the DHT mailbox (${sealed.length} bytes)`);
    const hashes = await Promise.all(chunks.map(async (c) => (await this.dht.immutablePut(c)).hash));
    return (await this.dht.immutablePut(Buffer.concat(hashes))).hash;
  }

  private async fetch(peer: PeerRow, keys: MailboxKeys) {
    const rec = await this.dht.mutableGet(keys.keyPair.publicKey, { latest: true });
    if (!rec) return;
    let index: z.infer<typeof Index>;
    try {
      index = Index.parse(JSON.parse(Buffer.from(mailboxOpen(keys.boxKey, rec.value)).toString('utf8')));
    } catch {
      this.host.audit('security.mailbox_rejected', peer.device_id, null);
      return;
    }
    this.host.ackedByPeer(peer.device_id, index.ack);
    let received = 0;
    for (const [seq, manifest] of index.items) {
      if (this.stopped) return;
      if (seq <= this.host.recvSeqOf(peer.device_id)) continue;
      // Anything missing or unreadable stops the round, so envelopes are never processed out of order.
      const body = await this.getItem(keys.boxKey, Buffer.from(manifest, 'base64url'));
      if (body === null) break;
      let item: MailboxItem;
      try {
        const env = JSON.parse(body) as Envelope;
        item = MailboxItem.parse({ id: env.id, kind: 'envelope', envelope: env });
      } catch {
        this.host.audit('security.mailbox_rejected', peer.device_id, { seq });
        break;
      }
      const r = this.host.handleItem(item, peer.device_id);
      if (!r.ok && !r.permanent) break;
      received++;
    }
    if (received) this.host.audit('mailbox_fetched', peer.device_id, { items: received });
  }

  private async getItem(boxKey: Uint8Array, manifestHash: Buffer): Promise<string | null> {
    const manifest = await this.dht.immutableGet(manifestHash);
    if (!manifest || manifest.value.length === 0 || manifest.value.length % 32) return null;
    const hashes = Array.from({ length: manifest.value.length / 32 }, (_, i) => manifest.value.subarray(i * 32, (i + 1) * 32));
    const chunks = await Promise.all(hashes.map((h) => this.dht.immutableGet(h)));
    if (chunks.some((c) => !c)) return null;
    try {
      return Buffer.from(mailboxOpen(boxKey, Buffer.concat(chunks.map((c) => c!.value)))).toString('utf8');
    } catch {
      return null;
    }
  }
}
