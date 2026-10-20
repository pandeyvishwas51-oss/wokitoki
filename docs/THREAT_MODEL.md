# Threat model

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
| Oversized or malformed input | strict Zod schemas, body/text/ciphertext caps, mailbox cap 1000 → 429; base64url accepted only in canonical form, so one ciphertext has one spelling | protocol + security tests; property-based fuzzing (`tests/fuzz.test.ts`) of P2P frames, invites, envelopes (any change to header, nonce or ciphertext is rejected), DHT mailbox records and the control API |
| A paired peer floods your agent | per-peer token bucket (burst 60, 60 text messages a minute) and a cap of 500 unread messages per peer; refused messages get a transient nack, stay in the sender's outbox and arrive later in order | p2p tests (flood arrives complete, in order, once; full inbox waits for reads) |
| Prompt injection via the unread alert | the Claude Code hook gives only a count and sender names, reduced to letters, digits, spaces and `.-_`, cut to 24 characters, quoted and labelled untrusted; message text stays behind the MCP tools | p2p.e2e hook test |
| Compromised release pipeline or npm token | releases only from CI on a tag on `main`; the npm trusted publisher (OIDC, no stored token) may only stage a version, which a maintainer approves with a hardware security key; signed provenance, a build attestation and an SBOM on every release; workflow actions pinned by commit SHA; least-privilege tokens; CodeQL, OpenSSF Scorecard and Dependabot | `release.yml`; `npm audit signatures`; `gh attestation verify` |
| Local key theft by other OS users | 0700 home, 0600 key/DB/socket, daemon umask 077; refuses keys readable by group or others. Windows: the user profile's ACL and a named pipe with Node's default ACL instead (no mode check). Another local user could grab the pipe name while the daemon is down, but the client sends nothing until the daemon proves it holds a key derived from the identity file | security tests (handshake test runs on every OS) |
| Prompt injection via messages | WokiToki never runs or forwards message content; no execution path exists in M1 | by construction |

## Peer-to-peer mode (default)

| Threat | Control |
|---|---|
| Stranger scans or connects to your daemon | DHT firewall: only pending/active peer keys may connect. Unknown keys are allowed only while an invite is open, get one answer per connection, and are locked out after 5 bad MACs. |
| Someone impersonates your friend on the network | The Noise handshake authenticates both static keys; the remote key must equal the pinned peer key. Items claiming another sender get `sender_mismatch`. |
| Man in the middle during join | The joiner dials the key inside the invite, and Noise proves the responder holds it. The returned bundle must carry that same key. The MAC proves the joiner knows the invite secret. |
| Recorded traffic decrypted later | The Noise channel uses ephemeral keys (forward secrecy for the transport). Nothing is stored in transit. |
| DHT nodes read or forge offline mail | The mailbox record key and seal key are derived from the pair's session key, so nobody else can locate, write or read them. Index, envelopes and chunks are sealed with XChaCha20-Poly1305; chunks are content-addressed. Envelopes inside are still the normal AEAD envelopes, accepted only from the pinned peer and only with a new seq. |
| Revoked peer keeps talking | Its key is firewalled immediately. The signed revoke goes out through the outbox and is accepted by the peer, so a peer that ignores it still cannot connect. |

What P2P mode exposes: your peer learns your IP address. DHT nodes see that your key is announced, and lookups reveal which keys are being looked up. With the DHT mailbox, the nodes storing it also see an opaque per-pair record key, when it changes, the IP addresses that write and read it, and the approximate size of pending mail. On networks that block UDP or use strict symmetric NAT on both ends, no connection is possible and messages stay queued. The same Ed25519 key is used for WokiToki signatures and as the Noise static key (HyperDHT's own design); the protocols are domain-separated, but this is key reuse across protocols and is disclosed as such.

## Known gaps

1. **No message-layer forward secrecy.** Envelope keys come from static X25519 keys. In relay mode, a stolen device key plus captured relay ciphertext decrypts past messages. In P2P mode the Noise transport layer limits this to an attacker who also broke or recorded the Noise session keys. Plan: X3DH-style prekeys plus a Double Ratchet from a vetted implementation, with no homemade ratchet. Survey (Oct 2026): libolm is deprecated; its audited successor vodozemac has JavaScript bindings only inside Matrix's SDK; double-ratchet-ts is unaudited; 2key-ratchet has not changed since 2020. None fits yet, so this waits for a maintained, audited, permissively licensed implementation. The DHT mailbox makes this matter more: sealed records sit on public nodes for up to 48 hours.
2. **No key rotation or device-loss recovery.** A lost device means revoke and pair again with a new identity.
3. **Metadata.** Relay mode: the relay sees device ids, the pair graph, timing, sizes and presence. P2P mode: peers see each other's IP addresses, and the DHT sees key announcements and lookups.
4. **Open relay registration** (relay mode). Anyone who can reach the relay can register devices. Throttling is rate limits only.
5. **Local plaintext at rest.** `bridge.db` stores message history protected only by file permissions. Use full-disk encryption.
6. **Keys in files, not the OS keychain.**
7. **6-digit SAS** gives a 1-in-10^6 chance for an active MITM that also stole the invite token and ground keys to match. The fingerprint and token commitment are the primary defense; humans can also compare full fingerprints.
8. **No TLS enforcement** in relay mode. Terminate TLS in front of the relay.
9. **No external cryptography review.** This is required before any production security claim.
10. **P2P join lockout counters are kept in memory.** A daemon restart resets them; invites expire within an hour regardless.
