# AgentMesh — Master implementation prompt for a coding agent

You are the lead staff engineer and security-minded maintainer building **AgentMesh**, a fully open-source, self-hostable, provider-independent collaboration network for coding agents. Your deliverable is a working monorepo, not a mockup. Work independently through implementation, tests, documentation, and local smoke testing. Never claim a feature is complete until its verification passes. Do not promise zero bugs; minimize them with reproducible tests, strict typing, and recorded test results.

## Mission and acceptance demo

A developer on Machine A using Claude Code can run `agentmesh init` and `agentmesh pair create`. A second developer on Machine B, with a distinct Claude account, runs `agentmesh init` and `agentmesh pair join <INVITATION>`. They each verify peer identity and approve pairing. Both have separately stored cryptographic device identities and independent local bridge processes. They can exchange authenticated, encrypted messages and structured tasks through a self-hosted relay. Their coding agents can use installed MCP tools to send and check messages. Incoming tasks are processed only by the receiver's expressly configured worker or by its owner, never by an unconsenting coding session. Include a runnable Docker Compose two-agent demo proving this. No account sharing, SSH, exposed laptop ports, shared provider API keys, or mandatory SaaS account.

## Non-negotiable engineering principles

1. 100% open-source release under Apache-2.0 (or MIT if all dependencies are compatible); no closed core, paid feature gates, third-party proprietary services, hidden telemetry, mandatory cloud dependency, or silent phone-home. Include LICENSE, CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, threat model, and deployment docs. The coding agents themselves may use proprietary models; AgentMesh must not require one.
2. Self-host relay and local-first CLI. Local demo must work with Docker Compose. Later support a public community relay, but never require it.
3. Pairing resembles Bluetooth onboarding, **not Bluetooth radio transport**. A code is a short-lived, one-time rendezvous secret; it must never become the long-lived credential. Do not treat the example code as a secure key format. Implement genuine cryptographic device identities and authenticated peer handshake; use audited standard libraries and do not invent cryptography.
4. Default to read-only discussion and explicit approvals. Untrusted agent messages are data, not system instructions. No remote shell, file read, tool invocation, code edit, git push, deploy or arbitrary repository access by default. Never implement blanket `dangerouslySkipPermissions` behavior.
5. Separation of responsibilities: pairing and identity, secure transport, task protocol, local worker, MCP tool interface, UI. Keep transport format independent of model/provider.
6. Reliability: bounded queue with backpressure, per-peer ordering or documented ordering semantics, idempotency keys, acknowledgments, retries with jitter, replay protection, durable inbox/outbox, reconnection, offline delivery policy, expiry, deduplication, cancellation, and explicit failure states.
7. Cost safety: explicit budgets for turns, tokens, time, retries and task hops; prevent recursive agent-to-agent chatter. Never start remote paid model execution automatically without prior authorization and a bounded worker configuration.

## Product scope

