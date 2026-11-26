#!/usr/bin/env bash
# One-time setup of the TradeCentral API on an Oracle Always Free ARM VM
# (Ubuntu 22.04, aarch64). Run as the `ubuntu` user from the checkout:
#
#   bash ~/edge/deploy/oracle/setup.sh
#
# Safe to re-run. It does not start the API until ~/edge/.env exists,
# because public mode refuses to start without the Clerk settings.
set -euo pipefail

EDGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ "$(basename "$EDGE_DIR")" != "edge" ]; then
  echo "The checkout must be a directory named 'edge' (see AGENTS.md)." >&2
  exit 1
fi

echo "[1/4] System packages"
sudo apt-get update -y
sudo apt-get install -y python3-venv python3-dev build-essential git curl

echo "[2/4] Python environment"
python3 -m venv "$EDGE_DIR/.venv"
"$EDGE_DIR/.venv/bin/pip" install --upgrade pip
"$EDGE_DIR/.venv/bin/pip" install -r "$EDGE_DIR/requirements-ci.txt" \
  -r "$EDGE_DIR/requirements-dashboard.txt"

echo "[3/4] cloudflared"
if ! command -v cloudflared >/dev/null 2>&1; then
  curl -fsSL -o /tmp/cloudflared.deb \
    https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.deb
  sudo dpkg -i /tmp/cloudflared.deb
fi

echo "[4/4] API service"
sudo cp "$EDGE_DIR/deploy/oracle/tradecentral-api.service" /etc/systemd/system/
sudo systemctl daemon-reload
if [ -f "$EDGE_DIR/.env" ]; then
  sudo systemctl enable --now tradecentral-api
  sleep 3
  curl -fsS http://127.0.0.1:8787/api/health && echo
else
  cp "$EDGE_DIR/deploy/oracle/env.example" "$EDGE_DIR/.env.template"
  echo "Fill in $EDGE_DIR/.env (template: .env.template), then run:"
  echo "  sudo systemctl enable --now tradecentral-api"
fi
