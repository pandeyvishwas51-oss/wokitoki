# Verification

Date: 2026-10-16 · Machine: macOS (Darwin 25.5, arm64) · Node 25.9.0 and 24.22.0 · pnpm 9.7.0

Per-capability status is in [docs/implementation-matrix.json](docs/implementation-matrix.json).

## Commands run and results

| Command | Result |
|---|---|
| `pnpm install` | ok |
| `pnpm typecheck` (`tsc` 7.0.2, `strict`, `noUncheckedIndexedAccess`) | 0 errors |
| `pnpm test` on Node 25.9.0 | **43 / 43 pass** (~28 s) |
| `pnpm test`, repeated 3 more times to check for flakiness (40-test version, before the daemon-race test was added) | 40/40 each run |
| `npx node@24 --test …` (Node 24.22.0 LTS), M1 code | 41 / 41 pass |
| `pnpm audit --prod` | No known vulnerabilities found |
| `pnpm licenses list --prod` | MIT 53, ISC 8, BSD-3-Clause 3: all Apache-2.0 compatible |
| Manual CLI smoke run: 2 homes, relay, `daemon start`, pair, message | worked; output in the M1 report |

## WokiToki rename, site and launch (2026-10-16/17)

| Check | Result |
|---|---|
| Rename AgentMesh -> WokiToki (command, MCP tools, daemon, home, env) with crypto labels and wire content type unchanged | `pnpm test` **57 / 57**. One rename bug was found and fixed: the internal control-socket URL base became `http://wokitoki daemon` (with a space). |
| Live install migration on this Mac | same device id and fingerprint; launchd `dev.wokitoki.daemon` running; Claude Code `wokitoki` MCP `✔ Connected`; Codex entry enabled; `agentmesh` alias works |
| GitHub repo rename `agentmesh` -> `wokitoki`, 20 topics, homepage | done; old URLs redirect |
| CI + Pages after rename | CI success (ubuntu, macos); Pages deploy success; site HTTP 200; `/llms.txt` served |
| Site preview (Chrome, 1366px and mobile) | no horizontal overflow on mobile; grid overflow and duplicate heading fixed after screenshot review |
| Animated README hero (`assets/hero.svg`) | verified in Chrome: bubbles pop, signal dots travel, lock pulses, reduced-motion fallback present |
| Demo video (`video/`, Remotion 4.0.532) | 55.8 s, 1080x1080 H.264 + AAC, 5.8 MB; loudness normalized to **-14.1 LUFS**, peak -1.4 dBFS; narration about 16.6 dB above ducked music |
| GitHub release v0.2.0 | published with video, banner and square card |
| LinkedIn launch post (via Claude in Chrome, text approved by the owner) | posted with video and custom thumbnail: https://www.linkedin.com/feed/update/urn:li:activity:7516922649999060992/ |

GitHub social preview (`assets/banner.png`) uploaded and the repo pinned on the profile, both via Claude in Chrome.

## npm and MCP Registry (2026-10-17)