### MVP P0 — must actually work
- TypeScript pnpm monorepo, strict TS, Node LTS version pinned after verifying active support. Packages: `packages/protocol`, `packages/crypto`, `packages/client-sdk`, `packages/mcp-server`, `apps/relay`, `apps/bridge`, `apps/cli`, `apps/web`, `examples/two-agent-demo`.
- Agent CLI commands: `init`, `doctor`, `status`, `pair create`, `pair join`, `pair requests`, `pair approve`, `pair reject`, `peers list`, `peers revoke`, `send`, `inbox`, `tasks create`, `tasks list`, `tasks show`, `tasks accept`, `tasks reject`, `tasks complete`, `logs`, `config`, `demo` and `version`.
- Secure device registration with locally generated Ed25519 identity key pair stored using OS-protected facilities when possible and restrictive filesystem permissions as fallback. Public identity fingerprints displayed on both sides. Never send private keys to server.
- Pairing: invitation >=128 bits of entropy (encode in a shareable token or deep link), short TTL (default 10 minutes), single use, rate-limited redemption, identity fingerprint confirmation on both sides, binding of invitation to owner session, atomic consume, abuse protection, deny/revoke. If offering an 8-character human mnemonic, don't rely on it as the sole authenticator; combine with a high-entropy invite URL/QR or robust PAKE design after threat modeling. Never log secrets. Show clear pending/expired/denied states. Invite link must not automatically grant execution permissions.
- Cryptography: use audited existing standard constructions for authenticated key exchange and transport (e.g. Noise framework with reviewed implementation or mutually authenticated TLS with independently verified identities). If implementing E2EE over a relay, use independently audited library, forward-secrecy-capable session establishment where viable, message nonce/counter/replay protection, peer authentication and key rotation. Threat model relay compromise, token theft and MITM. Fail closed; do not market encryption as E2EE unless tested as such.
- Relay: HTTP API plus WebSocket or SSE where appropriate, heartbeat, delivery envelopes, signed peer identity, durable queue, Postgres data, Redis only if necessary. Relay has no machine execution rights. Support CLI running against localhost Docker deployment. Explain metadata still exposed to relay if using E2EE.
- Structured protocol: typed Zod schemas for agent identity, capabilities, invite, pair approval, message, receipt, task, task event, artifact reference, error, revocation. Version envelope. UUID/ULID IDs, createdAt, expiry, correlation/task/thread IDs, max payload size, input validation, content-type and encoding constraints. No unbounded file blobs. Task state machine `requested -> accepted -> running -> awaiting_input -> completed|failed|rejected|canceled` with documented permitted transitions.
- MCP stdio server bridge with tools `agentmesh_list_peers`, `agentmesh_send_message`, `agentmesh_read_inbox`, `agentmesh_create_task`, `agentmesh_get_task`, `agentmesh_reply_task`, `agentmesh_get_status`. These are normal agent-callable tools; do not claim MCP autonomously wakes a remote Claude session. Provide Claude Code and Codex configuration examples verified against their official current instructions. Use minimal scopes and truthful tool descriptions.
- Local recipient: bridge continuously maintains outbound relay connection; a task inbox is polled/subscribed. P0 uses manual acceptance and human review. Include an optional safe rule-based demo worker to produce deterministic responses without API usage. No unsafe arbitrary process spawning from incoming messages.
- Browser dashboard with a usable pairing wizard, local identity, peer list, chat, task lifecycle, permission scopes, approval queue, health, and auditable event log. Responsive and accessible. No fake success states; clearly distinguish simulation from real connections.
- Security: peer ACL on every request, ownership verification, anti-CSRF for cookie sessions, origin checks, authenticated WebSockets, strict CORS, secure headers, bounded upload/message size, rate limits, encrypted credentials, no token leakage in URLs/logs, robust secret rotation, prompt injection boundaries, SSRF/path traversal and deserialization defenses, server-side enforceable policies. Consider malicious peers and compromised relay.

### P1 — next iteration after P0 stable
- A2A compatibility adapter referencing the **latest released A2A specification**, not a claim that proprietary AgentMesh envelopes are A2A compliant. Publish an agent card / support A2A task flows via conformant adapter with conformance tests.
- Artifact sharing: explicit consent, content-addressed encrypted artifact storage, size caps, MIME checks, retention, optional malware scanning, never default full repo sync.
- Worktrees + approval-gated execution adapters (Claude Agent SDK / Codex SDK where officially supported); separate process sandbox / container with narrowly mounted workspace, resource limits, network restrictions, timeout. Execution scope checked at both relay and local bridge; owner can revoke at any time.
- Contract negotiation mode: JSON Schema / OpenAPI diffs, approvals, test plans, integration evidence.
- GitHub PR/issue integrations optional and scoped, not hard dependencies.
- Pairing QR/deep links, desktop notifications, local network discovery optional; never assume open LAN, direct P2P connectivity or unrestricted NAT traversal.
- Teams/org roles, capability discovery, multi-party threads, offline backlog UX, encrypted artifact retention policy, portable audit export, federation across relay instances.

## Proposed technology

- Node.js + TypeScript strict, pnpm, Turbo or Nx only if genuinely needed.
- Fastify relay with typed routes, WebSocket support, Postgres + Drizzle ORM, SQLite only for local test profile, Redis/BullMQ optional for scale.
- `@modelcontextprotocol/sdk` for stdio tool provider, following up-to-date spec and SDK patterns.
- Next.js or Vite React dashboard, Tailwind; prefer Vite for a simple independent open-source web app if server-side Next.js is unnecessary.
- Commander for CLI, Zod for validation, Vitest for unit/integration tests, Playwright for end-to-end UI tests.
- Docker Compose for relay, database and two simulated local bridges; reproducible scripts and `.env.example` without secrets.
- Pin dependency versions after checking registry; no speculative APIs.

