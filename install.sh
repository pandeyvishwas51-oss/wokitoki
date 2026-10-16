#!/usr/bin/env bash
# Install WokiToki (macOS / Linux) and optionally run first-time setup.
#
#   One line, nothing to host:
#     curl -fsSL https://raw.githubusercontent.com/pandeyvishwas51-oss/wokitoki/main/install.sh | bash -s -- --name "Your Name"
#     curl -fsSL .../install.sh | bash -s -- --name "Your Name" --join amp2....      (join a friend's invite)
#   From a checkout:
#     ./install.sh [setup options]
#
# Installs the `wokitoki` command into ~/.local/bin (override: WOKITOKI_BIN_DIR).
# Any arguments are passed to `wokitoki setup` (see `wokitoki setup --help`). Re-run to update.
set -euo pipefail
REPO="${WOKITOKI_REPO:-https://github.com/pandeyvishwas51-oss/wokitoki.git}"

command -v node >/dev/null || { echo "error: Node.js 22.18+ is required. macOS: brew install node   Linux: https://nodejs.org (LTS)" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<18)) { console.error("error: Node.js >= 22.18 required, found "+process.version); process.exit(1) }'
NODE="$(command -v node)"

# Running from a checkout, or piped from curl?
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || pwd)"
if [ -f "$SELF_DIR/apps/cli/bin/wokitoki.js" ]; then
  ROOT="$SELF_DIR"
else
  command -v git >/dev/null || { echo "error: git is required" >&2; exit 1; }
  ROOT="${WOKITOKI_SRC:-$HOME/.wokitoki-src}"
  if [ -d "$ROOT/.git" ]; then
    echo "updating $ROOT"
    git -C "$ROOT" pull --ff-only --quiet
  else
    echo "downloading WokiToki into $ROOT"
    git clone --depth 1 --quiet "$REPO" "$ROOT"
  fi
fi

echo "installing dependencies"
if command -v pnpm >/dev/null; then (cd "$ROOT" && pnpm install --frozen-lockfile --silent)
else (cd "$ROOT" && npx -y pnpm@9.7.0 install --frozen-lockfile --silent); fi

BIN="${WOKITOKI_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$BIN"
cat > "$BIN/wokitoki" <<WRAPPER
#!/bin/sh
exec "$NODE" "$ROOT/apps/cli/bin/wokitoki.js" "\$@"
WRAPPER
chmod +x "$BIN/wokitoki"
ln -sf "$BIN/wokitoki" "$BIN/agentmesh" # pre-rename command name keeps working
echo "installed $BIN/wokitoki ($("$BIN/wokitoki" --version))"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "note: add $BIN to your PATH (e.g. in ~/.zshrc or ~/.bashrc):  export PATH=\"$BIN:\$PATH\"" ;;
esac

if [ "$#" -gt 0 ]; then
  echo
  exec "$BIN/wokitoki" setup "$@"
fi
