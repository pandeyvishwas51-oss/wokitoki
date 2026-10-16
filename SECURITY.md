# Security policy

AgentMesh is pre-release (Milestone 1) and has had **no external security review**. Do not use it for sensitive data yet. Known limitations are listed in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md#known-gaps-not-defended-in-m1).

## Reporting a vulnerability

Report privately. Use the repository host's private vulnerability reporting (for example, GitHub "Report a vulnerability"). Do not open a public issue for an unfixed vulnerability. Include the affected component, reproduction steps, and impact. Maintainers aim to acknowledge reports within 7 days.

## Scope

In scope: the relay, the bridge, the CLI, the protocol and the crypto composition in this repository. Out of scope: vulnerabilities in libsodium, Node.js or other dependencies; report those upstream. Also out of scope: attacks that require an already compromised endpoint.