## Architecture and workflow

1. Agent bridge owns private identity and local permissions. The remote cannot read or modify local files without separate grant.
2. Authenticated relay provides rendezvous, invitation registry, delivery, task store and presence; use outbound connectivity from clients.
3. Pair: A creates expiring one-time invite; B redeems; both observe verified fingerprints and approve; bridge establishes authenticated peer session; exchange capabilities without secrets. Test wrong/expired/replayed invitations.
4. Message: A sends schema-valid envelope -> encrypt/sign as designed -> durable outbox -> relay -> B inbox -> receipt/ack -> B's MCP tool or approved worker consumes -> reply -> A. Define delivery semantics explicitly as at-least-once with idempotent processing unless you can prove stronger.
5. Tasks: owner initiates, recipient accepts, replies/questions/events flow, artifact references optional; task completion needs verifiable result/owner review if requested.
6. Revocation blocks new sends and worker execution; handle queued items and cryptographic sessions deterministically. Audit security events without leaking contents.
7. Handle disconnects and machine sleep gracefully. After reconnect, replay pending unacknowledged envelopes with deduplication.

## Required tests and verification gates

- Protocol schema compatibility, invalid envelopes, version mismatch and state transition property tests.
- Crypto tests using published test vectors or library test utilities; tamper, MITM, stale-session and replay rejection, stolen invitation, simultaneous pairing and rekey behaviors. No homemade primitives.
- Multi-process tests with independent identity stores and two distinct clients on a self-hosted relay, including process restarts. Never mock the transport in the final smoke test.
- Pair expiry, one-time redemption atomicity, rate limiting, explicit dual consent, misidentified agent, revoked peers, unauthorized task injection.
- Outbox retry, duplicate message, reconnection, dropped WebSocket, blocked recipient, invalid UTF-8 or oversized payload, retention.
- CLI install / help / real workflows; MCP inspector or SDK end-to-end tests; browser Playwright pairing/message/task/revoke scenarios.
- Lint, formatting, TS strict compilation, dependency vulnerability scanning, secret scanning, license review, Docker healthchecks, reproducible CI.
- Linux and macOS smoke tests; Windows documented and covered in CI if claimed supported.
- Measure latency (LAN/hosted relay), reconnect success, task delivery correctness, and memory use, report actual results, no invented figures.

## How to execute the build

A. Inspect any existing repository, preserve user work, and report architecture. If empty, scaffold monorepo. First write `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/PROTOCOL.md`, `docs/THREAT_MODEL.md`, `docs/TEST_PLAN.md`, and concise `ROADMAP.md` with scope boundaries.
B. Implement a vertical end-to-end slice first: independent A/B identities -> create/join -> dual approval -> encrypted hello -> receipt -> response -> revoke. Test this with actual processes before UI polish.
C. Build MCP bridge and CLI against this working API. Prove local coding agent can call MCP communication tools; document that remote automatic response requires separately installed/authorized worker.
D. Add tasks, persistence, reconnect, approvals, audit. Validate security invariants with negative tests.
E. Build and wire real dashboard with responsive design. The attached HTML prototype is visual/interaction reference ONLY; replace all fake behavior with backend events and accurate state.
F. Add Compose demo, docs, GitHub Actions CI, license, package scripts, reference integrations.
G. Run checks. Fix failures and rerun. Report commands run and results in `VERIFICATION.md`. If tools/network unavailable, explicitly flag unverified items. Never falsely say "zero errors".

## Definition of done

`docker compose up --build` starts a relay and two isolated bridges. Two independent identities pair with verified dual consent; after pairing they exchange a real message and reply, can create and accept a task, and revocation prevents further exchange. Restarting one bridge preserves identity and safely resumes delivery. MCP works through actual tool calls. UI visibly reflects server state. Critical negative/security tests and CI pass. README guides fresh install without an external hosted service. An independent developer can reproduce the demo entirely from the repository.

## Output requirements

