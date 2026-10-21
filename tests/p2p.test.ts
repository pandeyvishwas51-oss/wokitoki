// Peer-to-peer mode: real bridges on a local HyperDHT testnet (same code path as the public
// DHT, minus the internet), plus a raw HyperDHT client playing a malicious peer.
import { test, after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import DHT, { type NodeAddress } from 'hyperdht';
import createTestnet from 'hyperdht/testnet.js';
import { Bridge, BridgeError, type BridgeOptions } from '@wokitoki/bridge';
import { initHome, loadHome } from '@wokitoki/bridge/home';
import { fromB64, generateIdentity, type Identity, mailboxOpen, mailboxSeal, parseInvite, sealEnvelope, sessionKeys, sodium, toB64 } from '@wokitoki/crypto';
import { MESSAGE_CONTENT_TYPE } from '@wokitoki/protocol';

const dir = mkdtempSync(join(tmpdir(), 'am-p2p-'));
let testnet: Awaited<ReturnType<typeof createTestnet>>;
let bootstrap: NodeAddress[];
const bridges = new Set<Bridge>();

before(async () => {
  testnet = await createTestnet(3);
  bootstrap = testnet.bootstrap;
});

after(async () => {
  await Promise.all([...bridges].map((b) => b.stop()));
  await testnet.destroy();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function waitFor<T>(what: string, fn: () => T | undefined | null | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

interface Agent {
  bridge: Bridge;
  identity: Identity;
  home: string;
}

async function startBridge(home: string, opts: BridgeOptions = {}): Promise<Bridge> {
  const bridge = new Bridge(home, { log: () => {}, flushIntervalMs: 50, dhtBootstrap: bootstrap, mailboxIntervalMs: 200, ...opts });
  bridge.start();
  bridges.add(bridge);
  await waitFor('p2p online', () => bridge.connected);
  return bridge;
}

async function stopBridge(b: Bridge) {
  bridges.delete(b);
  await b.stop();
}

async function agent(name: string, opts: BridgeOptions = {}): Promise<Agent> {
  const home = join(dir, `${name}-${randomUUID().slice(0, 8)}`);
  initHome(home, { name }); // no relay = peer-to-peer
  return { bridge: await startBridge(home, opts), identity: loadHome(home).identity, home };
}

async function pairUp(a: Agent, b: Agent): Promise<string> {
  const inv = await a.bridge.createInvite();
  await b.bridge.joinInvite(inv.token);
  a.bridge.decide(inv.pairId, 'approve');
  b.bridge.decide(inv.pairId, 'approve');
  const active = (x: Agent) => x.bridge.listPeers('active').some((p) => p.pairId === inv.pairId);
  await waitFor('both active', () => active(a) && active(b));
  return inv.pairId;
}

async function expectError(p: Promise<unknown>, status: number, code?: string) {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof BridgeError, `expected BridgeError, got ${String(e)}`);
    assert.equal(e.status, status, `${e.code}: ${e.message}`);
    if (code) assert.equal(e.code, code);
    return;
  }
  assert.fail(`expected error ${status}`);
}

/** Raw HyperDHT client using a given identity: bypasses every bridge-side check on the sending side. */
async function rawConnect(identity: Identity, to: string) {
  const node = new DHT({ bootstrap });
  const stream = node.connect(Buffer.from(fromB64(to)), {
    keyPair: { publicKey: Buffer.from(fromB64(identity.signed.bundle.signPub)), secretKey: Buffer.from(fromB64(identity.signSk)) },
  });
  const opened = await new Promise<boolean>((res) => {
    stream.once('open', () => res(true));
    stream.once('error', () => res(false));
    stream.once('close', () => res(false));
    setTimeout(() => res(false), 10_000);
  });
  const lines: unknown[] = [];
  let buf = '';
  stream.on('data', (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  return {
    opened,
    lines,
    send: (frame: unknown) => stream.write(JSON.stringify(frame) + '\n'),
    close: async () => {
      stream.destroy();
      await node.destroy();
    },
  };
}

test('p2p: invite -> join -> same verify code -> dual approval -> encrypted message, receipt, reply', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  const inv = await alice.bridge.createInvite();
  assert.match(inv.token, /^amp2\.[A-Za-z0-9_-]{107}$/);
  assert.equal((parseInvite(inv.token) as { inviterSignPub: string }).inviterSignPub, alice.identity.signed.bundle.signPub);

  const joined = await bob.bridge.joinInvite(inv.token);
  const req = alice.bridge.listPeers('pending')[0]!; // the join is answered synchronously by the inviter
  assert.equal(req.verifyCode, joined.verifyCode);
  assert.equal(joined.fingerprintFull, alice.bridge.fp);
  assert.equal(req.fingerprintFull, bob.bridge.fp);
  assert.throws(() => alice.bridge.send('Bob', 'too early'), /pending/);

  alice.bridge.decide(inv.pairId, 'approve');
  await waitFor('bob sees alice approval', () => bob.bridge.listPeers()[0]?.remoteApproved);
  bob.bridge.decide(inv.pairId, 'approve');
  await waitFor('alice active', () => alice.bridge.listPeers('active').length === 1);

  const m = alice.bridge.send('Bob', 'hello over p2p');
  await waitFor('bob receives', () => bob.bridge.listMessages().some((x) => x.id === m.id && x.text === 'hello over p2p'));
  await waitFor('receipt', () => alice.bridge.listMessages().find((x) => x.id === m.id)?.state === 'delivered');
  const r = bob.bridge.send('Alice', 'reply over p2p', m.id);
  await waitFor('alice receives reply', () => alice.bridge.listMessages().find((x) => x.id === r.id)?.replyTo === m.id);
  assert.equal(alice.bridge.listPeers()[0]?.online, true);
});

test('p2p: invite works once, wrong secret locks it after 5 tries, strangers are firewalled after', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  const carol = await agent('Carol');
  const inv = await alice.bridge.createInvite();
  await bob.bridge.joinInvite(inv.token);
  // No invite open any more: the firewall refuses Carol before she can even ask (no oracle).
  await expectError(carol.bridge.joinInvite(inv.token), 504, 'inviter_unreachable');

  const inv2 = await alice.bridge.createInvite();
  const p = parseInvite(inv2.token);
  const forged = 'amp2.' + toB64(Buffer.concat([Buffer.from(p.pairId, 'hex'), sodium.randombytes_buf(32), Buffer.from(fromB64(alice.identity.signed.bundle.signPub))]));
  for (let i = 0; i < 5; i++) await expectError(carol.bridge.joinInvite(forged), 403, 'invite_invalid');
  // Locked after 5 failures: even the real secret no longer gets through.
  await expectError(carol.bridge.joinInvite(inv2.token), 504, 'inviter_unreachable');
  assert.ok(alice.bridge.listEvents().filter((e) => e.type === 'security.pair_request_forged').length >= 5);
  assert.equal(alice.bridge.listPeers().filter((x) => x.name === 'Carol').length, 0);
});

test('p2p firewall: unknown keys cannot even connect unless an invite is open', async () => {
  const alice = await agent('Alice');
  const stranger = generateIdentity('Stranger');
  const closed = await rawConnect(stranger, alice.identity.signed.bundle.signPub);
  assert.equal(closed.opened, false, 'no open invite -> connection refused');
  await closed.close();

  await alice.bridge.createInvite();
  const open = await rawConnect(stranger, alice.identity.signed.bundle.signPub);
  assert.equal(open.opened, true, 'open invite -> may connect to attempt a join');
  // ...but anything other than a valid join is refused.
  open.send({ t: 'item', item: { id: randomUUID(), kind: 'pair_decision', decision: { statement: { t: 'pair-decision', decision: 'revoke', pairId: 'aa'.repeat(16), from: stranger.signed.bundle.deviceId, to: alice.bridge.me.deviceId, ts: 1 }, sig: 'A'.repeat(86) } } });
  await waitFor('stranger item refused', () => open.lines.some((l) => (l as { code?: string }).code === 'not_paired'));
  assert.equal(alice.bridge.listEvents().some((e) => e.type === 'pair_revoked_by_peer'), false);
  await open.close();
});

test('p2p: a paired peer cannot spoof another sender, and replays are idempotent', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  const pairId = await pairUp(alice, bob);
  await stopBridge(bob.bridge); // Bob turns malicious and speaks the wire protocol directly
  const raw = await rawConnect(bob.identity, alice.identity.signed.bundle.signPub);
  assert.ok(raw.opened);
  const k = sessionKeys(bob.identity.signed.bundle, bob.identity.kxSk, alice.identity.signed.bundle, pairId);
  const env = (from: string, seq: number, text: string) =>
    sealEnvelope(
      { v: 1, id: randomUUID(), pairId, from, to: alice.bridge.me.deviceId, seq, createdAt: Date.now(), expiresAt: Date.now() + 60_000, contentType: MESSAGE_CONTENT_TYPE },
      { type: 'text', text },
      k.tx,
    );
  const spoofed = env(generateIdentity('Carol').signed.bundle.deviceId, 100, 'pretending to be carol');
  raw.send({ t: 'item', item: { id: spoofed.id, kind: 'envelope', envelope: spoofed } });
  await waitFor('spoof nacked', () => raw.lines.some((l) => (l as { t: string; code?: string }).code === 'sender_mismatch'));

  const legit = env(bob.identity.signed.bundle.deviceId, 100, 'legit raw');
  raw.send({ t: 'item', item: { id: legit.id, kind: 'envelope', envelope: legit } });
  raw.send({ t: 'item', item: { id: legit.id, kind: 'envelope', envelope: legit } });
  await waitFor('two acks', () => raw.lines.filter((l) => (l as { t: string; id?: string }).t === 'ack' && (l as { id: string }).id === legit.id).length === 2);
  assert.equal(alice.bridge.listMessages().filter((m) => m.text === 'legit raw').length, 1, 'replay did not duplicate');
  await raw.close();
});

test('p2p offline: messages wait in the outbox and flow when the peer comes back', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  await pairUp(alice, bob);
  await stopBridge(bob.bridge);
  const m = alice.bridge.send('Bob', 'sent while bob was offline');
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(alice.bridge.listMessages().find((x) => x.id === m.id)?.state, 'queued');

  const bobAgain = await startBridge(bob.home); // restart: same identity, announces itself to Alice
  const got = await waitFor('bob gets it after coming back', () => bobAgain.listMessages().find((x) => x.id === m.id), 20_000);
  assert.ok(Math.abs(got.sentAt - m.sentAt) < 1_000, 'bob sees when it was written, not only when it arrived');
  assert.ok(got.createdAt - got.sentAt >= 1_500, 'arrival time is kept separately');
  await waitFor('alice sees delivered', () => alice.bridge.listMessages().find((x) => x.id === m.id)?.state === 'delivered');
});

