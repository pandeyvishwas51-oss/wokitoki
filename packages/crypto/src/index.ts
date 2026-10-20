// WokiToki cryptography. Every primitive comes from libsodium (audited);
// this module only composes documented libsodium constructions:
//   identity      Ed25519 (crypto_sign) + X25519 (crypto_kx)
//   invite keys   crypto_kdf (BLAKE2b) from a 256-bit invite secret
//   join proof    crypto_auth (HMAC-SHA512-256)
//   session keys  crypto_kx (X25519 + BLAKE2b) -> keyed BLAKE2b per pair epoch
//   messages      crypto_aead_xchacha20poly1305_ietf with canonical header as AD
// Known M1 limitation: static-key sessions, no forward secrecy (see docs/THREAT_MODEL.md).
import sodium from 'libsodium-wrappers';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  canonicalJson,
  type Bundle,
  type Envelope,
  type EnvelopeHeader,
  type SignedBundle,
  PROTOCOL_VERSION,
} from '@wokitoki/protocol';

await sodium.ready;

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

export const toB64 = (u: Uint8Array): string => Buffer.from(u).toString('base64url');
// Strict: Buffer's decoder ignores stray characters and unused trailing bits, so several strings could
// decode to the same bytes (a fuzz test found a ciphertext with two spellings). Only the canonical form is accepted.
export const fromB64 = (s: string): Uint8Array => {
  const bytes = new Uint8Array(Buffer.from(s, 'base64url'));
  if (Buffer.from(bytes).toString('base64url') !== s) throw new Error('invalid base64url: not in canonical form');
  return bytes;
};
const toHex = (u: Uint8Array): string => Buffer.from(u).toString('hex');

// Domain-separated BLAKE2b over fixed-length parts.
function hash(len: number, label: string, ...parts: Uint8Array[]): Uint8Array {
  return sodium.crypto_generichash(len, Buffer.concat([utf8.encode(`${label}\0`), ...parts]), null);
}

export interface Identity {
  signSk: string; // base64url Ed25519 secret key (64 bytes)
  kxSk: string; // base64url X25519 secret key (32 bytes)
  signed: SignedBundle;
}

export function deviceIdFor(signPub: Uint8Array): string {
  return toHex(hash(16, 'agentmesh-device-id-v1', signPub));
}

export function generateIdentity(name: string, now = Date.now()): Identity {
  const sign = sodium.crypto_sign_keypair();
  const kx = sodium.crypto_kx_keypair();
  const bundle: Bundle = {
    v: PROTOCOL_VERSION,
    deviceId: deviceIdFor(sign.publicKey),
    name,
    signPub: toB64(sign.publicKey),
    kxPub: toB64(kx.publicKey),
    createdAt: now,
  };
  return { signSk: toB64(sign.privateKey), kxSk: toB64(kx.privateKey), signed: { bundle, sig: signObject(bundle, toB64(sign.privateKey)) } };
}

export function signObject(value: unknown, signSk: string): string {
  return toB64(sodium.crypto_sign_detached(utf8.encode(canonicalJson(value)), fromB64(signSk)));
}

export function verifyObject(value: unknown, sig: string, signPub: string): boolean {
  try {
    return sodium.crypto_sign_verify_detached(fromB64(sig), utf8.encode(canonicalJson(value)), fromB64(signPub));
  } catch {
    return false;
  }
}

/** Bundle is self-signed and its deviceId is derived from its signing key. */
export function verifyBundle(signed: SignedBundle): boolean {
  const { bundle, sig } = signed;
  return deviceIdFor(fromB64(bundle.signPub)) === bundle.deviceId && verifyObject(bundle, sig, bundle.signPub);
}

/** 256-bit identity fingerprint over both public keys (hex). */
export function fingerprint(bundle: Bundle): string {
  return toHex(hash(32, 'agentmesh-fingerprint-v1', fromB64(bundle.signPub), fromB64(bundle.kxPub)));
}

/** Human display: first 128 bits in groups of 4 hex chars. */
export function formatFingerprint(fp: string): string {
  return (fp.slice(0, 32).match(/.{4}/g) ?? []).join(' ');
}

// --- Invites ---------------------------------------------------------------
// v1 (relay):  "amp1." + base64url(pairId[16] || secret[32] || inviterFingerprint[32])
//   The relay only ever sees sha256(redeemToken); macKey never leaves the endpoints, so a relay
//   cannot forge a join, and the fingerprint commitment lets the joiner detect key substitution.
// v2 (p2p):    "amp2." + base64url(pairId[16] || secret[32] || inviterSignPub[32])
//   The signing key is also the inviter's network address; the Noise handshake to it proves
//   possession of the matching secret key, so there is no rendezvous server to trust at all.

export type Invite =
  | { version: 1; pairId: string; secret: string; inviterFp: string }
  | { version: 2; pairId: string; secret: string; inviterSignPub: string };

export function createInvite(inviterFp: string): Extract<Invite, { version: 1 }> & { token: string } {
  const pairId = sodium.randombytes_buf(16);
  const secret = sodium.randombytes_buf(32);
  const token = 'amp1.' + toB64(Buffer.concat([pairId, secret, Buffer.from(inviterFp, 'hex')]));
  return { version: 1, pairId: toHex(pairId), secret: toB64(secret), inviterFp, token };
}

export function createP2PInvite(inviterSignPub: string): Extract<Invite, { version: 2 }> & { token: string } {
  const pairId = sodium.randombytes_buf(16);
  const secret = sodium.randombytes_buf(32);
  const token = 'amp2.' + toB64(Buffer.concat([pairId, secret, fromB64(inviterSignPub)]));
  return { version: 2, pairId: toHex(pairId), secret: toB64(secret), inviterSignPub, token };
}

