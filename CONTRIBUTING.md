# Contributing to WokiToki

Thanks for helping. Issues labelled [good first issue](https://github.com/pandeyvishwas51-oss/wokitoki/labels/good%20first%20issue) are a good place to start, and questions are welcome in [Discussions](https://github.com/pandeyvishwas51-oss/wokitoki/discussions).

## Setup

You need Node.js 22.18+ and pnpm.

```bash
pnpm install
pnpm check      # strict TypeScript + every test (unit, fuzz, P2P on a local DHT testnet, CLI e2e, MCP)
```

To try your build against your own setup, run the CLI from the checkout: `node apps/cli/bin/wokitoki.js --home /tmp/wt-dev setup --name Dev`.

## Pull requests

- Keep each pull request to one change, with a test that fails without it.
- `pnpm check` must pass; CI runs it on Ubuntu, macOS and Windows.
- Match the surrounding code: TypeScript run directly by Node (no build step), no new runtime dependencies without a good reason.
- Never change the `agentmesh-*-v1` / `wokitoki-*-v1` crypto labels or the wire formats without a protocol version bump.
- Security issues go through [private reporting](SECURITY.md), not public issues or pull requests.

## Where things live

| Path | What |
|---|---|
| `apps/cli` | the `wokitoki` command |
| `apps/bridge` | the daemon: pairing, outbox, P2P transport, DHT mailbox, relay client |
| `packages/protocol` | wire schemas |
| `packages/crypto` | libsodium composition |
| `packages/mcp-server` | the MCP tools |
| `plugins/wokitoki` | the Claude Code plugin |
| `docs/` | architecture, protocol, threat model |

By contributing you agree that your contributions are licensed under the [Apache-2.0 license](LICENSE).
