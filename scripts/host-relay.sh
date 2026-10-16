#!/usr/bin/env bash
# Run an AgentMesh relay on this machine and publish it over HTTPS with a Cloudflare quick tunnel.
# Nothing else on this machine is exposed: only the relay port, through the tunnel.
# Usage: scripts/host-relay.sh      (keep the terminal open; Ctrl-C stops relay and tunnel)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${AGENTMESH_RELAY_PORT:-8787}"
DATA="${AGENTMESH_RELAY_DATA:-$HOME/.agentmesh-relay}"

command -v cloudflared >/dev/null || { echo "error: cloudflared not found (macOS: brew install cloudflared; Linux: see Cloudflare docs)" >&2; exit 1; }
mkdir -p "$DATA" && chmod 700 "$DATA"

node "$ROOT/apps/relay/src/main.ts" --host 127.0.0.1 --port "$PORT" --db "$DATA/relay.db" --trust-proxy 1 >>"$DATA/relay.log" 2>&1 &
RELAY_PID=$!
TUNNEL_PID=""
cleanup() { kill "$RELAY_PID" ${TUNNEL_PID:+"$TUNNEL_PID"} 2>/dev/null || true; }
trap cleanup EXIT INT TERM

for _ in $(seq 50); do curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break; sleep 0.2; done
curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null || { echo "error: relay failed to start, see $DATA/relay.log" >&2; exit 1; }

: >"$DATA/tunnel.log"
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >>"$DATA/tunnel.log" 2>&1 &
TUNNEL_PID=$!

URL=""
for _ in $(seq 120); do
  # Only look up DNS after the tunnel has registered: an early NXDOMAIN gets cached by home routers.
  if grep -q "Registered tunnel connection" "$DATA/tunnel.log"; then
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$DATA/tunnel.log" | head -1 || true)"
    [ -n "$URL" ] && break
  fi
  kill -0 "$TUNNEL_PID" 2>/dev/null || { echo "error: cloudflared exited, see $DATA/tunnel.log" >&2; exit 1; }
  sleep 0.5
done
[ -n "$URL" ] || { echo "error: tunnel did not come up, see $DATA/tunnel.log" >&2; exit 1; }

# Verify end to end through Cloudflare's resolver, independent of any local DNS cache.
HOST="${URL#https://}"
REACHABLE=""
for _ in $(seq 60); do
  IP="$( (command -v dig >/dev/null && dig +short @1.1.1.1 "$HOST" | grep -E '^[0-9.]+$' | head -1) || true)"
  if [ -n "$IP" ] && curl -fsS --resolve "$HOST:443:$IP" "$URL/healthz" >/dev/null 2>&1; then REACHABLE=1; break; fi
  if [ -z "$IP" ] && curl -fsS "$URL/healthz" >/dev/null 2>&1; then REACHABLE=1; break; fi
  sleep 2
done
[ -n "$REACHABLE" ] || echo "warning: could not confirm $URL from here yet (DNS can take a minute); keeping the relay running." >&2
echo "$URL" >"$DATA/url"

cat <<MSG

AgentMesh relay is live: $URL

On THIS machine your agent can use the local address (never changes):
  agentmesh config set-relay http://127.0.0.1:$PORT      (or: agentmesh init --name <you> --relay http://127.0.0.1:$PORT)

Send this URL to your friend; on their machine:
  agentmesh config set-relay $URL        (or: agentmesh init --name <them> --relay $URL)

Data: $DATA (relay.db, logs). Keep this terminal open; Ctrl-C stops the relay and tunnel.
The quick-tunnel URL changes every time this script restarts; your friend then runs config set-relay with the new URL.
MSG
wait "$RELAY_PID"
