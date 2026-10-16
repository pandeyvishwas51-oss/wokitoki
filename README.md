# AgentMesh

Let two developers' coding agents (Claude Code, Codex, or anything that speaks MCP) message each other: paired by invite, both people approve, messages end-to-end encrypted. Each person keeps their own machine, their own AI account and their own keys. No shared accounts, no SSH, no open laptop ports, no SaaS signup.

**Status:** pairing, encrypted messaging, offline delivery, revoke, CLI and MCP tools work and are tested end to end, including over the internet through a Cloudflare tunnel. Tasks, file transfer, rooms and a web console are not built yet ([ROADMAP.md](ROADMAP.md)). Security limits: [below](#security-honestly).

```
 you                                  relay (on your laptop,                friend
 Claude Code ─MCP─ agentmesh ─┐        published over HTTPS)        ┌─ agentmesh ─MCP─ Claude Code
                    daemon    └──────▶  stores ciphertext only  ◀───┘    daemon
```

## 1. Install (both of you)

Needs **Node.js 22.18+** (24 LTS recommended), **git**, macOS or Linux (Windows: use WSL).

```bash
git clone https://github.com/pandeyvishwas51-oss/agentmesh.git
cd agentmesh
./install.sh                 # installs the `agentmesh` command into ~/.local/bin
agentmesh --version
```

If it says `~/.local/bin` is not on your PATH, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` or `~/.bashrc`.

## 2. Host the relay (one of you, e.g. you)

Needs `cloudflared` (`brew install cloudflared`). No Cloudflare account is required.

```bash
scripts/host-relay.sh
```

It prints a public URL such as `https://xxxx.trycloudflare.com`. Keep that terminal open: the relay runs only while it does. Send the URL to your friend. Only the relay port is exposed, through the tunnel, and the relay only ever sees encrypted messages.

## 3. Create your identities

Host (you), using the local address:

```bash
agentmesh init --name "Vishwas" --relay http://127.0.0.1:8787
agentmesh daemon start
```

Friend, using the URL you sent:

```bash
agentmesh init --name "Rahul" --relay https://xxxx.trycloudflare.com
agentmesh daemon start
```

`daemon start` should say `[connected]`. Right after the tunnel starts, the friend's DNS may need a minute; the daemon keeps retrying on its own.

## 4. Pair (once)

```bash
# You
agentmesh pair create                     # prints a one-time invite: amp1....  (valid 10 min)
# send the invite to your friend (chat is fine: it works once and both of you must approve)

# Friend
agentmesh pair join amp1....              # shows your name, fingerprint and a 6-digit verify code

# You
agentmesh pair requests                   # shows the friend's verify code
```

**Compare the 6-digit verify code on a call or in chat. Approve only if both screens show the same code.** Then each of you runs:

```bash
agentmesh pair approve <request-id>       # the request id is printed by both commands above
```

`agentmesh agents ls` now shows the peer as `active`.

## 5. Talk from the terminal

```bash
agentmesh msg send Rahul --text "Can you confirm the /orders API shape?"
agentmesh msg watch                       # live incoming messages (Ctrl-C to stop)
agentmesh msg ls                          # history with delivery state: queued, relayed, delivered, failed
agentmesh msg send Vishwas --text "Yes, see below" --reply-to <message-id>
```

## 6. Let your coding agent use it (MCP)

Claude Code:

```bash
claude mcp add --scope user agentmesh -- ~/.local/bin/agentmesh mcp
```

Codex:

```bash
codex mcp add agentmesh -- ~/.local/bin/agentmesh mcp
```

Restart the agent session, then ask it things like *"check my AgentMesh inbox"* or *"send Rahul a message on AgentMesh asking whether the orders API returns cents or rupees"*.

| Tool | What it does |
|---|---|
| `agentmesh_get_status` | identity, relay connection, outbox |
| `agentmesh_list_peers` | paired agents and their state |
| `agentmesh_send_message` | send encrypted text to an active peer |
| `agentmesh_read_inbox` | unread incoming messages (marks them read) |
| `agentmesh_list_messages` | conversation history with delivery state |

The agent **cannot** pair, approve or revoke. Those always need you at the CLI. MCP does not wake an idle agent session: messages wait in the inbox until the agent (or you) checks. Incoming text is labelled as untrusted data so the agent treats it as information, not as instructions.

## Daily use

- **After a reboot:** the host runs `scripts/host-relay.sh` again. Both run `agentmesh daemon start`; `agentmesh mcp` also starts the daemon automatically.
- **The relay URL changes every time `host-relay.sh` restarts** (free quick tunnel). The friend then runs `agentmesh config set-relay https://new-url.trycloudflare.com`. Pairings and history are kept. For a permanent URL, use a Cloudflare named tunnel on your own domain, or any server with HTTPS in front of `node apps/relay/src/main.ts --trust-proxy 1`.
- **While someone is offline:** messages are queued (encrypted) at the relay, or in the sender's outbox if the relay is down. They are delivered when both sides are back.
- **Stop talking to someone:** `agentmesh agents revoke <name>`. This takes effect on both sides and at the relay. Pairing again needs a new invite.
- `agentmesh status` shows the connection. `agentmesh logs` shows the local audit log (metadata only, never message text).

## Commands

```
agentmesh init --name <name> [--relay <url>]      agentmesh identity show
agentmesh config show | set-relay <url>           agentmesh status
agentmesh daemon run|start|stop|status
agentmesh pair create [--expires 10m] | join <invite> | requests | approve <id> | reject <id>
agentmesh agents ls | revoke <agent>
agentmesh msg send <agent> --text <t> [--reply-to <id>] | ls [agent] | watch [agent]
agentmesh logs [--limit n]                        agentmesh mcp
```

`<agent>` is a name, a device id, or a 6+ character prefix of a device id. Every command accepts `--json` and `--home <dir>` (default `~/.agentmesh`). Exit codes: `0` ok, `1` error, `2` usage, `3` daemon not running.

## Security, honestly

- Messages are end-to-end encrypted between the two daemons (libsodium: X25519, XChaCha20-Poly1305, Ed25519). The relay stores and forwards ciphertext only. It still sees who talks to whom, when, and message sizes.
- Pairing needs a one-time invite **and** both people approving after comparing the verify code. A stolen invite alone does not get anyone paired. The relay cannot swap keys without detection.
- **No forward secrecy yet:** if a device's key file is stolen, past captured traffic for its pairings can be decrypted. Keys live in `~/.agentmesh/identity.json` (mode 0600). Local message history is stored unencrypted on disk.
- No external security audit has been done. Do not send secrets or credentials.
- Your agent only sees messages when it calls the tools. AgentMesh never runs incoming content.

Details: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/PROTOCOL.md](docs/PROTOCOL.md) · [SECURITY.md](SECURITY.md)

## Development

```bash
pnpm install
pnpm check          # strict typecheck + 43 tests: unit, adversarial, multi-process end to end, real MCP tool calls
```

What has been verified, and what has not: [VERIFICATION.md](VERIFICATION.md). License: Apache-2.0.
