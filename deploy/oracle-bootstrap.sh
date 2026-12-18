#!/usr/bin/env bash
# Bootstrap the WCAG Tool 2.0 API + audit worker on an Ubuntu Oracle Cloud VM.
# Run as the default Ubuntu user (passwordless sudo): bash oracle-bootstrap.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/wcga/app}"
CONFIG_DIR="${CONFIG_DIR:-/opt/wcga}"
REPO_URL="${REPO_URL:-https://github.com/fpupox/wcga-tool-2.0.git}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-150-136-123-209.sslip.io}"
APP_PORT="${APP_PORT:-4747}"
SWAP_GB="${SWAP_GB:-2}"

log() { printf '\n==> %s\n' "$*"; }

log "Add ${SWAP_GB}G swap (helps Chromium on the 1 GB Micro)"
if ! swapon --show | grep -q '/swapfile'; then
  if [ ! -f /swapfile ]; then
    sudo fallocate -l "${SWAP_GB}G" /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=$((SWAP_GB * 1024)) status=none
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
  fi
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

log "Install base packages"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl git xz-utils gnupg apt-transport-https

log "Install Node.js 24"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
fi
node --version
npm --version

log "Fetch the application"
sudo mkdir -p "$CONFIG_DIR"
sudo chown "$USER:$USER" "$CONFIG_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  sudo mkdir -p "$(dirname "$APP_DIR")"
  sudo chown "$USER:$USER" "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" reset --hard "origin/$BRANCH"
fi
cd "$APP_DIR"

log "Install application dependencies"
npm ci --omit=dev --no-audit --no-fund

log "Install Chromium system dependencies and browser"
sudo env PATH="$PATH" "$APP_DIR/node_modules/.bin/playwright-core" install-deps chromium
"$APP_DIR/node_modules/.bin/playwright-core" install chromium

log "Write service environment"
sudo tee "$CONFIG_DIR/wcga.env" >/dev/null <<EOF
WCGA_HOST=0.0.0.0
WCGA_PORT=${APP_PORT}
NODE_ENV=production
EOF
sudo chown "$USER:$USER" "$CONFIG_DIR/wcga.env"
sudo chmod 600 "$CONFIG_DIR/wcga.env"

log "Install systemd service"
sudo tee /etc/systemd/system/wcga.service >/dev/null <<EOF
[Unit]
Description=WCAG Tool 2.0 API and audit worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER
Group=$USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$CONFIG_DIR/wcga.env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable wcga
sudo systemctl restart wcga

log "Install Caddy reverse proxy for HTTPS (${DOMAIN})"
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq caddy
fi
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
${DOMAIN} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${APP_PORT}
}
EOF
sudo systemctl enable caddy
sudo systemctl reload caddy 2>/dev/null || sudo systemctl restart caddy

log "Wait for local API health"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
    curl -fsS "http://127.0.0.1:${APP_PORT}/api/health"; echo
    break
  fi
  sleep 1
done

log "Done"
echo "Local API: http://127.0.0.1:${APP_PORT}"
echo "Public URL: https://${DOMAIN}"