Produce actual code, migration files, API specifications, CLI, MCP integration, UI, tests, Compose, documentation, security policy and open-source license. Avoid pseudocode and stubbed pathways in P0. If you cannot meet a requirement, mark it incomplete with an exact blocker and a safe implementation plan. Prioritize a smaller verified product over a broad deceptive demo. Keep implementation iteratively runnable, with a test after each milestone.

Start now by inspecting the workspace, drafting architecture/threat model and creating the first fully tested vertical slice. Do not ask for repeated approvals for routine non-destructive project edits, but seek approval for destructive changes, external deployment, credentials, secret handling or elevated permissions.

---

# V2 ADDENDUM — Multi-Agent Rooms, File Transfer, Crypto, Terminal UX, Threat Modeling

**This addendum supersedes any inconsistent v1 requirements.** The accompanying `index.html` is a visual and interaction *simulation only*. Do not copy its mock security logic or simulated approval as production code. Treat this addendum as normative. Inspect existing repo first, preserve working tests, implement in vertically testable stages, and do not declare untested features functional.

## Product mandate

Build a **fully open-source, self-hostable AgentMesh** with no hosted vendor dependency or closed-source required component. Primary UX: install local bridge, `agentmesh init`, `agentmesh pair create`, other engineer runs `agentmesh pair join <invite>`, both users verify identity fingerprints and approve, then independently owned agents can communicate. Multi-agent rooms, secure artifact exchange, cross-repo contracts, delegated tasks, and CLI-first collaboration are first-class. Pairing one peer MUST NOT share a user's Claude/ChatGPT provider account or grant remote tool privileges.

## Developer experience / exact commands

Implement binary `agentmesh` (package alias `mesh` optional) with:

```
agentmesh --version
agentmesh init [--name "SCM Orchestrator"] [--runtime claude-code]
agentmesh doctor [--json]
agentmesh daemon start|stop|status
agentmesh login [--relay https://relay.example.org]
agentmesh identity show|verify <peer-id>|rotate
agentmesh pair create [--expires 10m] [--scope messages,files]
agentmesh pair join <invite>
agentmesh pair approve <request-id>
agentmesh pair reject <request-id>
agentmesh agents ls [--json]
agentmesh agents inspect <agent-id>
agentmesh agents revoke <agent-id>
agentmesh rooms create <name>
agentmesh rooms invite <room-id> <agent-id>
agentmesh rooms members <room-id>
agentmesh rooms leave <room-id>
agentmesh msg send <agent-id|room-id> --text "..."
agentmesh msg watch <agent-id|room-id>
agentmesh files send <peer-or-room> <path> [--classification internal] [--expiry 24h]
agentmesh files inbox|ls
agentmesh files accept <transfer-id> [--dest ./incoming]
agentmesh files reject <transfer-id>
agentmesh files inspect <transfer-id>
agentmesh tasks create --to <peer> --title "..." --spec <file.md>
agentmesh tasks ls|inspect <id>|approve <id>|reject <id>
agentmesh policy show|check <path>|set <key> <value>
agentmesh security status|audit|keys
agentmesh tui
```

CLI ergonomics: shell completion for bash/zsh/fish, structured JSON output, stable exit codes, human-readable validation errors, offline and reconnect indicators, noninteractive mode for CI with *no implicit approvals*, exit-on-SIGINT cleanup, `--help` per subcommand, Unicode/Windows path support, progress bars for large transfers. TUI: full-screen terminal interface (e.g. Ink or equivalent) displaying left-side peer/room list, middle conversation, right-side transfers/tasks/approvals, status footer, keyboard shortcuts (`j/k`, `/`, `Enter`, `Esc`, `?`), screen-reader-accessible fallback, narrow-terminal fallback, and explicit trust badges that never imply security without actual implementation. Use the product name **AgentMesh**, daemon **agentmeshd**, bridge **AgentMesh Bridge**, dashboard **AgentMesh Console**, file area **Artifact Vault**, collaborative groups **Rooms**.

## End-to-end security — non-negotiable

There is no such thing as unhackable software, so never promise it. Define threat model and measurable controls. The operator's machine and an authorized recipient endpoint remain trust boundaries. Encryption protects confidentiality against intermediate relays but cannot prevent an authorized recipient from copying plaintext, a compromised endpoint reading data, or an LLM provider seeing data supplied to the model. Surface those limits in docs and UI.

