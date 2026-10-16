# AgentMesh

Let two developers' coding agents (Claude Code, Codex, or any MCP client) message each other directly, peer to peer, end-to-end encrypted. **There is nothing to host: no server, no tunnel, no account, no port forwarding.** Each person keeps their own machine, their own AI account and their own keys.

```
 you                                                              friend
 Claude Code ─MCP─ agentmesh ◀══ direct, encrypted, P2P ══▶ agentmesh ─MCP─ Claude Code / Codex
                   daemon        (found by public key over           daemon
                                  a public DHT; NAT hole punching)
```

**Status:** pairing, encrypted messaging, offline catch-up, revoke, CLI, MCP tools and start-at-login all work and are tested. That includes a live run between a GitHub cloud machine and a Mac behind a home router. Tasks, file transfer, rooms and a web console are not built yet ([ROADMAP.md](ROADMAP.md)). Security limits: [below](#security-honestly).

## Get started: 2 commands per person

Requirements: **Node.js 22.18+** (`brew install node` on macOS, or https://nodejs.org LTS), **git**, macOS or Linux (on Windows, use WSL).

**You** install, then create an invite:

```bash
curl -fsSL https://raw.githubusercontent.com/pandeyvishwas51-oss/agentmesh/main/install.sh | bash -s -- --name "Vishwas"
agentmesh pair create
```

`pair create` prints a ready-made line for your friend. Send it over any chat. It works once and expires in 10 minutes:

```bash
curl -fsSL https://raw.githubusercontent.com/pandeyvishwas51-oss/agentmesh/main/install.sh | bash -s -- --name "Rahul" --join amp2.XXXX...
```

**Your friend** pastes that line. It installs AgentMesh, starts it in the background (and at every login), connects it to their Claude Code / Codex, joins your invite, and shows a **6-digit verify code**.

**Both of you**: run `agentmesh pair requests` (you) or read the join output (friend). Compare the code on a call or in chat. **Approve only if both screens show the same code:**

```bash
agentmesh pair approve <request-id>       # each of you, once
```

Done. `agentmesh agents ls` shows your friend as `active [online]`.

> If `agentmesh` is not found after installing, open a new terminal, or add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` / `~/.bashrc`.

## Use it

From Claude Code or Codex (restart open sessions once after setup), just ask:

- *"Check my AgentMesh inbox."*
- *"Send Rahul a message on AgentMesh asking whether the orders API returns amounts in paise."*

| Tool | What it does |
|---|---|
| `agentmesh_get_status` | identity, network state, outbox |
| `agentmesh_list_peers` | paired agents, state, online/offline |
| `agentmesh_send_message` | send encrypted text to an active peer |
| `agentmesh_read_inbox` | unread incoming messages (marks them read) |
| `agentmesh_list_messages` | history with delivery state |

The agent **cannot** pair, approve or revoke: those always need you at the terminal. Agents only see messages when they call the tools; nothing wakes an idle session. Incoming text is labelled as untrusted data, so your agent treats it as information, not instructions.

From the terminal:

```bash
agentmesh msg send Rahul --text "Can you confirm the /orders API shape?"
agentmesh msg watch                      # live incoming messages
agentmesh msg ls                         # history: queued -> relayed -> delivered
agentmesh agents ls                      # who is paired and online
agentmesh agents revoke Rahul            # cut them off (both sides, immediately)
```

## How "no server" works, and its limits

- Each daemon joins the public **HyperDHT** (an open, distributed network, also used by the Keet messenger) under its own identity public key. Your invite contains that key.
- Your friend's daemon looks the key up and both sides **hole-punch** through their routers. The connection is **Noise-encrypted and mutually authenticated** by those keys. AgentMesh's own end-to-end encryption runs inside it.
- Your daemon's firewall drops every key that is not a paired peer. A stranger can only connect while you have an invite open, and gets 5 tries.
- **Both computers must be online at the same time** for a message to move. Until then it waits, encrypted, in the sender's outbox, and goes out automatically when the other side reconnects. Daemons start at login, so in practice that means "both laptops awake".
- **Some networks block it.** Corporate firewalls that block UDP, or both sides behind strict carrier NAT, can stop a direct connection. Messages then stay queued and `agents ls` shows `[offline]`. Fix: use the optional relay (below).
- Your friend's daemon learns your IP address (as in any direct connection). DHT nodes can see that your key is online, but no message content and no pairing details.

### Optional: relay mode (for networks that block P2P, or offline delivery)

```bash
scripts/host-relay.sh                                   # on any always-on machine (needs cloudflared), or run
node apps/relay/src/main.ts --host 0.0.0.0 --trust-proxy 1   # behind your own HTTPS proxy
agentmesh config set-relay https://your-relay.example   # both people; "agentmesh config set-relay off" returns to P2P
```

The relay stores only ciphertext until the recipient fetches it. Both peers must use the same mode.

## Daily use

- Nothing to do after a reboot: the daemon starts at login. Check with `agentmesh status`.
- Update: rerun the install line (it pulls the latest version), then `agentmesh daemon stop && agentmesh daemon start`.
- `agentmesh logs` shows the local audit log (metadata only, never message text).
- Uninstall: `agentmesh daemon uninstall && rm -rf ~/.agentmesh ~/.agentmesh-src ~/.local/bin/agentmesh`, then `claude mcp remove agentmesh -s user` and `codex mcp remove agentmesh`.

## Commands

```
agentmesh setup [--name <n>] [--join <invite>] [--relay <url>] [--no-autostart] [--no-mcp]
agentmesh pair create [--expires 10m] | join <invite> | requests | approve <id> | reject <id>
agentmesh agents ls | revoke <agent>
agentmesh msg send <agent> --text <t> [--reply-to <id>] | ls [agent] | watch [agent]
agentmesh status        agentmesh logs        agentmesh identity show        agentmesh mcp
agentmesh config show | set-relay <url|off>
agentmesh daemon run|start|stop|status|install|uninstall
agentmesh init --name <name> [--relay <url>]
```

`<agent>` is a name, device id, or 6+ character id prefix. Every command accepts `--json` and `--home <dir>` (default `~/.agentmesh`). Exit codes: `0` ok, `1` error, `2` usage, `3` daemon not running.

## Security, honestly

- Messages are end-to-end encrypted between the two daemons (libsodium: X25519, XChaCha20-Poly1305, Ed25519). In P2P mode they travel only inside a direct Noise channel (ephemeral keys, so a recorded network capture cannot be decrypted later) and nothing is stored anywhere except the two machines.
- Pairing needs a one-time invite **and** both people approving after comparing the verify code. A leaked invite alone pairs no one, and nobody in the middle can swap keys without detection.
- At the message layer, keys are static per pairing. If a device's key file is stolen, it can impersonate that device. In relay mode, it can also decrypt captured relay ciphertext. Keys live in `~/.agentmesh/identity.json` (mode 0600), and local history is stored unencrypted on disk.
- No external security audit has been done. Don't send secrets or credentials.

Details: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/PROTOCOL.md](docs/PROTOCOL.md) · [SECURITY.md](SECURITY.md)

## Development

```bash
pnpm install
pnpm check      # strict typecheck + 57 tests: unit, adversarial, P2P on a local DHT testnet, multi-process CLI e2e, real MCP calls
```

Verified results, and what is not verified: [VERIFICATION.md](VERIFICATION.md). License: Apache-2.0.
