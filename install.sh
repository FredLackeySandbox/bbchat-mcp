#!/usr/bin/env bash
set -euo pipefail

# Install bbchat-mcp into ~/.local/bin/bbchat-mcp (zero dependencies, Node >= 22)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${BBCHAT_BIN_DIR:-$HOME/.local/bin}"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 22) is required." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (found $(node -v))." >&2
  exit 1
fi

chmod +x "${SCRIPT_DIR}/bin/bbchat-mcp.js"
mkdir -p "${BIN_DIR}"
ln -sf "${SCRIPT_DIR}/bin/bbchat-mcp.js" "${BIN_DIR}/bbchat-mcp"

echo "Installed bbchat-mcp -> ${BIN_DIR}/bbchat-mcp"
if ! command -v bbchat-mcp >/dev/null 2>&1; then
  echo "Note: add ${BIN_DIR} to your PATH (e.g. export PATH=\"\$HOME/.local/bin:\$PATH\")."
fi

echo ""
echo "Next steps:"
echo "  1. Verify connection:  bbchat-mcp doctor"
echo "  2. Claude Code setup:  bbchat-mcp setup claude"
echo "  3. Codex CLI setup:    bbchat-mcp setup codex"
echo "  4. Cursor setup:       bbchat-mcp setup cursor"
