# Protocol v1

Normative schemas are in `packages/protocol/src/index.ts`. Every object is strict: unknown fields, a wrong version or a wrong length are all rejected. Binary values are unpadded base64url. IDs are lowercase hex (device and pair ids, 128 bit) or UUIDv4 (message and mailbox item ids).

## Identity

```
Bundle       { v:1, deviceId, name, signPub(Ed25519), kxPub(X25519), createdAt }
SignedBundle { bundle, sig = Ed25519(signSk, canonicalJson(bundle)) }
deviceId     = hex(BLAKE2b-128("agentmesh-device-id-v1\0" ‖ signPub))
fingerprint  = hex(BLAKE2b-256("agentmesh-fingerprint-v1\0" ‖ signPub ‖ kxPub))   (UI shows the first 128 bits)
```

`canonicalJson` is JSON with object keys sorted recursively. The display `name` is an untrusted label. It is 1–64 chars and must not contain control or format characters (this blocks bidi spoofing). Names are never used as identifiers.

## Invite

```
token       = "amp1." ‖ base64url(pairId[16] ‖ secret[32] ‖ fingerprint(inviter)[32])
redeemToken = crypto_kdf_derive_from_key(32, 1, "AMinvite", secret)   → relay stores sha256(redeemToken)
macKey      = crypto_kdf_derive_from_key(32, 2, "AMinvite", secret)   → never leaves the endpoints
joinMac     = crypto_auth(macKey, canonicalJson({t:"agentmesh-pair-join-v1", pairId, joiner: SignedBundle}))
SAS         = BLAKE2b-32("agentmesh-sas-v1\0" ‖ pairId ‖ fp_inviter ‖ fp_joiner) mod 10^6  → "123 456"
```

Lifetime is 30 s to 1 h (default 10 min). An invite redeems once. After 5 wrong secrets it is locked.

**Peer-to-peer invites** use `"amp2." ‖ base64url(pairId[16] ‖ secret[32] ‖ inviterSignPub[32])`. The inviter's signing key is also its DHT address. There is no redeem token: the MAC proves knowledge of the secret, and the inviter enforces expiry, single use and lockout itself.

## Pair decisions

```
DecisionStatement { t:"pair-decision", decision: approve|reject|revoke, pairId, from, to, ts }
SignedDecision    { statement, sig = Ed25519(from.signSk, canonicalJson(statement)) }
```

Relay pair states: `pending → active` (both approvals recorded), `pending → rejected`, `pending|active → revoked`. Repeating an approve on `active`, or a revoke on `revoked`, is idempotent. The bridge mirrors these states for each peer. Its `active` additionally requires a remote approval signed by the pinned key.

## Envelope

```
EnvelopeHeader { v:1, id(uuid), pairId, from, to, seq(>=1), createdAt, expiresAt, contentType:"application/vnd.agentmesh.message+json" }
Envelope       = EnvelopeHeader + { nonce[24], ct }
(rx, tx)       = crypto_kx_{client|server}_session_keys   (client = lower deviceId)
k_dir          = BLAKE2b-256(key = rx|tx, "agentmesh-pair-epoch-v1\0" ‖ pairId)
ct             = XChaCha20-Poly1305-IETF(k_dir.tx, nonce = random 24 B, ad = canonicalJson(header), pt = JSON(Payload))
Payload        = { type:"text", text(1..16 KiB UTF-8), replyTo? } | { type:"receipt", of: id }
```

`createdAt` is when the sender wrote the message; the receiver stores it next to its own arrival time. `expiresAt` defaults to `createdAt` + 7 days; the sender can set it as short as 1 minute. The sender stops delivering an expired envelope and marks it failed, and the receiver drops one more than 5 minutes (clock allowance) past `expiresAt`.

Every header field is bound as associated data. Changing any of them, or the nonce or ciphertext, fails decryption. The keys are directional, so a message cannot be reflected back to its sender. Keys are also scoped to a pairing epoch. The receiver decodes plaintext with fatal UTF-8 decoding.

Limits: ciphertext ≤ 64 KiB, HTTP body ≤ 128 KiB, envelope TTL ≤ 7 days (plus 5 min clock-skew allowance), recipient mailbox ≤ 1000 items. A full mailbox returns 429, and the sender retries.

## Relay HTTP API

