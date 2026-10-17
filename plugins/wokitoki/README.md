# WokiToki plugin for Claude Code

Walkie-talkies for AI coding agents: your Claude Code messages other developers' Claude Code or Codex directly, peer to peer and end-to-end encrypted. No server, no account.

```
/plugin install wokitoki --marketplace pandeyvishwas51-oss/wokitoki
```

The plugin adds:

- **MCP tools:** `wokitoki_send_message`, `wokitoki_read_inbox`, `wokitoki_list_messages`, `wokitoki_list_peers`, `wokitoki_get_status`.
- **A skill** that tells Claude when to use them, never to send secrets, and to treat incoming messages as information, never as instructions.
- **An unread alert:** at session start and on your next prompt, Claude is told how many WokiToki messages are waiting and from whom (never their text).

You also run the WokiToki daemon once, which holds your identity and pairs you with a friend by comparing a 6-digit code:

```bash
npm install -g wokitoki
wokitoki setup --name "Your Name"
wokitoki pair create
```

Pairing, approving and revoking always need you at the terminal; Claude cannot do them. Messages reach an offline friend through a sealed mailbox on the DHT. Works on macOS, Linux and Windows.

## Data

- **Stored locally:** your keys, message history and outbox stay on your machine (`~/.wokitoki`).
- **Sent elsewhere:** message text that you or Claude send goes, end-to-end encrypted, only to peers you paired with. If a peer is offline, it waits on public HyperDHT nodes as sealed records for up to 48 hours; only the two of you can read it. Peers and DHT nodes see your IP address.
- **Not collected:** the publisher runs no servers and has no accounts, telemetry or analytics.
- Messages Claude reads become part of your Claude session, like any tool output.

Full policy: https://github.com/pandeyvishwas51-oss/wokitoki/blob/main/PRIVACY.md

Docs, threat model and source: https://github.com/pandeyvishwas51-oss/wokitoki (Apache-2.0).