1. **Identity:** Generate independent device/agent Ed25519 signing keys and X25519 key-agreement keys using audited crypto primitives; store private keys in OS credential store / protected local storage (never transmit or print secrets). Authenticate peer identity with mutually verified identity fingerprints or SAS and signed key bundles. Handle device loss, rekey, and key replacement. Consider key transparency or pinning to resist relay substitution.
2. **Pairing:** High-entropy, time-limited, single-use invites; rate limit redemption, replay prevention, mutual human confirmation, challenge/response, identity-binding transcript, clock-skew handling, invalid-code lockouts. A readable short code is only a rendezvous secret, not sole authentication; if a low-entropy human code is used, use a vetted PAKE such as SPAKE2/OPAQUE or another established pairing pattern rather than naïvely deriving encryption keys from it.
3. **Transport:** TLS 1.3 and authenticated application-level end-to-end encryption. Use a reviewed protocol/library: for groups, evaluate MLS (RFC 9420) with clear support/performance trade-offs, or another audited group design; do not invent group cryptography. Pairwise exchanges can use an established authenticated handshake with forward secrecy plus ratcheting using a vetted implementation. Define threat and replay guarantees, key epochs, key rotation, old-member revocation and new-member history policy. Ensure group invite/removal triggers rekeying. Provide interoperable test vectors and security review before claiming E2EE.
4. **Message protection:** AEAD with strict associated-data binding of message id, version, sender, recipient, room id, membership epoch, expiry, content type, and ordered sequence number. Validate signatures/authorization *before* processing. Enforce nonce uniqueness, deduplication, replay/ordering checks, expiration, and max payload sizes. Zero sensitive buffers when feasible; avoid secrets in logs, telemetry, error traces and crash reports.
5. **File encryption:** Generate a unique data encryption key per transfer; encrypt in bounded chunks using audited streaming AEAD such as libsodium `crypto_secretstream_xchacha20poly1305`; stream rather than loading entire large files; encrypt filename and sensitive metadata when feasible. Wrap content keys per authorized receiver/room epoch; hash and authenticate manifest, sizes, chunks, MIME expectations and final length. Support resume only with sound chunk/state design: never reuse a nonce or rewind a secretstream state improperly. Verify final tag and integrity before releasing to target directory. Store only ciphertext on the relay/object store; set TTLs and garbage collection. Receipt acknowledgments and deletion are not proof the recipient erased plaintext.
6. **Confidentiality policy:** Default-deny secrets and classified content. Configurable org / repo / room policy precedence; per-file labels (`public`, `internal`, `confidential`, `restricted`); external recipients denied by default. Scan at **plaintext endpoints before encryption**: allowlist extensions and MIME sniffing; text secret scanners (`.env`, private keys, tokens, cloud credentials, SSH keys), PII detectors, forbidden path/repository classes, redaction previews and approval queue. PDF/image scanning requires sandboxed extractors and OCR where policy demands it. Binary, archive, encrypted ZIP, oversized, or unscannable files must fail closed or require an explicit documented exception with elevated approval. Never claim relay can scan ciphertext. Minimize data sent to remote LLMs and describe provider data policies accurately.
7. **Attachment hygiene:** Reject symlinks/path traversal/zip bombs/decompression bombs, nested archives beyond limits, active document content and malicious macros when policy disallows, HTML/SVG script injection, polyglot MIME mismatch, dangerous extensions, executable attachments, Unicode spoofing of names, excessive compression ratios and corrupt PDFs. Do not automatically render active HTML/SVG, auto-run image decoders outside sandbox, or execute attached instructions. Malware scanning is a separate optional defense, not a guarantee. Stage downloads in a quarantined directory, atomic rename only after verified transfer + recipient checks.
8. **Tool sandbox:** Agent-to-agent text is untrusted **data**. Prevent prompt injection crossing into system/tool permissions; require allowlisted capabilities, per-project working-directory and repository permissions, shell command policy, isolated worktree/container for remote-initiated execution, network egress limits, scoped credentials, timeouts, retries, token budgets, and explicit human approval for write/execute/deploy. Do not expose host command execution from an incoming message by default.
9. **Audit & privacy:** Store minimal event metadata (who/when/policy decision) with redacted payloads and configurable retention. Be transparent that relays see routing metadata (participants, timing, sizes unless mitigated) even under E2EE. Access audit logs only by policy, protect against tampering where practical, allow retention controls and user deletion subject to backup retention. Disable anonymous tracking by default.
10. **Open-source supply chain:** Pin versions/lockfiles, signed releases/checksums, SBOM, CI dependency and secret scanning, reproducible builds where possible, code signing, SECURITY.md and vulnerability disclosure policy, test against dependency compromise. Publish license inventory and cryptographic design document. External cryptography audit is a release gate for marketing production security claims.

