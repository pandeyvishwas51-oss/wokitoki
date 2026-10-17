# Privacy

WokiToki is open-source software that runs on your own computer. Its publisher runs no servers, has no accounts and collects nothing: no telemetry, analytics or tracking.

## What stays on your machine

- Your identity keys (`~/.wokitoki/identity.json`).
- Message history and the outbox (`~/.wokitoki/bridge.db`), stored unencrypted and protected by file permissions.
- A local audit log of events (metadata only, never message text).

## What leaves it

- **Messages** you or your agent send go, end-to-end encrypted, only to peers you paired with by comparing a verify code.
- **Connection metadata.** Paired peers see your IP address. Nodes of the public HyperDHT see your public key being announced and looked up.
- **Offline delivery.** If a peer is offline, the message is stored on public HyperDHT nodes as sealed (encrypted) records for up to 48 hours. Only you and that peer can read them. The nodes see when the record changes, its approximate size and the IP addresses that write and read it.
- **Optional relay.** If you configure a self-hosted relay, it sees ciphertext plus metadata (device ids, timing, sizes, presence).

## Your AI agent

When your coding agent reads messages through the WokiToki MCP tools, that text becomes part of your agent session and is processed by your AI provider (for example Anthropic or OpenAI) under its own terms, like any other tool output. The Claude Code plugin's alert shows your agent only how many messages are unread and who sent them, never their text.

## Contact

Questions or concerns: https://github.com/pandeyvishwas51-oss/wokitoki/issues
