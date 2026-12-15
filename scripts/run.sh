#!/usr/bin/env bash
# Start the Stage 1 server, bound so your phone can reach it over Tailscale.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"

if [ ! -d ".venv" ]; then
  echo "!! No .venv - run 'bash scripts/setup.sh' first."; exit 1
fi
# shellcheck disable=SC1091
source .venv/bin/activate

export HOST="${HOST:-0.0.0.0}"   # 0.0.0.0 = reachable from other devices; NOT localhost
export PORT="${PORT:-8800}"

TSIP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
echo "======================================================"
echo " Pulsar Lab - Stage 1 (reference isolation)"
echo " on this Mac : http://127.0.0.1:${PORT}"
if [ -n "$TSIP" ]; then
  echo " on phone    : http://${TSIP}:${PORT}   (Tailscale)"
else
  echo " on phone    : http://<mac-tailscale-ip>:${PORT}"
  echo "               get the IP with:  tailscale ip -4"
fi
echo " bind        : ${HOST}:${PORT}"
echo "======================================================"
touch "$HERE/.server-started"   # the launcher restarts the server when backend code is newer than this
# the venv's own interpreter, so a moved folder or a missing PATH entry can't pick the wrong Python
exec "$HERE/.venv/bin/python" backend/app.py
