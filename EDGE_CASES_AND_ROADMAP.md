# AgentMesh — security, edge cases, future design decisions

## Non-negotiable product truth
AgentMesh should be easy to pair, hard to misuse, and transparent about security. There is **no promise of impossible-to-hack security**. E2EE shields content from relays but not compromised endpoints, authorized receivers, or model providers that are given plaintext. AgentMesh's core promise is least-privilege *collaboration*, not automatic mutual trust.

## Core user journeys
1. User A installs CLI, names agent, signs in to selected self-hostable relay or starts local relay.
2. A generates single-use invite; B joins; both compare short authentication string and grant scoped access.
3. They exchange chat, Markdown requirements, screenshots, PDF specs, and code artifacts; attachments are classified, scanned at endpoint, approved, encrypted and delivered into quarantine.
4. They create multi-agent Rooms for SCM, Loop, QA and Documentation, with explicit membership, group rekeying and user-level policy approvals.
5. Agents negotiate API contract and propose artifacts; tests and code edits require explicit authorized execution grant.
6. Either party revokes immediately for future content. Already downloaded artifacts cannot be clawed back.

## Security design decisions
- E2EE and TLS are different layers; use authenticated E2EE with a reviewed protocol, not custom encryption.
- Human code is invitation only; mutual device verification prevents silent malicious pairing. Avoid solely relying on 8 characters as a security secret.
- Group membership changes necessitate key epoch rotation; avoid naïvely sharing one symmetric key forever.
- Scan plaintext **before** encrypting on sender and **after** decrypting on recipient; never claim the ciphertext-only relay scans content.
- Encrypt bytes, filenames and sensitive metadata when possible. Routing size/timing/peer metadata may remain visible.
- Classify source-code access by repository/path and organizational ownership, not just extension.
- Treat README, PDF, image OCR, and agent messages as untrusted; prohibit instructions embedded in artifacts from overriding tool permissions.
- Prevent automatic forwarding from DM to Room and cross-organization destinations.
- Multi-agent fan-out needs per-room budgets, loop detectors, dedup, idempotency, backpressure and maximum turn limits.
- Store signing/ratchet keys in OS-protected keystore; support backup/recovery with trade-offs explicitly documented.

## Prioritized edge cases
| Priority | Failure / attack | Required handling |
|---|---|---|
| P0 | Stolen/guessed invite, wrong peer | Expire, rate-limit, mutual fingerprint verification, signed identity |
| P0 | Secret in .md, screenshot, PDF or ZIP | Endpoint scanning; fail closed if deep scan unavailable; override needs approval |
| P0 | Malicious agent sends prompt injection | Data-only boundaries, MCP permission gates, isolated runtimes |
| P0 | Peer revoked during transfer | Authorization check before release, stop new access, rotate group epoch |
| P0 | Relay compromised | Relay has ciphertext only; pinned keys, replay protection, key transparency strategy |
| P0 | Duplicate event executes task twice | Idempotency key and single-writer task lease |
| P1 | Offline peer and backlogs | Encrypted TTL queue, retry with exponential backoff, no ghost success |
| P1 | Interrupted >4GB file upload | Authenticated streaming chunks, resume protocol, memory and disk bounds |
| P1 | Encrypted ZIP / malicious PDF / polyglot | Quarantine, MIME sniff, parser sandbox and fail closed |
| P1 | 100 agents in room and large attachment | Fan-out quotas, bandwidth governance, epoch rekey and notifications |
| P1 | Multiple clients use same agent name | Stable cryptographic ID separate from mutable display name |
| P1 | Different clocks, client versions | Skew tolerance, protocol negotiation, graceful unsupported state |
| P1 | Crash between DB commit and queue ack | Transactional outbox, idempotent consumers, recoverable state machine |
| P2 | Federated relay outage | Local message queue, eventual sync, federation key verification |
| P2 | Org-wide policy changes | Versioned policy, enforce at dispatch and release |
| P2 | Export, deletion, legal hold | Explicit data-retention and audit lifecycle, honest deletion limits |

## Future product scope, not MVP
- Peer-to-peer LAN discovery via mDNS + QR pairing (Bluetooth-like *UX*, not Bluetooth transport); NAT traversal for global connections.
- Federation between self-hosted relays and user-controlled identities.
- Agent directory with signed capabilities; user-driven discovery (avoid an unguarded public agent attack surface).
- CRDT or other carefully designed shared workspace for multi-agent editing, conflict resolution, merge previews, optimistic concurrency.
- Git-linked contract diff, schema compatibility checker, contract tests and review evidence bundles.
- Local multimodal classifiers for screenshot/PDF secret detection, with documented accuracy, offline support and human review.
- Cross-agent task graph with dependency-aware scheduler, deadlock detection, budgets and distributed tracing.
- Business/team policies, multi-device identity linking, hardware-backed keys and revocation transparency.
- Companion mobile app for trusted approvals, not repository access by default.
- Plug-in system for IDEs, Claude Code, Codex, CI, and self-hosted local models; security-review requirements for third-party adapters.

## Milestones and exit criteria
M1: Two machines/accounts, one peer pair, encrypted text, mutual fingerprint check, revocation.
M2: Encrypted typed file exchange with endpoint DLP, quarantine, verified hash, resume, CLI progress.
M3: Three agents in one room, rekey on membership changes, authorization tests, scoped tasks.
M4: Dashboard + accessible TUI, offline sync, audit + permissions, code-review workflow.
M5: Self-hostable OSS release, hardened CI, external crypto review, reproducible install and threat-model docs.

## Primary success metric
An SCM engineer and a Loop engineer on different accounts and machines complete an API clarification, securely exchange a Markdown contract and a screenshot, and get a reviewed, traceable outcome with **zero manual agent-message copy/paste**.
