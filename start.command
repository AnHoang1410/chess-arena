#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "Starting Chess Arena local server with COOP/COEP headers..."

if command -v python3 >/dev/null 2>&1; then
    echo "Using Python 3 (server.py)..."
    exec python3 "$SCRIPT_DIR/server.py"
fi

if command -v python >/dev/null 2>&1; then
    if python -c 'import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)' >/dev/null 2>&1; then
        echo "Using Python 3 (server.py)..."
        exec python "$SCRIPT_DIR/server.py"
    fi
fi

if command -v node >/dev/null 2>&1; then
    echo "Python 3 not found. Using Node.js (server.js)..."
    exec node "$SCRIPT_DIR/server.js"
fi

echo "ERROR: Neither Python 3 nor Node.js is installed on this system."
read -r -p "Press Enter to exit..." _
exit 1
