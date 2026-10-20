// Property-based fuzzing (fast-check) of every parser that takes input from the network or from
// another local process: P2P frames, invites, AEAD envelopes, DHT mailbox records and the local
// control API. The property is always the same: hostile input is refused cleanly; it never crashes
// the process, never takes down the daemon and is never accepted as genuine.
// FUZZ_RUNS raises the number of cases per property (default 300) for longer local runs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { Bridge } from '@wokitoki/bridge';
import { startControlServer } from '@wokitoki/bridge/control';
import { initHome } from '@wokitoki/bridge/home';
import { generateIdentity, mailboxKeys, mailboxOpen, mailboxSeal, openEnvelope, parseInvite, sealEnvelope, sessionKeys } from '@wokitoki/crypto';
import { type EnvelopeHeader, MESSAGE_CONTENT_TYPE, P2PFrame, PROTOCOL_VERSION } from '@wokitoki/protocol';

const RUNS = Number(process.env.FUZZ_RUNS ?? 300);
const dir = mkdtempSync(join(tmpdir(), 'am-fuzz-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

test('P2P frames: arbitrary JSON is refused or parsed, never throws', () => {
  const kinds = new Set(['join', 'join_ok', 'join_err', 'item', 'ack', 'nack']);
  fc.assert(
    fc.property(fc.jsonValue(), (v) => {
      const r = P2PFrame.safeParse(v);
      if (r.success) assert.ok(kinds.has(r.data.t));
    }),
    { numRuns: RUNS },
  );
});

test('invites: any string or mutated invite parses to a well-formed invite or fails as malformed', () => {
  const valid = `amp2.${'A'.repeat(107)}`;
  const mutated = fc
    .tuple(fc.integer({ min: 0, max: valid.length - 1 }), fc.string({ unit: 'binary', minLength: 0, maxLength: 3 }))
    .map(([i, s]) => valid.slice(0, i) + s + valid.slice(i + 1));
  fc.assert(
    fc.property(fc.oneof(fc.string({ unit: 'binary' }), mutated), (token) => {
      try {
        const inv = parseInvite(token);
        assert.match(inv.pairId, /^[0-9a-f]{32}$/);
        assert.match(inv.secret, /^[A-Za-z0-9_-]{43}$/);
      } catch (e) {
        assert.match((e as Error).message, /^malformed invite/);
      }
    }),
    { numRuns: RUNS },
  );
});

test('envelopes: any change to the header, nonce or ciphertext is rejected', () => {
  const a = generateIdentity('Alice');
  const b = generateIdentity('Bob');
  const pairId = 'ab'.repeat(16);
  const tx = sessionKeys(a.signed.bundle, a.kxSk, b.signed.bundle, pairId).tx;
  const rx = sessionKeys(b.signed.bundle, b.kxSk, a.signed.bundle, pairId).rx;
  const header: EnvelopeHeader = {
    v: PROTOCOL_VERSION,
    id: randomUUID(),
    pairId,
    from: a.signed.bundle.deviceId,
    to: b.signed.bundle.deviceId,
    seq: 7,
    createdAt: 1_700_000_000_000,
    expiresAt: 1_700_000_600_000,
    contentType: MESSAGE_CONTENT_TYPE,
  };
  const env = sealEnvelope(header, { type: 'text', text: 'hello' }, tx);
  assert.deepEqual(openEnvelope(env, rx), { type: 'text', text: 'hello' }, 'the untouched envelope opens');

  const flip = (s: string, i: number, c: string) => (s[i % s.length] === c ? s : s.slice(0, i % s.length) + c + s.slice((i % s.length) + 1));
  const b64char = fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');
  const tampered = fc.oneof(
    fc.tuple(fc.nat(), b64char).map(([i, c]) => ({ ...env, ct: flip(env.ct, i, c) })),
    fc.tuple(fc.nat(), b64char).map(([i, c]) => ({ ...env, nonce: flip(env.nonce, i, c) })),
    fc.integer({ min: 1, max: 2 ** 40 }).filter((s) => s !== env.seq).map((seq) => ({ ...env, seq })),
    fc.nat().filter((t) => t !== env.createdAt).map((createdAt) => ({ ...env, createdAt })),
    fc.uuid().filter((id) => id !== env.id).map((id) => ({ ...env, id })),
  );
  fc.assert(
    fc.property(tampered, (bad) => {
      fc.pre(JSON.stringify(bad) !== JSON.stringify(env));
      assert.throws(() => openEnvelope(bad, rx));
    }),
    { numRuns: RUNS },
  );
});

test('DHT mailbox: random bytes and tampered records never open', () => {
  const { boxKey } = mailboxKeys(new Uint8Array(32).fill(9));
  const sealed = mailboxSeal(boxKey, Buffer.from(JSON.stringify({ v: 1, ack: 3, items: [] })));
  fc.assert(
    fc.property(
      fc.oneof(
        fc.uint8Array({ maxLength: 1200 }),
        fc.tuple(fc.nat({ max: sealed.length - 1 }), fc.integer({ min: 1, max: 255 })).map(([i, x]) => {
          const copy = Buffer.from(sealed);
          copy[i] = copy[i]! ^ x;
          return copy;
        }),
      ),
      (bytes) => {
        assert.throws(() => mailboxOpen(boxKey, bytes));
      },
    ),
    { numRuns: RUNS },
  );
});

test('control API: hostile requests get a JSON 4xx answer and the daemon keeps serving', async () => {
  const home = join(dir, 'home');
  initHome(home, { name: 'Fuzz' });
  const bridge = new Bridge(home, { log: () => {} }); // not started: no network, the API and store only
  const sock = process.platform === 'win32' ? `\\\\.\\pipe\\wokitoki-fuzz-${randomUUID()}` : join(dir, 'c.sock');
  const server = await startControlServer(bridge, sock, () => {});
  const call = (method: string, path: string, body?: string) =>
    new Promise<{ status: number; body: string }>((res, rej) => {
      const req = request({ socketPath: sock, method, path, headers: { 'content-type': 'application/json' } }, (r) => {
        let data = '';
        r.on('data', (c: Buffer) => (data += c.toString()));
        r.on('end', () => res({ status: r.statusCode ?? 0, body: data }));
      });
      req.on('error', rej);
      req.end(body);
    });
  try {
    // POST /invites takes no input worth fuzzing and, valid, waits 20 s for a network this daemon never joins.
    const route = fc.constantFrom('/invites/join', '/peers/decision', '/messages', '/messages/read', '/nope');
    const query = fc.constantFrom('/messages', '/peers', '/events', '/status', '/identity').chain((p) =>
      fc.string({ unit: 'binary', maxLength: 40 }).map((q) => `${p}?${new URLSearchParams({ limit: q, state: q, peer: q, unread: q })}`),
    );
    const body = fc.oneof(fc.jsonValue().map((v) => JSON.stringify(v)), fc.string({ unit: 'binary', maxLength: 300 }));
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.tuple(fc.constant('POST'), route, body), fc.tuple(fc.constant('GET'), query, fc.constant(undefined))), async ([method, path, b]) => {
        const r = await call(method, path, b);
        const answer = JSON.parse(r.body) as { error?: string }; // always a JSON answer
        // 503 p2p_offline is the deliberate answer when a valid request needs the network (this daemon is offline).
        assert.ok(r.status < 500 || (r.status === 503 && answer.error === 'p2p_offline'), `${method} ${path} ${b ?? ''} -> ${r.status} ${r.body}`);
      }),
      { numRuns: Math.min(RUNS, 200) },
    );
    assert.equal((await call('GET', '/status')).status, 200, 'daemon still serving');
  } finally {
    await new Promise((r) => server.close(r));
    bridge.store.close();
  }
});
