import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MESSAGE_CONTENT_TYPE, type EnvelopeHeader } from '@agentmesh/protocol';
import {
  createInvite,
  createP2PInvite,
  fingerprint,
  generateIdentity,
  inviteKeys,
  joinMac,
  openEnvelope,
  parseInvite,
  redeemHash,
  redeemHashMatches,
  sas,
  sealEnvelope,
  sessionKeys,
  sodium,
  verifyBundle,
  verifyJoinMac,
  verifyObject,
  signObject,
} from '../src/index.ts';

const hex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const toHex = (u: Uint8Array) => Buffer.from(u).toString('hex');

test('libsodium Ed25519 matches RFC 8032 test vector 1', () => {
  const kp = sodium.crypto_sign_seed_keypair(hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'));
  assert.equal(toHex(kp.publicKey), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  const sig = sodium.crypto_sign_detached(new Uint8Array(), kp.privateKey);
  assert.equal(
    toHex(sig),
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  );
});

test('libsodium X25519 matches RFC 7748 section 6.1 vector', () => {
  const aliceSk = hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const bobPk = hex('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  assert.equal(toHex(sodium.crypto_scalarmult_base(aliceSk)), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(toHex(sodium.crypto_scalarmult(aliceSk, bobPk)), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
});

test('identity bundle is self-signed and tamper-evident', () => {
  const id = generateIdentity('Alice');
  assert.ok(verifyBundle(id.signed));
  assert.equal(verifyBundle({ ...id.signed, bundle: { ...id.signed.bundle, name: 'Mallory' } }), false);
  const other = generateIdentity('Bob');
  // Swapping in another device's kx key under the same signature must fail.
  assert.equal(verifyBundle({ ...id.signed, bundle: { ...id.signed.bundle, kxPub: other.signed.bundle.kxPub } }), false);
  // A deviceId not derived from the signing key must fail even with a valid signature.
  const forged = { ...id.signed.bundle, deviceId: other.signed.bundle.deviceId };
  assert.equal(verifyBundle({ bundle: forged, sig: signObject(forged, id.signSk) }), false);
});

test('invite token round-trips and rejects malformed input', () => {
  const alice = generateIdentity('Alice');
  const inv = createInvite(fingerprint(alice.signed.bundle));
  assert.deepEqual(parseInvite(inv.token), { version: 1, pairId: inv.pairId, secret: inv.secret, inviterFp: inv.inviterFp });
  const p2p = createP2PInvite(alice.signed.bundle.signPub);
  assert.deepEqual(parseInvite(p2p.token), { version: 2, pairId: p2p.pairId, secret: p2p.secret, inviterSignPub: alice.signed.bundle.signPub });
  assert.throws(() => parseInvite('amp3.' + inv.token.slice(5)), /malformed/);
  assert.throws(() => parseInvite(inv.token.slice(0, -1)), /malformed/);
  assert.throws(() => parseInvite(inv.token + 'A'), /malformed/);
  assert.throws(() => parseInvite('amp1.' + '!'.repeat(107)), /malformed/);
});

test('invite keys: relay hash verifies token, join MAC binds joiner bundle', () => {
  const alice = generateIdentity('Alice');
  const bob = generateIdentity('Bob');
  const mallory = generateIdentity('Mallory');
  const inv = createInvite(fingerprint(alice.signed.bundle));
  const { redeemToken, macKey } = inviteKeys(inv.secret);
  assert.ok(redeemHashMatches(redeemToken, redeemHash(redeemToken)));
  assert.equal(redeemHashMatches(inviteKeys(createInvite(inv.inviterFp).secret).redeemToken, redeemHash(redeemToken)), false);

  const mac = joinMac(macKey, inv.pairId, bob.signed);
  assert.ok(verifyJoinMac(macKey, inv.pairId, bob.signed, mac));
  // Relay substitutes Mallory's bundle but cannot recompute the MAC.
  assert.equal(verifyJoinMac(macKey, inv.pairId, mallory.signed, mac), false);
  assert.equal(verifyJoinMac(inviteKeys(createInvite(inv.inviterFp).secret).macKey, inv.pairId, bob.signed, mac), false);
});

test('SAS is identical on both sides and changes with any input', () => {
  const a = fingerprint(generateIdentity('A').signed.bundle);
  const b = fingerprint(generateIdentity('B').signed.bundle);
  const c = fingerprint(generateIdentity('C').signed.bundle);
  const pairId = '00112233445566778899aabbccddeeff';
  assert.match(sas(pairId, a, b), /^\d{3} \d{3}$/);
  assert.equal(sas(pairId, a, b), sas(pairId, a, b));
  assert.notEqual(sas(pairId, a, b), sas(pairId, a, c));
});

function pairSetup() {
  const alice = generateIdentity('Alice');
  const bob = generateIdentity('Bob');
  const pairId = createInvite(fingerprint(alice.signed.bundle)).pairId;
  const ka = sessionKeys(alice.signed.bundle, alice.kxSk, bob.signed.bundle, pairId);
  const kb = sessionKeys(bob.signed.bundle, bob.kxSk, alice.signed.bundle, pairId);
  const header: EnvelopeHeader = {
    v: 1,
    id: randomUUID(),
    pairId,
    from: alice.signed.bundle.deviceId,
    to: bob.signed.bundle.deviceId,
    seq: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    contentType: MESSAGE_CONTENT_TYPE,
  };
  return { alice, bob, pairId, ka, kb, header };
}

test('session keys are directional and agree across peers', () => {
  const { ka, kb } = pairSetup();
  assert.deepEqual(ka.tx, kb.rx);
  assert.deepEqual(ka.rx, kb.tx);
  assert.notDeepEqual(ka.tx, ka.rx);
});

test('session keys differ per pairing epoch', () => {
  const { alice, bob, ka } = pairSetup();
  const other = sessionKeys(alice.signed.bundle, alice.kxSk, bob.signed.bundle, 'ffeeddccbbaa99887766554433221100');
  assert.notDeepEqual(ka.tx, other.tx);
});

test('envelope seals and opens; ciphertext hides plaintext', () => {
  const { ka, kb, header } = pairSetup();
  const env = sealEnvelope(header, { type: 'text', text: 'hello bob' }, ka.tx);
  assert.ok(!JSON.stringify(env).includes('hello bob'));
  assert.deepEqual(openEnvelope(env, kb.rx), { type: 'text', text: 'hello bob' });
});

test('envelope rejects tampering of ciphertext, nonce and every bound header field', () => {
  const { ka, kb, header } = pairSetup();
  const env = sealEnvelope(header, { type: 'text', text: 'hello' }, ka.tx);
  const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  const variants = [
    { ...env, ct: flip(env.ct) },
    { ...env, nonce: flip(env.nonce) },
    { ...env, seq: 2 },
    { ...env, id: randomUUID() },
    { ...env, from: env.to, to: env.from },
    { ...env, pairId: 'ffeeddccbbaa99887766554433221100' },
    { ...env, expiresAt: env.expiresAt + 1 },
    { ...env, createdAt: env.createdAt - 1 },
  ];
  for (const v of variants) assert.throws(() => openEnvelope(v, kb.rx));
});

test('envelope rejects wrong key and reflection back to sender', () => {
  const { ka, header } = pairSetup();
  const env = sealEnvelope(header, { type: 'text', text: 'hello' }, ka.tx);
  // Sender's own rx key must not open its own tx traffic (reflection attack).
  assert.throws(() => openEnvelope(env, ka.rx));
  assert.throws(() => openEnvelope(env, sodium.randombytes_buf(32)));
});

test('signObject / verifyObject reject other keys and modified statements', () => {
  const a = generateIdentity('A');
  const b = generateIdentity('B');
  const stmt = { t: 'x', n: 1 };
  const sig = signObject(stmt, a.signSk);
  assert.ok(verifyObject(stmt, sig, a.signed.bundle.signPub));
  assert.ok(verifyObject({ n: 1, t: 'x' }, sig, a.signed.bundle.signPub), 'canonical key order');
  assert.equal(verifyObject({ t: 'x', n: 2 }, sig, a.signed.bundle.signPub), false);
  assert.equal(verifyObject(stmt, sig, b.signed.bundle.signPub), false);
  assert.equal(verifyObject(stmt, 'garbage', a.signed.bundle.signPub), false);
});
