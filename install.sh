#!/usr/bin/env bash
# Install AgentMesh (macOS / Linux) and optionally run first-time setup.
#
#   One line, nothing to host:
#     curl -fsSL https://raw.githubusercontent.com/pandeyvishwas51-oss/agentmesh/main/install.sh | bash -s -- --name "Your Name"
#     curl -fsSL .../install.sh | bash -s -- --name "Your Name" --join amp2....      (join a friend's invite)
#   From a checkout:
#     ./install.sh [setup options]
#
# Installs the `agentmesh` command into ~/.local/bin (override: AGENTMESH_BIN_DIR).
# Any arguments are passed to `agentmesh setup` (see `agentmesh setup --help`). Re-run to update.
set -euo pipefail
REPO="${AGENTMESH_REPO:-https://github.com/pandeyvishwas51-oss/agentmesh.git}"

command -v node >/dev/null || { echo "error: Node.js 22.18+ is required. macOS: brew install node   Linux: https://nodejs.org (LTS)" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<18)) { console.error("error: Node.js >= 22.18 required, found "+process.version); process.exit(1) }'
NODE="$(command -v node)"

# Running from a checkout, or piped from curl?
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || pwd)"
if [ -f "$SELF_DIR/apps/cli/bin/agentmesh.js" ]; then
  ROOT="$SELF_DIR"
else
  command -v git >/dev/null || { echo "error: git is required" >&2; exit 1; }
  ROOT="${AGENTMESH_SRC:-$HOME/.agentmesh-src}"
  if [ -d "$ROOT/.git" ]; then
    echo "updating $ROOT"
    git -C "$ROOT" pull --ff-only --quiet
  else
    echo "downloading AgentMesh into $ROOT"
    git clone --depth 1 --quiet "$REPO" "$ROOT"
  fi
fi

echo "installing dependencies"
if command -v pnpm >/dev/null; then (cd "$ROOT" && pnpm install --frozen-lockfile --silent)
else (cd "$ROOT" && npx -y pnpm@9.7.0 install --frozen-lockfile --silent); fi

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
  *) echo "note: add $BIN to your PATH (e.g. in ~/.zshrc or ~/.bashrc):  export PATH=\"$BIN:\$PATH\"" ;;
esac

if [ "$#" -gt 0 ]; then
  echo
  exec "$BIN/agentmesh" setup "$@"
fi