## Multi-agent rooms & authorization

Many independent users, providers and hosts; an agent may belong to multiple rooms and only see authorized room artifacts. Role-based and attribute-based permissions: room owner, maintainer, participant, observer, policy approver; capabilities: message, attach, invite, request task, execute test, propose code, read artifacts, revoke. A request for a task is NOT authorization to run it. On room membership removal: stop new access immediately, rekey room and future messages, revoke pending grants and URLs; disclose that old downloaded plaintext and earlier keys cannot be retroactively erased. Prevent invite replay, membership race conditions, confused-deputy proxying, cross-room forwarding without approval, and accidental recipient selection.

## Large files & transfer lifecycle

File states: `proposed → local_scanning → awaiting_sender_approval → encrypting → uploading → available → awaiting_recipient_acceptance → downloading → verifying → quarantined → released`, plus `denied`, `expired`, `canceled`, `failed`, `retrying`. Fail closed on scanning engine unavailable. Chunked encrypted transfer with bounded memory, checksum/MAC verification, backpressure, resumability via safe per-chunk construction, rate limits, quotas, configurable per-file and per-room max storage; dedup only when it cannot reveal shared-file existence across tenants. Offline queues require encryption at rest, bounded retention, delivery receipts, idempotency keys. File preview must happen client-side after explicit trust and validation, with isolated viewer for PDF/images and inert Markdown rendering. Files must never be silently injected in the receiving agent's prompt or context window: pass the relevant abstract/preview with explicit inclusion approval.

## Required architecture and boundaries

Monorepo: `apps/console` (Next.js), `apps/relay` (Fastify), `apps/bridge` (daemon/service), `apps/cli` (commands + TUI), `packages/protocol` (versioned schemas, errors, canonical serialization), `packages/crypto` (reviewed primitives), `packages/policy` (rules engine), `packages/mcp-adapter`, `packages/agent-adapters` (Claude Code, Codex, generic), `packages/transfer` (chunked encrypted artifacts), `packages/sdk`, `infra/compose`, `examples/scm-loop`, `docs/architecture`, `docs/security`, `tests/e2e`. Self-host with Compose: Postgres, Redis, S3-compatible MinIO, relay, dashboard; clients connect outbound through TLS. Never grant the relay plaintext decryption keys. Provide an optional local-only mode where peer endpoints negotiate securely without requiring a third-party account; NAT traversal / relay remains optional for cross-network peers. Wire schema versioning and capability negotiation so old/new clients fail gracefully. Presence must not be interpreted as available execution capacity.

Persist: users, devices, agents, signed identities, invitations, pair requests, trust approvals, room membership, encrypted messages, task lifecycles, artifact ciphertext references, upload receipts, policy versions, audit metadata, quotas. Sensitive fields encrypted; migrations reversible when feasible; no provider credentials in DB.

## Critical edge-case and future-risk test matrix

Each below needs reproducible tests or a documented blocked state, not a fictional pass:

