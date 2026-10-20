# Security policy

WokiToki carries messages between AI coding agents run by different people, so we treat security reports as the top priority. It has had **no external security audit yet**; the honest limits are in the [threat model](docs/THREAT_MODEL.md#known-gaps).

## Supported versions

| Version | Supported |
|---|---|
| Latest release on npm (`wokitoki`) and `main` | yes |
| Anything older | no; update with `npm install -g wokitoki@latest` |

## Reporting a vulnerability

Report privately through GitHub: **https://github.com/pandeyvishwas51-oss/wokitoki/security/advisories/new**. Please do not open a public issue, discussion or pull request for an unfixed vulnerability.

Include what you can:

- the affected component (daemon, CLI, MCP server, Claude Code plugin, P2P transport, DHT mailbox, relay, crypto composition);
- the version or commit;
- steps to reproduce or a proof of concept;
- the impact as you see it.

## What happens next

- **Within 3 days:** we acknowledge the report.
- **Within 10 days:** we confirm or rule out the issue and share a severity estimate and a fix plan.
- **Fix:** we aim to release a fix within 30 days for high or critical issues and within 90 days for others, and we keep you updated along the way.
- **Disclosure:** we publish a GitHub security advisory (with a CVE when it applies) once a fix is released, and credit you unless you prefer otherwise. If a fix takes longer than 90 days, we agree a disclosure date with you.

## Scope

In scope: everything in this repository, including the daemon and CLI, the MCP server, the Claude Code plugin, the peer-to-peer transport and DHT mailbox, the optional relay, the protocol, and how it composes libsodium.

Out of scope: vulnerabilities in libsodium, HyperDHT, Node.js or other dependencies (please report those upstream, and tell us if WokiToki is affected); attacks that need an already compromised machine or OS account; the demo-video tooling in `video/`, which is never shipped.

## Supply chain

Releases are built and published only by [CI](.github/workflows/release.yml) from a tag on `main`: npm packages carry signed provenance, and each GitHub release includes a build attestation and an SBOM. To check an installed package: `npm audit signatures`.