| Check | Result |
|---|---|
| `pnpm pack:npm` bundle (esbuild) + `npm pack` tarball, global install from the `.tgz` | P2P pair and message delivered over the public DHT; MCP tools listed |
| `npm publish` (owner's terminal, security-key 2FA) | `wokitoki@0.2.0` live, `latest` tag 0.2.0 |
| Fresh `npm install -g wokitoki@0.2.0` from the registry | `--version` 0.2.0; `setup --no-autostart --no-mcp` reports network peer-to-peer, connection online; daemon stopped cleanly. The first attempt hit ETARGET from npm's stale metadata cache; `--prefer-online` fixed it. |
| `mcp-publisher publish` (`server.json`, schema 2025-12-11) | `io.github.pandeyvishwas51-oss/wokitoki` 0.2.0, status `active` in `/v0/servers?search=wokitoki` |

## 0.5.3: relay mode never loses a throttled message (2026-10-22)

| Check | Result |
|---|---|
| `pnpm check` | **77 / 77** on macOS (Node 25.9.0); CI on macOS, Ubuntu and Windows |
| Bug, reproduced on 0.5.2 | relay mode, receiver with `maxUnread: 1`: a text refused for a full inbox stays unacked at the relay, the sender's next receipt is accepted and moves `recv_seq` past it; after a reconnect the relay redelivers the text and the receiver logs `envelope_dropped_duplicate`, acks it, and it is gone (relay mailbox empty, sender stuck on `relayed`) |
| `relay inbound limits: a flooding peer ...` | 8 messages into a burst of 3: all arrive, in order, exactly once (on 0.5.2 the refused ones never arrive) |
| `relay inbound limits: a receipt cannot overtake ...` | the refused message arrives once the inbox is read, then the receipt; on 0.5.2 it is lost |

## 0.5.2: Gemini CLI in setup (2026-10-21)

| Check | Result |
|---|---|
| `pnpm check` | **75 / 75** on macOS; CI green on macOS, Ubuntu and Windows (PR #10) |
| Real Gemini CLI (`@google/gemini-cli`, temp HOME) | `mcp add --scope user wokitoki <node> <bin> -- --home <dir> mcp` writes `~/.gemini/settings.json` with every arg; without `--scope user` it fails in an untrusted folder |
| Setup test (fake `gemini`) | registers once at user scope with `--` before the dashed args; a second setup reads `~/.gemini/settings.json` and does not add again; nothing runs `gemini mcp list` |

## 0.5.1: MCP SDK security update (2026-10-21)

| Check | Result |
|---|---|
| `pnpm audit --prod` | 0.5.0 failed on four advisories in `@modelcontextprotocol/sdk` 1.31.0 (two high, two moderate, among them GHSA-22jm-h49p-29qw); 1.32.1: no known vulnerabilities |
| `pnpm check` | **74 / 74** on macOS |

## 0.5.0: message age and expiry (2026-10-21)

| Check | Result |
|---|---|
| `pnpm check` | **74 / 74** on macOS |
| Message age (P2P test) | a message sent while the receiver was offline arrives with the time it was written, kept apart from its arrival time; the MCP inbox shows both and marks messages that waited 10 minutes or more |
| Expiry (P2P test, mocked clock) | a message sent with a 1-minute expiry to an offline peer is marked failed with `expired` once it lapses and leaves the outbox; expiries under 1 minute are refused |
| MCP (e2e) | `wokitoki_send_message` with `expiresInMinutes` delivers to an online peer; the inbox shows `receivedAt` and does not flag a message that arrived at once |

## 0.4.0: hardening, reliability, real-agent checks (2026-10-20)

| Check | Result |
|---|---|
| `pnpm check` | **73 / 73** on macOS; CI on Ubuntu, macOS (Node 22.18 and 24) and Windows (Node 24) |
| Inbound limits (P2P tests) | a peer sending 8 messages into a burst of 3 at 10/s: all 8 arrive, in order, once, and throttling is audited; with a 2-unread cap the rest wait in the sender's outbox and arrive after the agent reads |
| Fuzzing (`tests/fuzz.test.ts`, also at 3,000 cases per property) | P2P frames, invites, envelopes, DHT mailbox records and the control API refuse hostile input cleanly. It found one real issue: a ciphertext had two base64url spellings; decoding is now canonical-only |
| Public-DHT soak (20 min, messages both ways every 15 s, a restart at minute 7, receiver offline minutes 12 to 15) | Alice to Bob: 79 sent, 79 received, 0 duplicates, in order, max wait 177 s (the offline window). Bob to Alice: 67 sent, 67 received, 0 duplicates, in order |
| Real agents (headless Claude Code on both sides, temporary MCP configs, public DHT) | Vishwas's agent asked Rahul's whether `/orders` returns paise; Rahul's agent read and replied; Vishwas's agent read the answer. Each step took 9 to 11 s. Two fixes came from this run: `wokitoki_send_message` now waits up to 3 s and reports `delivered` instead of `queued` when the peer is online, and the inbox tools tell the agent whose inbox it is reading |
| Codex | not run: the local Codex CLI is configured for a custom endpoint that rejected its key (401) |

## 0.3.0: Claude Code plugin, unread alerts, more editors (2026-10-17)

| Check | Result |
|---|---|
| `pnpm check` | **59 / 59** (new: hook announces unread once by sender name and never the text; setup connects Cursor and VS Code, keeps existing VS Code servers, leaves an unparseable Windsurf file untouched) |
| `claude plugin validate .` | passed, no warnings |
| Plugin installed into a throwaway `CLAUDE_CONFIG_DIR` from this checkout | `wokitoki@wokitoki` 0.3.0 installed; `claude mcp list` shows `plugin:wokitoki:wokitoki ✔ Connected` |
| Hook shell commands with no `wokitoki` on PATH | SessionStart prints the npm install hint; UserPromptSubmit prints nothing; the MCP command falls back to `npx -y wokitoki mcp` |
| CI | Node 22.18 (the engines floor) added next to Node 24 on Ubuntu and macOS |
| DHT mailbox (offline delivery), testnet | sender publishes and goes offline, receiver starts later and reads the message, its receipt and ack flow back the same way; passed 3 runs in a row. Mutation check: with the mailbox disabled the test fails. Sealed records open only with the right pair key. `pnpm check` **61 / 61** |
| DHT mailbox, live public HyperDHT (2026-10-17) | Alice published 19 s after Bob went offline and then stopped; Bob, started after Alice was gone, had the message 2 s after coming online; Alice, started after Bob was gone, saw `delivered` 3.5 s after coming online. Values over about 1.2 KB time out on the public DHT, so envelopes are chunked to 1000 bytes. |
| Native Windows (CI run 39018113439, windows-latest, Node 24) | 62 / 64 pass natively, including P2P on the testnet, the multi-process CLI e2e with real daemons on named pipes, and MCP calls; 2 file-mode tests skipped by design. Control-pipe handshake: an impostor on the pipe gets only a nonce and none of its output is passed on (test runs on every OS). |
| Node 22.18 relay reconnect | CI first showed the relay-outage test hanging on Node 22 (a failed WebSocket attempt there can end without a close event). After the fix, all 5 jobs pass: Ubuntu and macOS on Node 22.18 and 24, Windows on Node 24. |

## Serverless P2P mode (M2.5), verified 2026-10-16

| Check | Result |
|---|---|
| `pnpm test` (Node 25.9.0) | **57 / 57 pass** (~55 s). Includes `tests/p2p.test.ts` (8, in-process on a local HyperDHT testnet) and `tests/p2p.e2e.test.ts` (6, multi-process, CLI only) |
| P2P in-process: pairing, same verify code, dual approval, message + receipt + reply | pass |
| P2P: single-use invite, 5 wrong secrets lock it, strangers firewalled afterwards | pass |
| P2P firewall: unknown key cannot connect with no open invite; with an invite open, a non-join item gets `nack not_paired` and is disconnected | pass |
| P2P malicious raw peer (speaks HyperDHT directly with a paired key): spoofed sender gets `nack sender_mismatch`; replayed envelope acked but not duplicated | pass |
| P2P offline: message stays `queued` while the peer is down, delivered after the peer restarts | pass |
| P2P revoke: peer learns it; the revoked key can no longer connect | pass |
| P2P CLI e2e: `setup`, `pair create` prints the curl one-liner, `setup --join` on a fresh agent, same verify code, approve, both directions, offline catch-up, revoke | pass |
| GitHub Actions CI on commit dfc97aa (ubuntu-latest + macos-latest, Node 24) | **success on both** (P2P tests run on Linux too) |
| CI on cf6d2f2 | **failed once on ubuntu**: a P2P join stream closed before the reply arrived (not reproducible locally in 6 runs). Fix in c8ed696: idempotent join on the inviter, up to 3 joiner retries on transient errors, close-reason logging, daemon logs attached to e2e failures. |
| CI on c8ed696, run 3 times | **3 / 3 success** on ubuntu-latest and macos-latest (57 tests) |
| **Live cross-network run on the public internet** (`p2p-live-check.yml`, run 38932865125): a GitHub-hosted Ubuntu VM ran the public `curl … install.sh \| bash -s -- --join` one-liner and paired with a Mac behind a home NAT. No server, relay or tunnel. | **passed**. Both sides showed verify code `543 256`. VM → Mac message delivered with receipt; Mac → VM reply delivered within 3 s. Both reported `peer-to-peer [online, behind NAT (hole punching)]`. |
| launchd autostart (`wokitoki setup` on this Mac) | service `running`. After `kill -9`, launchd restarted it. |
| Supervisor race: `kill -9` while an MCP client auto-starts the daemon | first attempt found a bug: an unsupervised daemon plus a launchd restart loop. Fixed: auto-start goes through the service manager, and "already running" exits 0. Retested: exactly one daemon, supervised by launchd. |
| `daemon stop` then `daemon start` under launchd (final check) | **bug found**: stop returned when the socket vanished while the process was still exiting, so launchd ignored the restart. Fixed: `/status` reports the pid, and stop waits for the process to exit. ThrottleInterval lowered to 3 s. Retested: 3 + 2 cycles all succeed in about 4 s, exactly one supervised daemon each time, and a kill -9 is restarted. |
| Concurrent `daemon run` on one home | local run found an intermittent failure (about 1 in 4 runs): both instances could hit SQLite `database is locked` while creating the schema and exit, leaving no daemon. Fixed with a 5 s SQLite busy timeout, so the atomic socket bind is the only arbiter. Retested: 8/8 e2e runs, plus a stress test of 10 rounds × 5 simultaneous starts gave exactly 1 reachable daemon every round. |
| `claude mcp get wokitoki` / `codex mcp get wokitoki` after `setup` | Claude Code `✔ Connected`; Codex entry present (`enabled: true`) |

Not verified for P2P: two machines both behind strict symmetric/carrier NAT, or a network that blocks UDP (expected to fail; documented, with relay mode as the fallback); systemd autostart on a real Linux desktop (the unit file is written, but only launchd was exercised); Codex actually calling the tools.

## Milestone 2 and real-world setup checks (2026-10-16)

| Check | Result |
|---|---|
| MCP e2e (`tests/m1.e2e.test.ts`): SDK `Client` over stdio → `wokitoki mcp` | 5 tools listed; no pairing, approve or revoke tool exposed; `list_peers` / `send_message` → peer received it; `read_inbox` returns the reply labelled untrusted, then reports nothing unread; unknown peer → `isError`; a stopped daemon is auto-started |
| Real internet path: `scripts/host-relay.sh` (Cloudflare quick tunnel); host identity on `http://127.0.0.1`, friend identity on `https://…trycloudflare.com` | pair, matching verify codes, message, receipt (~300 ms including CLI polling), reply, revoke reaching the friend over WSS: all OK |
| Same run, first attempt | The home router (192.168.1.1) cached an early NXDOMAIN for the new tunnel hostname for ~60–90 s. The script now waits for tunnel registration and checks reachability via 1.1.1.1. The bridge keeps retrying until DNS resolves. |
| `./install.sh` in a fresh `git clone` | installs a wrapper, `--version`, `init` and `identity show` work |
| `claude mcp add --scope user wokitoki -- ~/.local/bin/wokitoki mcp` → `claude mcp get wokitoki` | `Status: ✔ Connected` |
| `claude -p … --model haiku` calling `wokitoki_get_status` | returned `name=Vishwas connected=true peers_active=0` (real Claude Code tool call) |
| GitHub Actions CI run 38927556748 (ubuntu-latest + macos-latest, Node 24): typecheck, 43 tests, audit | **success on both** |

Not verified: Codex actually calling the tools (`codex mcp add` syntax was checked against `codex mcp add --help` only); a second physical machine on another network (the tunnel test ran both identities on one Mac, but the friend side really went out through Cloudflare); `install.sh` without pnpm (the `npx pnpm@9.7.0` fallback path).

## What the tests prove (Milestone 1 flow)

`tests/m1.e2e.test.ts` runs a real relay process and two the WokiToki daemon processes with separate homes and identities. It drives them only through the `wokitoki` CLI, with no mocks.

1. `init` creates two distinct identities. The home is 0700 and the key file 0600. A second `init` refuses to overwrite. `status` exits 3 while the daemon is down.
2. `pair create` → `pair join`. Each side shows the other's real fingerprint, and both show the same 6-digit verify code. Reusing the invite fails with "already redeemed".
3. Sending fails while the pairing is pending, including after one side has approved. It becomes active only after both approve.
4. An encrypted message is received, an end-to-end receipt marks it `delivered`, and a reply with `--reply-to` comes back.
5. **Offline queue.** Bob's daemon is killed with SIGKILL. The relay holds exactly one envelope, and a grep of the relay DB and WAL bytes finds no plaintext. Bob restarts with the same device id and gets the message exactly once. Alice sees `delivered`. The relay mailbox drains.
6. **Reconnect.** The relay is killed. Alice's message stays `queued` in the durable outbox. The relay restarts on the same DB, both bridges reconnect, the message is delivered, and there are no duplicates.
7. **Revoke.** Both sides end up `revoked` and the relay pair is `revoked`. Sends fail on both sides, and re-approving fails. The audit log has all lifecycle events and no message text.
8. Simultaneous `daemon run` on one home leaves exactly one daemon. A third start reports "already running". `daemon stop` is clean.

`tests/security.test.ts` (12 tests) plays a malicious peer or relay. It covers:
- wrong secret → 403, then lockout → 423
- expiry → 410
- concurrent redemption: exactly one winner
- malformed tokens
- redeem rate limit → 429
- inviter key substitution detected
- forged joiner without the MAC key refused, with the relay pair rejected
- the 401/403/400/413 relay ACL matrix
- forged decision signature
- WebSocket first-frame auth
- tampered, AD-rebound, stale-epoch and replayed envelopes dropped without moving the replay window
- revocation enforced at the relay against a peer that ignores it, with queued ciphertext purged
- re-pairing after revoke uses a new epoch, and old-epoch envelopes are refused
- a world-readable key file is refused

`packages/*/test` (18 tests) covers:
- libsodium against RFC 8032 (Ed25519) and RFC 7748 (X25519) vectors
- bundle tamper resistance
- invite token parsing
- MAC binding
- SAS agreement
- directional and epoch keys
- AEAD tamper rejection for every header field
- reflection
- strict schemas (version, unknown fields, sizes, bidi names)

## Measured (actual, not projected)

- Round trip from send to encrypted receipt, localhost, relay plus 2 bridges in one process, n=200 sequential: **p50 2.97 ms, p95 6.05 ms, max 9.39 ms**.
- RSS for that process (relay plus 2 bridges): **174 MiB**. A standalone daemon's RSS was not measured separately.
- Reconnect after a relay restart: about 3–6 s in the e2e test. This is bounded by the 5 s maximum reconnect backoff.

## Not verified / known gaps

- **Docker Compose demo:** blocked. Docker is not installed on this machine, and Compose is outside M1.
- **Linux:** covered only by CI (ubuntu-latest). **Windows:** native support (named-pipe control API, Startup-folder autostart) is exercised only by the windows-latest CI job; setup, autostart and MCP registration were not run on a real Windows machine.
- **Node 22.18** (the engines floor): not run. Only 24.22.0 and 25.9.0 were tested.
- **Two physical machines / separate OS users:** not run. M1 used two homes on one machine, which gives separate key stores and processes but one OS user.
- **TLS:** the relay speaks plain HTTP. HTTPS comes from the Cloudflare tunnel or a reverse proxy, and the bridge does not refuse a remote `http://` relay (it only warns at `init`).
- Mailbox backpressure (1000-item cap) and multi-day offline expiry are implemented but not load- or time-tested.
- Forward secrecy, key rotation, OS keychain storage and external crypto review are absent. See docs/THREAT_MODEL.md.
- The daemon-race test passes, but a mutation check showed it does not reproduce the millisecond window that the start-order fix addresses. That fix is verified by reasoning only.
