# Architecture (Milestone 1)

```
 machine A                                   self-hosted                         machine B
┌──────────────────────────┐                ┌──────────────┐                ┌──────────────────────────┐
│ agentmesh CLI            │                │ relay        │                │ agentmesh CLI            │
│   │ HTTP over Unix socket│                │ Fastify      │                │   │                      │
│ agentmeshd (Bridge)      │──HTTPS POST───▶│ SQLite       │◀──HTTPS POST───│ agentmeshd (Bridge)      │
│  identity.json (0600)    │◀══WebSocket════│ mailbox      │════WebSocket══▶│  identity.json (0600)    │
│  bridge.db (SQLite)      │   outbound only│ pair ACL     │  outbound only │  bridge.db (SQLite)      │
└──────────────────────────┘                └──────────────┘                └──────────────────────────┘
```

Both bridges dial out. Neither machine opens a port. The CLI reaches its own bridge through `~/.agentmesh/agentmeshd.sock` (mode 0600 inside a 0700 dir), so only the owning OS user can drive it.

## Responsibilities

| Layer | Owns | Never does |
|---|---|---|
| `packages/protocol` | Zod schemas, limits, canonical JSON | I/O |
| `packages/crypto` | Key generation, signatures, invite keys, SAS, session keys, AEAD | Anything not from libsodium / Node `crypto` |
| `apps/relay` | Device registry, challenge auth, invites, pair state + ACL, mailbox, WebSocket push | Hold private keys, decrypt, execute anything |
| `apps/bridge` | Private keys, pinned peer keys, approval state, outbox, inbox, audit log | Execute incoming content, expose a TCP port |
| `apps/cli` | UX, `--json`, exit codes, escaping untrusted text | Touch keys except at `init` |

## Pairing flow

1. **A `pair create`**: bridge draws `pairId` (128 bit) and `secret` (256 bit). It derives `redeemToken` and `macKey` from `secret` (libsodium `crypto_kdf`). The relay gets only `sha256(redeemToken)` and the expiry. Token: `amp1.` + base64url(`pairId‖secret‖fingerprint(A)`).
2. **B `pair join`**: B sends `redeemToken`, its signed bundle, and `HMAC(macKey, pairId‖bundle_B)`. The relay checks the hash in constant time. It consumes the invite atomically (`UPDATE … WHERE state='open'`), creates a `pending` pair, and queues a `pair_request` for A. It returns A's signed bundle. B checks that `fingerprint(bundle_A)` equals the fingerprint inside the token, so a relay that swaps A's key is caught.
3. **A receives `pair_request`**: A verifies the bundle signature and the MAC. The relay never had `macKey`, so it cannot forge or swap B's key. A pins B as `pending`.
4. **Both humans** compare the 6-digit verify code: BLAKE2b over `pairId‖fp_A‖fp_B`. Each then runs `pair approve`. Approvals are Ed25519-signed statements. The relay checks the signature, records it, and forwards it. The peer checks the signature against the pinned key. A pairing becomes `active` locally only when there is a local approval plus a verified remote approval. It becomes `active` at the relay only when both approvals are recorded.

## Message flow

```
send → tx{ messages(out,queued); seq=send_seq+1; seal; outbox } → POST /v1/envelopes
     → relay: auth, sender==caller, active pair, limits → mailbox → WS push
     → B: pinned+active peer, pairId, expiry, seq>recv_seq, AEAD open, schema → tx{ recv_seq; messages(in); receipt→outbox } → ack
     → relay deletes item → B's receipt flows back the same way → A marks delivered
```

Message states: outgoing `queued → relayed → delivered`, or `failed` with a reason. Incoming messages are `received`.

**Delivery semantics.** The relay gives at-least-once delivery: an item stays in the mailbox until the recipient acks it, and every reconnect resends unacked items. The receiver is idempotent because each pairing direction carries a strictly increasing `seq`, bound into the AEAD associated data. Any envelope with `seq <= last accepted` is dropped. The outbox sends rows for one peer strictly in order: a row waiting on backoff blocks later rows to that peer. That keeps per-pair FIFO ordering, so the seq rule never drops legitimate traffic. A receiver commits its database state before it acks. A crash between commit and ack causes a redelivery, which is then dropped as a duplicate.

**Retries.** Network errors, 5xx and 429 responses retry with exponential backoff plus jitter (0.5 s to 30 s). Any other 4xx fails the item permanently with an explicit reason. When the WebSocket reaches `ready`, all backoff timers reset.

**Reconnect.** The WebSocket loop backs off from 250 ms to 5 s with jitter. The relay pings every 15 s. If the client hears nothing for 45 s, it reconnects. This covers machine sleep and NAT timeouts.

## Revocation

`agents revoke` acts locally at once. The peer becomes `revoked`, its queued envelopes are deleted, unconfirmed outgoing messages become `failed`, and its session keys are dropped. A signed `revoke` statement goes to the relay through the outbox, so it is retried if the relay is down. The relay marks the pair `revoked`, which makes every later envelope fail its ACL check. It also deletes queued envelopes in both directions and notifies the peer. A bridge that ignores the notice is still refused by the relay. Pairing again needs a new invite. That starts a new epoch with a new `pairId` and new derived keys, so traffic from the old epoch is refused.

## Storage

- Relay: `devices`, `sessions` (only token hashes are stored), `invites` (only redeem hashes are stored), `pairs` (a partial unique index allows one live pair per device pair), `mailbox`.
- Bridge: `invites` (the secret is deleted after use), `peers` (pinned signed bundle, fingerprint, SAS, approvals, seq counters), `messages`, `outbox`, `events` (an audit log with metadata only).

SQLite (`node:sqlite`) is used on both sides in M1. The spec's Postgres relay profile is planned with the Compose milestone.
