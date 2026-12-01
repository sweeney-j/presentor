#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  for candidate in \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /opt/local/bin/node \
    /usr/bin/node \
    "$HOME/.volta/bin/node" \
    "$HOME/.asdf/shims/node" \
    "$HOME/.local/share/mise/shims/node" \
    /usr/local/opt/node/bin/node
  do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  for nvm_node in "$HOME"/.nvm/versions/node/*/bin/node; do
    if [ -x "$nvm_node" ]; then
      printf '%s\n' "$nvm_node"
      return 0
    fi
  done

  return 1
}

if NODE_BIN="$(find_node)"; then
  exec "$NODE_BIN" "$SCRIPT_DIR/demo-server.mjs"
fi

for electron_bin in \
  "$SCRIPT_DIR/../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$SCRIPT_DIR/../release/mac-arm64/Presentor.app/Contents/MacOS/Presentor"
do
  if [ -x "$electron_bin" ]; then
    export ELECTRON_RUN_AS_NODE=1
    exec "$electron_bin" "$SCRIPT_DIR/demo-server.mjs"
  fi
done

echo "Unable to locate Node.js or Electron binary to start demo-server.mjs" >&2
exit 127