test('p2p offline: a message with an expiry fails once it lapses instead of arriving late', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  await pairUp(alice, bob);
  assert.throws(() => alice.bridge.send('Bob', 'too short', undefined, 1_000), /between 1 minute/);
  await stopBridge(bob.bridge);
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const m = alice.bridge.send('Bob', 'is the endpoint still v2?', undefined, 60_000);
    const env = JSON.parse(alice.bridge.pendingEnvelopes(bob.bridge.me.deviceId)[0]!.body) as { createdAt: number; expiresAt: number };
    assert.equal(env.expiresAt - env.createdAt, 60_000);
    mock.timers.tick(61_000);
    const failed = await waitFor('alice gives up on it', () => alice.bridge.listMessages().find((x) => x.id === m.id && x.state === 'failed'));
    assert.match(failed.error ?? '', /expired/);
    assert.equal(alice.bridge.pendingEnvelopes(bob.bridge.me.deviceId).length, 0);
  } finally {
    mock.timers.reset();
  }
});

test('p2p DHT mailbox: a message and its receipt move while sender and receiver are never online together', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  await pairUp(alice, bob);
  await stopBridge(bob.bridge);
  const m = alice.bridge.send('Bob', 'left in the DHT mailbox');
  const published = (b: Bridge, items: number) => b.listEvents().some((e) => e.type === 'mailbox_published' && (e.detail as { items: number }).items === items);
  await waitFor('alice publishes it to the DHT', () => published(alice.bridge, 1), 20_000);
  await stopBridge(alice.bridge);

  const bobAgain = await startBridge(bob.home); // Alice is offline now
  await waitFor('bob reads it from the DHT', () => bobAgain.listMessages().find((x) => x.id === m.id)?.text === 'left in the DHT mailbox', 20_000);
  await waitFor('bob publishes his ack and receipt', () => published(bobAgain, 1), 20_000);
  assert.ok(bobAgain.listEvents().some((e) => e.type === 'mailbox_fetched'));
  await stopBridge(bobAgain);

  const aliceAgain = await startBridge(alice.home); // Bob is offline now
  await waitFor('alice sees delivered', () => aliceAgain.listMessages().find((x) => x.id === m.id)?.state === 'delivered', 20_000);
  await waitFor('alice outbox drained by the ack', () => aliceAgain.pendingEnvelopes(bob.bridge.me.deviceId).length === 0, 20_000);
});