export function parseInvite(token: string): Invite {
  const m = /^amp([12])\.([A-Za-z0-9_-]{107})$/.exec(token.trim());
  if (!m) throw new Error('malformed invite: expected amp1.<107 chars> or amp2.<107 chars>');
  const bytes = fromB64(m[2]!);
  const pairId = toHex(bytes.subarray(0, 16));
  const secret = toB64(bytes.subarray(16, 48));
  return m[1] === '1'
    ? { version: 1, pairId, secret, inviterFp: toHex(bytes.subarray(48, 80)) }
    : { version: 2, pairId, secret, inviterSignPub: toB64(bytes.subarray(48, 80)) };
}

export function inviteKeys(secret: string): { redeemToken: string; macKey: Uint8Array } {
  const master = fromB64(secret);
  return {
    redeemToken: toB64(sodium.crypto_kdf_derive_from_key(32, 1, 'AMinvite', master)),
    macKey: sodium.crypto_kdf_derive_from_key(32, 2, 'AMinvite', master),
  };
}

export function redeemHash(redeemToken: string): string {
  return createHash('sha256').update(fromB64(redeemToken)).digest('hex');
}

export function redeemHashMatches(redeemToken: string, expectedHex: string): boolean {
  const a = Buffer.from(redeemHash(redeemToken), 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const joinTranscript = (pairId: string, joiner: SignedBundle) =>
  utf8.encode(canonicalJson({ t: 'agentmesh-pair-join-v1', pairId, joiner }));

export function joinMac(macKey: Uint8Array, pairId: string, joiner: SignedBundle): string {
  return toB64(sodium.crypto_auth(joinTranscript(pairId, joiner), macKey));
}

export function verifyJoinMac(macKey: Uint8Array, pairId: string, joiner: SignedBundle, mac: string): boolean {
  try {
    return sodium.crypto_auth_verify(fromB64(mac), joinTranscript(pairId, joiner), macKey);
  } catch {
    return false;
  }
}

/** 6-digit short authentication string both humans compare out of band. */
export function sas(pairId: string, inviterFp: string, joinerFp: string): string {
  const h = hash(4, 'agentmesh-sas-v1', Buffer.from(pairId, 'hex'), Buffer.from(inviterFp, 'hex'), Buffer.from(joinerFp, 'hex'));
  const n = (Buffer.from(h).readUInt32BE(0) % 1_000_000).toString().padStart(6, '0');
  return `${n.slice(0, 3)} ${n.slice(3)}`;
}

// --- Sessions & envelopes --------------------------------------------------

export interface SessionKeys {
  rx: Uint8Array;
  tx: Uint8Array;
}

/** Directional keys for one pairing epoch; client/server role is fixed by device id order. */
export function sessionKeys(me: Bundle, kxSk: string, peer: Bundle, pairId: string): SessionKeys {
  if (me.deviceId === peer.deviceId) throw new Error('cannot derive a session with self');
  const derive = me.deviceId < peer.deviceId ? sodium.crypto_kx_client_session_keys : sodium.crypto_kx_server_session_keys;
  const k = derive(fromB64(me.kxPub), fromB64(kxSk), fromB64(peer.kxPub));
  const epoch = (key: Uint8Array) =>
    sodium.crypto_generichash(32, Buffer.concat([utf8.encode('agentmesh-pair-epoch-v1\0'), Buffer.from(pairId, 'hex')]), key);
  return { rx: epoch(k.sharedRx), tx: epoch(k.sharedTx) };
}

export function sealEnvelope(header: EnvelopeHeader, payload: unknown, tx: Uint8Array): Envelope {
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    utf8.encode(JSON.stringify(payload)),
    utf8.encode(canonicalJson(header)),
    null,
    nonce,
    tx,
  );
  return { ...header, nonce: toB64(nonce), ct: toB64(ct) };
}

/** Throws if ciphertext, nonce or any header field was altered, or the key is wrong. */
export function openEnvelope(envelope: Envelope, rx: Uint8Array): unknown {
  const { nonce, ct, ...header } = envelope;
  const pt = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
    null,
    fromB64(ct),
    utf8.encode(canonicalJson(header)),
    fromB64(nonce),
    rx,
  );
  return JSON.parse(strictUtf8.decode(pt));
}

export { sodium };

/**
 * Keys for one direction of a pairing's DHT mailbox (offline delivery, see apps/bridge/src/dht-mailbox.ts),
 * derived from that direction's session key: only the two peers can locate, write or read it.
 * keyPair signs the mutable index record; boxKey seals everything stored on the DHT.
 */
export interface MailboxKeys {
  keyPair: { publicKey: Buffer; secretKey: Buffer };
  boxKey: Uint8Array;
}
export function mailboxKeys(directionKey: Uint8Array): MailboxKeys {
  const kp = sodium.crypto_sign_seed_keypair(hash(32, 'wokitoki-mailbox-sign-v1', directionKey));
  return {
    keyPair: { publicKey: Buffer.from(kp.publicKey), secretKey: Buffer.from(kp.privateKey) },
    boxKey: hash(32, 'wokitoki-mailbox-box-v1', directionKey),
  };
}

/** nonce || XChaCha20-Poly1305(plaintext). */
export function mailboxSeal(boxKey: Uint8Array, plaintext: Uint8Array): Buffer {
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  return Buffer.concat([nonce, sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, null, null, nonce, boxKey)]);
}

/** Throws when the value was not sealed with boxKey or was modified. */
export function mailboxOpen(boxKey: Uint8Array, sealed: Uint8Array): Uint8Array {
  const n = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, sealed.subarray(n), null, sealed.subarray(0, n), boxKey);
}
