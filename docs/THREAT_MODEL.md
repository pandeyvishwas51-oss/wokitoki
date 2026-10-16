# Threat model (Milestone 1)

No software is unhackable. This document says what M1 defends against, how, which test proves it, and what it does **not** defend against.

## Assets

Device private keys · message plaintext · pairing integrity (who is paired with whom) · the operator's machine (no remote execution).

## Trust boundaries

- **Endpoint (bridge + its OS user):** trusted. A compromised endpoint, or an authorized recipient, can read and copy plaintext. Encryption cannot change that.
- **Relay:** untrusted for confidentiality and integrity, trusted for availability. A malicious relay can drop, delay or reorder traffic, but it cannot read or forge it.
- **Network:** untrusted. Use `https://` for any relay outside localhost. M1 does not enforce TLS; it only warns at `init`.
- **Peer:** authenticated but untrusted. Its text is data and is never run.

## Threats and controls

| Threat | Control | Proof |
|---|---|---|
| Relay reads messages | XChaCha20-Poly1305 with pairwise keys only the endpoints hold; relay stores ciphertext | e2e greps relay DB/WAL for plaintext |
| Relay or MITM alters a message or its header | AEAD with canonical header as AD | `crypto.test.ts` tamper cases; security test (tampered ct, re-bound header) |
| Replay or duplicate delivery | per-direction strictly increasing `seq` in AD; drop `seq <= last` | security test (exact replay after delivery) |
| Reflection, or old-epoch replay after re-pair | directional keys; keys and AD bound to `pairId`; relay ACL by pairId | crypto + security tests |
| Relay substitutes the inviter's key | invite token commits to inviter fingerprint | security test `inviter_mismatch` |
| Relay substitutes or forges the joiner | join MAC under `macKey`, which the relay never sees | security test `pair_request_forged` |
| Stolen or intercepted invite | 10-minute TTL, single use, and both humans must approve after comparing the verify code. A thief who joins first produces a request whose code the real partner cannot confirm. | e2e (replay rejected); dual approval enforced |
| Brute-forced or guessed invite | 256-bit secret, constant-time hash compare, lock after 5 failures, per-device and per-IP rate limits | security tests (lockout, 429) |
| Concurrent redemption race | atomic `UPDATE … WHERE state='open'` plus a unique live-pair index | security test (two joiners, one wins) |
| Unpaired or forged sender injects traffic | session-token auth; `from == caller`; active pair containing both parties | security test (401/403 matrix) |
| Forged approval or revocation | Ed25519 signature checked by relay and by peer against the pinned key | security test (bad signature 400) |
| Peer ignores revocation | relay refuses envelopes for non-active pairs and purges queued ciphertext | security test |
| Session token theft | token valid 24 h, stored hashed at relay, never in URLs or logs; an attacker could only act as that device toward its existing pairs and still cannot decrypt | design (rotation planned) |
| Terminal escape injection via message text | CLI escapes control/format characters; names reject them at schema level | protocol test (bidi name) |
| Oversized or malformed input | strict Zod schemas, body/text/ciphertext caps, mailbox cap 1000 → 429 | protocol + security tests |
| Local key theft by other OS users | 0700 home, 0600 key/DB/socket, daemon umask 077; refuses keys readable by group or others | security test |
| Prompt injection via messages | AgentMesh never runs or forwards message content; no execution path exists in M1 | by construction |

## Known gaps (not defended in M1)

1. **No forward secrecy.** Sessions come from static X25519 keys. If a device key is stolen, an attacker who also recorded past ciphertext can decrypt it. Plan: X3DH-style prekeys plus a Double Ratchet from a vetted implementation, with no homemade ratchet.
2. **No key rotation or device-loss recovery.** A lost device means revoke and pair again with a new identity.
3. **Metadata is visible to the relay:** device ids, pair graph, timing, sizes, online presence.
4. **Open relay registration.** Anyone who can reach the relay can register devices. Throttling is rate limits only.
5. **Local plaintext at rest.** `bridge.db` stores message history protected only by file permissions. Use full-disk encryption.
6. **Keys in files, not the OS keychain.**
7. **6-digit SAS** gives a 1-in-10^6 chance for an active MITM that also stole the invite token and ground keys to match. The fingerprint and token commitment are the primary defense; humans can also compare full fingerprints.
8. **No TLS enforcement** in the relay or bridge. Terminate TLS in front of the relay.
9. **No external cryptography review.** This is required before any production security claim.