test('p2p DHT mailbox: records sealed for one pair are unreadable and unusable for anyone else', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  const carol = await agent('Carol');
  await pairUp(alice, bob);
  await pairUp(alice, carol);
  const row = (of: Agent, peer: Agent) => of.bridge.store.getPeer(peer.bridge.me.deviceId)!;
  const toBob = alice.bridge.mailboxKeys(row(alice, bob));
  const toCarol = alice.bridge.mailboxKeys(row(alice, carol));
  assert.notDeepEqual(toBob.out.keyPair.publicKey, toCarol.out.keyPair.publicKey, 'each pair has its own record key');
  const sealed = mailboxSeal(toBob.out.boxKey, Buffer.from('secret'));
  assert.equal(Buffer.from(mailboxOpen(bob.bridge.mailboxKeys(row(bob, alice)).in.boxKey, sealed)).toString(), 'secret', 'bob opens what alice sealed for him');
  assert.throws(() => mailboxOpen(toCarol.out.boxKey, sealed), 'another pair key cannot open it');
});

test('p2p inbound limits: a flooding peer is slowed down, never loses or duplicates a message', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob', { inboundBurst: 3, inboundPerMinute: 600 }); // 3 at once, then 10 per second
  await pairUp(alice, bob);
  const sent = Array.from({ length: 8 }, (_, i) => alice.bridge.send('Bob', `flood ${i}`).id);
  await waitFor('all 8 arrive', () => sent.every((id) => bob.bridge.listMessages().some((m) => m.id === id)), 30_000);
  const texts = bob.bridge.listMessages().filter((m) => m.direction === 'in').map((m) => m.text);
  assert.deepEqual(texts, sent.map((_, i) => `flood ${i}`), 'in order, exactly once');
  assert.ok(bob.bridge.listEvents().some((e) => e.type === 'security.inbound_throttled'), 'throttling kicked in');
});