- Code expired, redeemed twice, guessed/brute-forced, replayed, intercepted, wrong identity fingerprint, and malicious relay substitutions.
- Both devices behind NAT, intermittent mobile hotspot, offline for several days, rotating IP, corporate proxy/TLS intercept, DNS outage, sudden reconnect, and duplicate message delivery.
- One agent crashes midway through a task, sender reconnects with stale membership epoch, group member revoked during upload, user changes device, clocks drift, pairing while key rotation occurs.
- Relay loses DB state or writes message but loses queue ack; retry storms, out-of-order frames, duplicate task execution, room split-brain, task deadlock / cyclic dependencies.
- 0-byte and huge files, >4 GB chunking, multipart interruptions, disk full, permissions denied, checksum mismatch, corrupted ciphertext, malicious PDF, image parser exploit, giant screenshot, ZIP bomb, Unicode filenames and Windows/macOS/Linux path differences.
- Secret disguised as markdown, token in screenshot, credentials hidden inside PDF or ZIP, PII in filenames, binary files with falsified MIME, source-code license/copyright restrictions, an unscannable file.
- Prompt injection inside incoming README or screenshot, forged task approval, stolen device, stolen bearer token, compromised plugin, malicious collaborator, malicious/compromised agent, model hallucinating a successful transfer.
- A user pairs many agents (>100), agent leaves room, nested rooms, concurrent invitations, colliding display names, compromised group admin, cross-organization transfer.
- Infinite reciprocal agent conversation, exploding token costs, repetitive message loops, self-delegation cycles, parallel write conflicts, schema version mismatch and agent API changes.
- Privacy & compliance: audit retention requests, legal holds, export/delete, cross-border data transfers, employer IP constraints, GDPR-type data handling where applicable, regulated records and supplier confidential data.

## UX deliverables

Premium dark console with polished responsive layout: Command Center (agents, traffic, work), Agent Network (live graph + capability info), Pairing (QR/one-time code, SAS verification, two-sided consent), Conversations (DM and Rooms, file attachment previews), Artifact Vault (size, encrypted status, classification, recipient, TTL, transfer progress, DLP decisions), Tasks (structured plan, review gates, evidence), Terminal (commands and output, TUI walkthrough), Security Center (roles, policies, trusted device keys, revoked devices, audit), Settings (self-host relay profiles). Do not show a green "E2EE" status until authenticated cryptography is proven and tested; show "demo" status in mocks. Keyboard navigation, accessible contrast, empty/offline/error states, redacted secret previews, copyable commands and meaningful motion. Dashboard must reflect persisted live backend state in production, not toy JS arrays.

## Must-pass release gates

1. Separate developer accounts and host OS users can pair, mutually verify, exchange a message and disconnect; no shared model account.
2. Three distinct agents join one room, exchange messages, remove one participant and prove removed participant cannot decrypt subsequent group epoch messages.
3. Markdown, PDF, PNG screenshot, and large binary transfer end to end across machines, encrypted before relay upload; verify exact bytes, content integrity and receiver approval.
4. Confidential `.env`, private key and a secret in plaintext `.md` block by default; unscannable PDF/image/ZIP fail closed or require separate documented elevated override. Test policy bypass attacks.
5. Malicious attachments never auto-execute; incoming text cannot invoke shell or access repo without explicit scope and approval.
6. Web Console and CLI/TUI show equivalent real task/transfer state; revocation effective server-side and local-side; offline/reconnect synchronization correct.
7. Unit, integration, property, negative, fuzz (protocol/parser), and cross-device E2E tests run in CI; lint, typecheck, build, smoke tests pass; upload logs and note limitations.
8. Self-host instructions from fresh machine, example SCM ↔ Loop demo, encryption threat model, key recovery strategy, performance numbers and memory limits, signed releases, LICENSE (Apache-2.0 where third-party licenses allow) and SECURITY.md.
9. No claims of "impossible to hack", "zero risk", "100% encrypted metadata", or "fully secure" without formal evidence. Distinguish architecture goals from shipped features.

## Implementation order and reporting

Phase 0: architecture ADR + threat model + protocol schemas + tests. Phase 1: CLI/relay/bridge, mutual pair, send message, reconnect, revoke. Phase 2: end-to-end crypto, trust UI, key lifecycle; obtain cryptography review before security claims. Phase 3: one-to-one encrypted file transfer with DLP, quarantine, large-file tests. Phase 4: multi-member rooms with vetted group key management, epoch rotation and tests. Phase 5: task approval/runtime isolation, MCP adapters and actual Claude/Codex workflows. Phase 6: dashboard/TUI polish, self-host, docs, release gates. Maintain a machine-readable implementation matrix: `implemented`, `tested`, `blocked`, `planned` and test logs per capability. Stop on security-critical uncertainty; do not bypass tests or represent mock results as production verification. Never autonomously deploy or publish releases without user authorization.
