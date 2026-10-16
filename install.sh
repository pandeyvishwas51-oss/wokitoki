#!/usr/bin/env bash
# Install the `agentmesh` command from this checkout (macOS / Linux).
# Usage: ./install.sh            (installs into ~/.local/bin; override with AGENTMESH_BIN_DIR)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

command -v node >/dev/null || { echo "error: Node.js >= 22.18 is required (https://nodejs.org, LTS recommended)" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<18)) { console.error("error: Node.js >= 22.18 required, found "+process.version); process.exit(1) }'
NODE="$(command -v node)"

if command -v pnpm >/dev/null; then (cd "$ROOT" && pnpm install --frozen-lockfile)
else (cd "$ROOT" && npx -y pnpm@9.7.0 install --frozen-lockfile); fi

BIN="${AGENTMESH_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$BIN"
cat > "$BIN/agentmesh" <<WRAPPER
#!/bin/sh
exec "$NODE" "$ROOT/apps/cli/bin/agentmesh.js" "\$@"
WRAPPER
chmod +x "$BIN/agentmesh"

echo "installed $BIN/agentmesh ($("$BIN/agentmesh" --version))"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "note: $BIN is not on your PATH. Add this to ~/.zshrc or ~/.bashrc:  export PATH=\"$BIN:\$PATH\"" ;;
esac