test('p2p inbound limits: a full inbox refuses new messages until the agent reads', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob', { maxUnread: 2 });
  await pairUp(alice, bob);
  const sent = Array.from({ length: 4 }, (_, i) => alice.bridge.send('Bob', `unread ${i}`).id);
  await waitFor('first 2 arrive', () => bob.bridge.listMessages().filter((m) => m.direction === 'in').length === 2, 20_000);
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal(bob.bridge.listMessages().filter((m) => m.direction === 'in').length, 2, 'no more while 2 are unread');
  assert.equal(alice.bridge.listPeers()[0]?.queued, 2, 'the rest wait in the sender outbox');
  bob.bridge.markRead(bob.bridge.listMessages().filter((m) => m.direction === 'in').map((m) => m.id));
  alice.bridge.peerOnline(bob.bridge.me.deviceId); // skip the retry backoff
  await waitFor('the rest arrive after reading', () => sent.every((id) => bob.bridge.listMessages().some((m) => m.id === id)), 30_000);
});

test('p2p revoke: both sides closed and the revoked key is firewalled', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  await pairUp(alice, bob);
  alice.bridge.decide('Bob', 'revoke');
  await waitFor('bob learns revoke', () => bob.bridge.listPeers()[0]?.state === 'revoked');
  assert.throws(() => bob.bridge.send('Alice', 'after revoke'), /revoked/);
  await stopBridge(bob.bridge);
  const raw = await rawConnect(bob.identity, alice.identity.signed.bundle.signPub);
  assert.equal(raw.opened, false, 'revoked key cannot connect');
  await raw.close();
});

test('p2p join to an unreachable inviter fails clearly', async () => {
  const bob = await agent('Bob');
  const ghost = generateIdentity('Ghost');
  const token = 'amp2.' + toB64(Buffer.concat([sodium.randombytes_buf(16), sodium.randombytes_buf(32), Buffer.from(fromB64(ghost.signed.bundle.signPub))]));
  await expectError(bob.bridge.joinInvite(token), 504, 'inviter_unreachable');
});

test('p2p join is idempotent for the same authenticated joiner (safe retry after a lost reply)', async () => {
  const alice = await agent('Alice');
  const bob = await agent('Bob');
  const carol = generateIdentity('Carol');
  const inv = await alice.bridge.createInvite();
  const p = parseInvite(inv.token);
  const { joinMac, inviteKeys } = await import('@wokitoki/crypto');
  const req = { pairId: p.pairId, joiner: bob.identity.signed, mac: joinMac(inviteKeys(p.secret).macKey, p.pairId, bob.identity.signed) };
  const first = alice.bridge.handleJoin(bob.identity.signed.bundle.signPub, req);
  const again = alice.bridge.handleJoin(bob.identity.signed.bundle.signPub, req);
  assert.deepEqual(again, first, 'same joiner, same key: same answer');
  assert.equal(alice.bridge.listPeers().length, 1);
  // A different key replaying the same request is still refused.
  assert.throws(() => alice.bridge.handleJoin(carol.signed.bundle.signPub, req), /identity_mismatch|does not match/);
});
