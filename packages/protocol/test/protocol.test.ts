import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { canonicalJson, ClientFrame, DisplayName, Envelope, LIMITS, MailboxItem, MESSAGE_CONTENT_TYPE, Payload } from '../src/index.ts';

const env = {
  v: 1,
  id: randomUUID(),
  pairId: '00112233445566778899aabbccddeeff',
  from: 'aa'.repeat(16),
  to: 'bb'.repeat(16),
  seq: 1,
  createdAt: 1,
  expiresAt: 2,
  contentType: MESSAGE_CONTENT_TYPE,
  nonce: 'A'.repeat(32),
  ct: 'AAAA',
};

test('valid envelope parses', () => {
  assert.ok(Envelope.safeParse(env).success);
});

test('envelope rejects version mismatch, unknown fields and bad shapes', () => {
  const bad = [
    { ...env, v: 2 },
    { ...env, extra: true },
    { ...env, seq: 0 },
    { ...env, seq: 1.5 },
    { ...env, from: 'AA'.repeat(16) },
    { ...env, to: 'bb' },
    { ...env, id: 'not-a-uuid' },
    { ...env, contentType: 'text/html' },
    { ...env, nonce: 'A'.repeat(31) },
    { ...env, ct: 'has spaces' },
    { ...env, ct: 'A'.repeat(LIMITS.ciphertextChars + 1) },
  ];
  for (const b of bad) assert.equal(Envelope.safeParse(b).success, false, JSON.stringify(b).slice(0, 80));
});

test('payload enforces type, size and strictness', () => {
  assert.ok(Payload.safeParse({ type: 'text', text: 'hi' }).success);
  assert.ok(Payload.safeParse({ type: 'receipt', of: randomUUID() }).success);
  assert.equal(Payload.safeParse({ type: 'text', text: '' }).success, false);
  assert.equal(Payload.safeParse({ type: 'text', text: 'x'.repeat(LIMITS.textBytes + 1) }).success, false);
  // Multi-byte chars count by UTF-8 bytes, not code units.
  assert.equal(Payload.safeParse({ type: 'text', text: '€'.repeat(LIMITS.textBytes / 3 + 1) }).success, false);
  assert.equal(Payload.safeParse({ type: 'exec', cmd: 'rm -rf /' }).success, false);
  assert.equal(Payload.safeParse({ type: 'text', text: 'hi', run: true }).success, false);
});

test('display names reject control and bidi override characters', () => {
  assert.ok(DisplayName.safeParse('SCM Orchestrator').success);
  assert.ok(DisplayName.safeParse('Équipe Ünïcode 日本').success);
  assert.equal(DisplayName.safeParse('evil‮gnp.exe').success, false);
  assert.equal(DisplayName.safeParse('line\nbreak').success, false);
  assert.equal(DisplayName.safeParse('x'.repeat(65)).success, false);
});

test('mailbox items and client frames are strict discriminated unions', () => {
  assert.ok(MailboxItem.safeParse({ id: randomUUID(), kind: 'envelope', envelope: env }).success);
  assert.equal(MailboxItem.safeParse({ id: randomUUID(), kind: 'shell', cmd: 'ls' }).success, false);
  assert.ok(ClientFrame.safeParse({ t: 'ack', id: randomUUID() }).success);
  assert.equal(ClientFrame.safeParse({ t: 'auth', token: 'short' }).success, false);
});

test('canonicalJson sorts keys recursively and drops undefined', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: undefined } }), '{"a":{"d":[{"y":2,"z":1}]},"b":1}');
});