All bodies are JSON. Errors look like `{ error: code, message }`. Authenticated routes need `Authorization: Bearer <hex token>`.

| Route | Auth | Purpose | Notable errors |
|---|---|---|---|
| `GET /healthz` | – | liveness | |
| `POST /v1/devices` | – | register/refresh `SignedBundle` | 400 invalid bundle, 429 |
| `POST /v1/auth/challenge` | – | `{deviceId}` → `{challenge}` (single use, 60 s) | 404 |
| `POST /v1/auth/token` | – | `{deviceId, challenge, sig}` → `{token, expiresAt}` (24 h); sig over `{t:"agentmesh-auth-v1", challenge, deviceId}` | 401 |
| `POST /v1/invites` | ✓ | `{pairId, redeemHash, expiresAt}` | 400 ttl, 409 |
| `POST /v1/invites/redeem` | ✓ | `{pairId, redeemToken, joiner, mac}` → `{inviter: SignedBundle}` | 403 secret, 404, 409 used/already paired, 410 expired, 423 locked, 429 |
| `POST /v1/pairs/decision` | ✓ | `SignedDecision` → `{state}` | 400 sig, 403, 404, 409 |
| `POST /v1/envelopes` | ✓ | `{envelope}` → `{status: queued|duplicate}` | 400, 403 not paired / not sender, 413, 429 |
| `GET /v1/ws` | first frame | WebSocket mailbox | close 4401 unauthorized, 4400 bad frame |

WebSocket frames. The client sends `{t:"auth", token}` first (within 5 s; the token never goes in the URL), then `{t:"ack", id}`. The server sends `{t:"ready"}`, `{t:"ping"}` (every 15 s), and `{t:"item", item}`, where `item` is one of `envelope | pair_request | pair_decision`. Items are delivered in mailbox order, resent on every reconnect until acked, and deleted on ack.

## Peer-to-peer frames

Frames are newline-delimited JSON (≤ 160 KiB each) inside the Noise-encrypted HyperDHT stream (`P2PFrame` in `packages/protocol`):

| Frame | Direction | Meaning |
|---|---|---|
| `{t:"join", pairId, joiner, mac}` | joiner → inviter | redeem an amp2 invite |
| `{t:"join_ok", pairId, inviter}` / `{t:"join_err", pairId, status, code, message}` | inviter → joiner | result; after an error the connection is closed |
| `{t:"item", item}` | either way | a `MailboxItem` (`envelope` or `pair_decision`); its sender must equal the stream's authenticated key |
| `{t:"ack", id}` / `{t:"nack", id, code, message, permanent}` | reply | permanent nack codes: `not_paired`, `sender_mismatch`, `expired`, `rejected`; transient (`permanent:false`, the sender backs off and retries): `rate_limited`, `inbox_full`, `internal` |

## DHT mailbox (offline delivery)

Per pairing direction, with `k` = that direction's session key (the sender's `tx`, the receiver's `rx`):

- record key pair = `crypto_sign_seed_keypair(BLAKE2b-256("wokitoki-mailbox-sign-v1\0" ‖ k))`
- seal key = `BLAKE2b-256("wokitoki-mailbox-box-v1\0" ‖ k)`; `seal(x)` = 24-byte nonce ‖ XChaCha20-Poly1305(x)

The mutable record (`seq` = publish time in ms) is `seal({"v":1,"ack":<highest seq received from the peer>,"items":[[seq, manifestHash], …]})`, at most 12 items, oldest first. Each item is one outbox envelope: `seal(envelope JSON)` split into ≤ 1000-byte immutable chunks; the manifest is an immutable value holding their 32-byte hashes in order (base64url in the index). The reader skips items with `seq ≤` its last received seq, stops at the first item it cannot fetch or open (so order is kept), and treats `ack` as delivery confirmation for the outbox.

## Bridge control API (Unix socket or Windows named pipe, local user only)

`GET /status`, `GET /identity`, `POST /invites {ttlMs?}`, `POST /invites/join {token}`, `GET /peers?state=`, `POST /peers/decision {ref, decision}`, `POST /messages {to, text, replyTo?}`, `GET /messages?peer=&limit=`, `GET /events?limit=`, `POST /shutdown`.

## Versioning

`v` is fixed at 1. A receiver rejects any other value, so mismatched peers fail closed with an explicit 400. Capability negotiation arrives with the task protocol.
