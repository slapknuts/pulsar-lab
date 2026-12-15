#!/usr/bin/env bash
# Pulsar Lab - Stage 1 setup.  RUN this file, do NOT paste it line-by-line
# (zsh chokes on pasted '#' comment lines).  Usage:  bash scripts/setup.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"

echo "==> Project location: $HERE"
echo "    NOTE: do not move this folder after setup - it breaks the venv paths."
echo

# Pin to a torch-friendly Python. 3.14 lacks wheels for torch/demucs today.
PY="${PYTHON:-/opt/homebrew/bin/python3.12}"
if [ ! -x "$PY" ]; then
  echo "!! No python at: $PY"
  echo "   Point me at one, e.g.:  PYTHON=\"\$(command -v python3.12)\" bash scripts/setup.sh"
  exit 1
fi
echo "==> Using Python: $PY  ($("$PY" --version 2>&1))"

if [ -d ".venv" ]; then
  read -r -p "A .venv already exists. Recreate it from scratch? [y/N] " ans
  if [[ "${ans:-N}" =~ ^[Yy]$ ]]; then rm -rf .venv; else echo "   keeping existing .venv"; fi
fi
if [ ! -d ".venv" ]; then
  echo "==> Creating virtual environment (.venv)"
  "$PY" -m venv .venv
fi

# shellcheck disable=SC1091
source .venv/bin/activate
python -m pip install --upgrade pip >/dev/null

echo
echo "==> Next installs PyTorch + Demucs. Large download (~2-3 GB) the first time."
read -r -p "    Proceed? [y/N] " ans
[[ "${ans:-N}" =~ ^[Yy]$ ]] || { echo "   aborted before install."; exit 0; }

pip install -r backend/requirements.txt

echo
echo "==> Setup complete.  Start the server with:  bash scripts/run.sh"
