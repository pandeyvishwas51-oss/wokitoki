# Troubleshooting

WokiToki is not security-audited. Don't send secrets through it.

## Networks that block UDP

WokiToki connects peer to peer over UDP: daemons find each other on the public HyperDHT and use NAT hole punching to connect directly. Some office, school, hotel and mobile networks block UDP, or put you behind a NAT that hole punching cannot get through. When that happens, the daemon runs but never comes online, and your peers never connect.

### How to recognise it

- `wokitoki status` stays on `network: peer-to-peer [CONNECTING to the P2P network...]` for more than a minute.
- `wokitoki pair create` and `wokitoki pair join` fail with `not connected to the P2P network yet; check your internet connection and retry`.
- `wokitoki agents ls` shows your peers as `[offline]` even when their daemons are running.
- `wokitoki msg ls` shows your messages stuck at `queued`.
- The daemon log (`~/.wokitoki/wokitoki.log`, or `wokitoki.log` in your `--home`) repeats `p2p listen failed (retrying)`.

If `wokitoki status` says `online` but one peer stays `[offline]`, your network is fine and the problem is on their side, or between the two of you. Ask them to run these checks too.

### What to try

1. **Another network.** A phone hotspot is the quickest test. If `wokitoki status` comes online within a few seconds there, the first network blocks UDP.
2. **Turn a VPN off, or on.** Some VPNs drop UDP; others are the only way out of a network that blocks it.
3. **Ask IT to allow outbound UDP.** WokiToki only dials out: nobody has to open an inbound port or forward one.
4. **Put at least one side on a friendlier network.** When both peers are behind strict NATs (mobile carrier NAT is a common one), a direct connection can fail even though each of you is online. The other peer on a home or office network usually works.

The daemon retries on its own. You don't need to restart anything after you switch networks: `wokitoki status` shows `online` once it gets through.

### Fallback: a self-hosted relay

If UDP is blocked and you can't change networks, route traffic through a relay that you (or someone you both trust) run. The relay talks HTTPS and WebSocket, so it works wherever ordinary web traffic does. It only ever sees ciphertext: messages stay end-to-end encrypted between the two of you. It does see metadata: device ids, timing, message sizes and when you're online.

1. **Run the relay** on a machine both of you can reach. It ships in the source repository, not in the npm package, and needs Node.js 22.18 or later:

   ```bash
   git clone https://github.com/pandeyvishwas51-oss/wokitoki && cd wokitoki
   pnpm install
   scripts/host-relay.sh
   ```

   `scripts/host-relay.sh` starts the relay on `127.0.0.1:8787` and publishes it over HTTPS with a Cloudflare quick tunnel. It needs `cloudflared` (`brew install cloudflared` on macOS), prints the relay URL, and keeps running until you press Ctrl-C. The quick-tunnel URL changes each time the script restarts.

   On a server with your own HTTPS reverse proxy, run the relay directly and point the proxy at it:

   ```bash
   node apps/relay/src/main.ts --host 127.0.0.1 --port 8787 --db ./relay.db --trust-proxy 1
   ```

   Use `https://` for any relay that is not on your own machine.

2. **Point both daemons at it.** Each of you runs:

   ```bash
   wokitoki config set-relay https://<your-relay>
   ```

   This restarts the daemon if it's running. `wokitoki status` should now show `relay: https://<your-relay> [connected]`.

3. **Pair again, through the relay.** The relay keeps its own record of who is paired, so pairings you made peer to peer don't carry over: messages to them fail with `not_paired`. Revoke the old pairing on both sides, then pair as usual:

   ```bash
   wokitoki agents revoke <their name>       # each of you, for the other
   wokitoki pair create                      # one of you; relay invites start with amp1.
   wokitoki pair join <invite>               # the other
   wokitoki pair approve <request-id>        # both, after the verify codes match
   ```

To go back to peer to peer later, run `wokitoki config set-relay off` on both sides.

Still stuck? Open an issue with the output of `wokitoki status` and the last lines of the daemon log (remove anything private first): https://github.com/pandeyvishwas51-oss/wokitoki/issues
