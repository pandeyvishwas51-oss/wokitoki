// Relay transport: outbound HTTPS + WebSocket to a self-hosted WokiToki relay that
// stores ciphertext until the recipient acks it (works when peers are never online together).
import { z } from 'zod';
import { ServerFrame } from '@wokitoki/protocol';
import { signObject, type Invite } from '@wokitoki/crypto';
import { TransportError, type JoinRequest, type Transport, type TransportHost } from './transport.ts';
import type { OutboxRow, PeerRow } from './store.ts';

// Relay answers that retrying the same request can never fix.
const PERMANENT = new Set([400, 403, 404, 409, 410, 413, 423]);
const RECONNECT_MIN_MS = 250;

export class RelayTransport implements Transport {
  readonly kind = 'relay' as const;
  private readonly host: TransportHost;
  private readonly relayUrl: string;
  private readonly reconnectMaxMs: number;
  private readonly redeliverMs: number;
  private connected = false;
  private stopped = false;
  private ws?: WebSocket;
  private token?: string;
  private tokenPromise?: Promise<string>;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(host: TransportHost, relayUrl: string, reconnectMaxMs = 5_000, redeliverMs = 15_000) {
    this.host = host;
    this.relayUrl = relayUrl.replace(/\/$/, '');
    this.reconnectMaxMs = reconnectMaxMs;
    this.redeliverMs = redeliverMs;
  }

  start(): void {
    this.loop = this.connectLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ws?.close();
    this.wake?.();
    await this.loop;
  }

  online(): boolean {
    return this.connected;
  }

  details() {
    return { network: 'relay', relayUrl: this.relayUrl };
  }

  isPeerConnected(): null {
    return null;
  }

  disconnect(): void {}

  async publishInvite(pairId: string, redeemHash: string, expiresAt: number): Promise<void> {
    await this.api('/v1/invites', { pairId, redeemHash, expiresAt });
  }

  async redeem(_invite: Invite, req: JoinRequest): Promise<unknown> {
    return (await this.api<{ inviter: unknown }>('/v1/invites/redeem', req)).inviter;
  }

  async deliver(_peer: PeerRow, row: OutboxRow): Promise<void> {
    const body = JSON.parse(row.body) as unknown;
    if (row.kind === 'envelope') await this.api('/v1/envelopes', { envelope: body });
    else await this.api('/v1/pairs/decision', body);
  }

  private async api<T = unknown>(path: string, body: unknown, auth = true): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (auth) headers.authorization = `Bearer ${await this.getToken()}`;
      let res: Response;
      try {
        res = await fetch(this.relayUrl + path, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      } catch (e) {
        throw new TransportError(0, 'relay_unreachable', `relay unreachable (${this.relayUrl}): ${(e as Error).message}`, false);
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (res.status === 401 && auth && attempt === 0) {
        this.token = undefined;
        continue;
      }
      if (!res.ok) {
        throw new TransportError(res.status, data.error ?? `http_${res.status}`, data.message ?? `relay returned ${res.status}`, PERMANENT.has(res.status));
      }
      return data as T;
    }
  }

  private getToken(): Promise<string> {
    if (this.token) return Promise.resolve(this.token);
    this.tokenPromise ??= (async () => {
      try {
        const deviceId = this.host.me.deviceId;
        await this.api('/v1/devices', this.host.signedBundle, false);
        const { challenge } = await this.api<{ challenge: string }>('/v1/auth/challenge', { deviceId }, false);
        const sig = signObject({ t: 'agentmesh-auth-v1', challenge, deviceId }, this.host.signSk);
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
        this.host.log(`relay connect failed: ${(e as Error).message}`);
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
      delay = Math.min(delay * 2, this.reconnectMaxMs);
    }
  }

  /** Resolves when the socket closes; true if it reached the authenticated `ready` state. */
  private runSocket(token: string): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.relayUrl.replace(/^http/, 'ws') + '/v1/ws');
      this.ws = ws;
      let ready = false;
      let watchdog: NodeJS.Timeout | undefined;
      // The relay pushes every queued item at once and resends unacked ones only on a new connection. Per peer,
      // items must still be handled in order, like on the other transports: once one is refused for now
      // (throttled, inbox full), later envelopes from that peer stay unacked too. Otherwise one of them moves
      // the seq high-water mark past the refused envelope, and its redelivery is dropped as a duplicate.
      // Reconnecting after redeliverMs makes the relay resend everything unacked, in order.
      // ponytail: one reconnect retries every held peer; a relay "resend" frame would avoid re-pushing the rest.
      const held = new Set<string>();
      let redeliver: NodeJS.Timeout | undefined;
      const finish = () => {
        clearTimeout(watchdog);
        clearTimeout(redeliver);
        this.connected = false;
        resolve(ready);
      };
      // Relay pings every 15s; silence means a dead path (sleep, NAT timeout). Armed from the start, so a
      // connect attempt that hangs ends too; resolving here does not depend on a close event arriving.
      const kick = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          ws.close();
          finish();
        }, 45_000);
      };
      kick();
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
          this.host.audit('relay_item_invalid');
          if (typeof id === 'string' && z.uuid().safeParse(id).success) ws.send(JSON.stringify({ t: 'ack', id }));
          return;
        }
        const f = frame.data;
        if (f.t === 'ready') {
          ready = true;
          this.connected = true;
          this.host.audit('relay_connected');
          this.host.transportReady();
        } else if (f.t === 'item') {
          const from = f.item.kind === 'envelope' ? f.item.envelope.from : undefined;
          if (from && held.has(from)) return; // waits for redelivery behind the refused one
          const r = this.host.handleItem(f.item);
          // Permanently refused items are acked too: the relay must not redeliver them forever.
          if (r.ok || r.permanent) ws.send(JSON.stringify({ t: 'ack', id: f.item.id }));
          else if (from) {
            held.add(from);
            redeliver ??= setTimeout(() => ws.close(), this.redeliverMs);
          }
        }
      };
      ws.onclose = (ev) => {
        if (ready && !this.stopped) this.host.audit('relay_disconnected', null, { code: ev.code });
        if (ev.code === 4401) this.token = undefined;
        finish();
      };
      ws.onerror = () => {
        // Usually a close event follows, but Node 22's WebSocket can skip it when the connection attempt itself
        // fails (relay down), which used to wedge this loop until restart. A failed attempt ends the round here.
        if (ws.readyState !== WebSocket.OPEN) finish();
      };
    });
  }
}
