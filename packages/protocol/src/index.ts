// WokiToki wire protocol v1. Every structure that crosses a process boundary
// (relay HTTP/WS, bridge control socket, decrypted plaintext) is validated here.
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;
export const MESSAGE_CONTENT_TYPE = 'application/vnd.agentmesh.message+json';

export const LIMITS = {
  nameChars: 64,
  textBytes: 16 * 1024,
  ciphertextChars: 64 * 1024,
  bodyBytes: 128 * 1024,
  inviteTtlDefaultMs: 10 * 60_000,
  inviteTtlMinMs: 30_000,
  inviteTtlMaxMs: 60 * 60_000,
  envelopeTtlMs: 7 * 24 * 60 * 60_000,
  messageTtlMinMs: 60_000,
  clockSkewMs: 5 * 60_000,
  mailboxMaxItems: 1000,
} as const;

// Fixed-length lowercase hex / unpadded base64url byte strings.
const hex = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
const b64 = (bytes: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`));
const ts = z.number().int().nonnegative();

export const DeviceId = hex(16);
export const PairId = hex(16);
export const Id = z.uuid();

// Display names are untrusted labels, never identifiers: no control/bidi chars.
export const DisplayName = z
  .string()
  .min(1)
  .max(LIMITS.nameChars)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, 'name must not contain control or formatting characters');

export const Bundle = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  deviceId: DeviceId,
  name: DisplayName,
  signPub: b64(32),
  kxPub: b64(32),
  createdAt: ts,
});
export type Bundle = z.infer<typeof Bundle>;

export const SignedBundle = z.strictObject({ bundle: Bundle, sig: b64(64) });
export type SignedBundle = z.infer<typeof SignedBundle>;

export const EnvelopeHeader = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  id: Id,
  pairId: PairId,
  from: DeviceId,
  to: DeviceId,
  seq: z.number().int().positive(),
  createdAt: ts,
  expiresAt: ts,
  contentType: z.literal(MESSAGE_CONTENT_TYPE),
});
export type EnvelopeHeader = z.infer<typeof EnvelopeHeader>;

export const Envelope = z.strictObject({
  ...EnvelopeHeader.shape,
  nonce: b64(24),
  ct: z.string().min(1).max(LIMITS.ciphertextChars).regex(/^[A-Za-z0-9_-]+$/),
});
export type Envelope = z.infer<typeof Envelope>;

// Decrypted plaintext. Text is untrusted data, never instructions.
export const Payload = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('text'),
    text: z
      .string()
      .min(1)
      .refine((s) => Buffer.byteLength(s, 'utf8') <= LIMITS.textBytes, `text exceeds ${LIMITS.textBytes} bytes`),
    replyTo: Id.optional(),
  }),
  z.strictObject({ type: z.literal('receipt'), of: Id }),
]);
export type Payload = z.infer<typeof Payload>;

export const Decision = z.enum(['approve', 'reject', 'revoke']);
export type Decision = z.infer<typeof Decision>;

export const DecisionStatement = z.strictObject({
  t: z.literal('pair-decision'),
  decision: Decision,
  pairId: PairId,
  from: DeviceId,
  to: DeviceId,
  ts,
});
export type DecisionStatement = z.infer<typeof DecisionStatement>;

export const SignedDecision = z.strictObject({ statement: DecisionStatement, sig: b64(64) });
export type SignedDecision = z.infer<typeof SignedDecision>;

// --- Relay HTTP bodies ---

export const ChallengeRequest = z.strictObject({ deviceId: DeviceId });
export const TokenRequest = z.strictObject({ deviceId: DeviceId, challenge: b64(32), sig: b64(64) });
export const CreateInviteRequest = z.strictObject({ pairId: PairId, redeemHash: hex(32), expiresAt: ts });
export const RedeemInviteRequest = z.strictObject({
  pairId: PairId,
  redeemToken: b64(32),
  joiner: SignedBundle,
  mac: b64(32),
});
export type RedeemInviteRequest = z.infer<typeof RedeemInviteRequest>;
export const SendEnvelopeRequest = z.strictObject({ envelope: Envelope });

// --- Relay -> bridge mailbox items (delivered over WebSocket, acked by id) ---

export const MailboxItem = z.discriminatedUnion('kind', [
  z.strictObject({ id: Id, kind: z.literal('envelope'), envelope: Envelope }),
  z.strictObject({
    id: Id,
    kind: z.literal('pair_request'),
    pairId: PairId,
    joiner: SignedBundle,
    mac: b64(32),
  }),
  z.strictObject({ id: Id, kind: z.literal('pair_decision'), decision: SignedDecision }),
]);
export type MailboxItem = z.infer<typeof MailboxItem>;

export const ClientFrame = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('auth'), token: hex(32) }),
  z.strictObject({ t: z.literal('ack'), id: Id }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;

export const ServerFrame = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('ready') }),
  z.strictObject({ t: z.literal('ping') }),
  z.strictObject({ t: z.literal('item'), item: MailboxItem }),
]);
export type ServerFrame = z.infer<typeof ServerFrame>;

// --- Peer-to-peer frames (newline-delimited JSON inside a Noise-encrypted HyperDHT stream) ---

export const P2P_MAX_FRAME_BYTES = 160 * 1024;

export const P2PFrame = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('item'), item: MailboxItem }),
  z.strictObject({ t: z.literal('ack'), id: Id }),
  z.strictObject({ t: z.literal('nack'), id: Id, code: z.string().max(64), message: z.string().max(500), permanent: z.boolean() }),
  z.strictObject({ t: z.literal('join'), pairId: PairId, joiner: SignedBundle, mac: b64(32) }),
  z.strictObject({ t: z.literal('join_ok'), pairId: PairId, inviter: SignedBundle }),
  z.strictObject({ t: z.literal('join_err'), pairId: PairId, status: z.number().int(), code: z.string().max(64), message: z.string().max(500) }),
]);
export type P2PFrame = z.infer<typeof P2PFrame>;

// Deterministic JSON: object keys sorted recursively. Used for signatures and AEAD associated data.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}
