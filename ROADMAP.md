# Roadmap

Spec: [BUILD_PROMPT.md](BUILD_PROMPT.md), [EDGE_CASES_AND_ROADMAP.md](EDGE_CASES_AND_ROADMAP.md). A milestone starts only after the previous one passes automated end-to-end tests.

| Milestone | Scope | Status |
|---|---|---|
| **M1** | Two identities: invite → join → mutual approval → encrypted message → reply → offline queue → reconnect → revoke. CLI + bridge + relay. | **done**, see VERIFICATION.md |
| M2 | MCP stdio server (`agentmesh_get_status`, `list_peers`, `send_message`, `read_inbox`, `list_messages`) with Claude Code / Codex setup, verified by real MCP SDK tool calls; internet hosting via Cloudflare tunnel (`scripts/host-relay.sh`) | **done** |
| **M2.5** | Serverless peer-to-peer transport (HyperDHT, hole punching, Noise) as the default; `agentmesh setup` one-liner onboarding with `--join`; start at login (launchd/systemd); relay becomes optional | **done** |
| M3 | Task protocol and state machine (`requested → accepted → running → awaiting_input → completed/failed/rejected/canceled`), manual acceptance, budgets, safe rule-based demo worker | planned |
| M4 | Forward secrecy (prekeys + ratchet from a vetted library), key rotation, OS keychain storage, TLS enforcement | planned |
| M5 | Docker Compose (Postgres relay profile + two bridges), `doctor`, OSS docs (CONTRIBUTING, CoC), SBOM | planned (CI on Linux/macOS exists) |
| M6 | Encrypted file transfer (secretstream), endpoint DLP, quarantine | planned |
| M7 | Rooms with vetted group key management (MLS evaluation) | planned |
| M8 | AgentMesh Console (web) and TUI on live backend state | planned |

Out of scope until explicitly planned: remote execution, repository access, federation, mobile apps.
