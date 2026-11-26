#!/usr/bin/env bash
# Script di bootstrap produzione per VM Ubuntu 24.04 LTS (Azure B2ats v2 / GCP e2-micro / e2-small)
# Uso:
#   chmod +x deploy/setup-azure-vm.sh
#   sudo ./deploy/setup-azure-vm.sh api.tuodominio.it https://tuosito.pages.dev

set -euo pipefail

API_DOMAIN="${1:-}"
FRONTEND_ORIGIN="${2:-https://tuosito.pages.dev}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="${SUDO_USER:-$USER}"

echo "==> 1/6 Configurazione swap 2 GB (essenziale su VM 1 GB RAM)..."
if ! swapon --show | grep -q "/swapfile"; then
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
  grep -q "/swapfile" /etc/fstab || echo "/swapfile none swap sw 0 0" >> /etc/fstab
  sysctl vm.swappiness=20
  grep -q "vm.swappiness" /etc/sysctl.conf || echo "vm.swappiness=20" >> /etc/sysctl.conf
fi

echo "==> 2/6 Installazione Node.js 24 LTS, PM2 e Caddy..."
apt-get update -y
apt-get install -y curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y
  apt-get install -y caddy
fi

echo "==> 3/6 Firewall UFW (SSH 22, HTTP 80, HTTPS 443)..."
ufw allow 22/tcp || true
ufw allow 80/tcp || true
ufw allow 443/tcp || true
ufw --force enable || true

echo "==> 4/6 Installazione dipendenze e build backend..."
sudo -u "$APP_USER" bash -lc "
  cd '$APP_DIR/backend'
  npm ci
  npm run build
  if [ ! -f .env ]; then
    cp .env.example .env
    sed -i 's|^CORS_ORIGIN=.*|CORS_ORIGIN=$FRONTEND_ORIGIN|' .env
    sed -i 's|^FLIGHT_POLL_INTERVAL_MS=.*|FLIGHT_POLL_INTERVAL_MS=4500|' .env
    sed -i 's|^GTFS_CACHE_MAX_MB=.*|GTFS_CACHE_MAX_MB=500|' .env
  fi
"

echo "==> 5/6 Avvio backend con PM2..."
sudo -u "$APP_USER" bash -lc "
  cd '$APP_DIR/backend'
  pm2 startOrReload ecosystem.config.cjs --update-env
  pm2 save
"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" || true

echo "==> 6/6 Configurazione Caddy HTTPS..."
if [ -n "$API_DOMAIN" ]; then
  sed "s|api.tuodominio.it|$API_DOMAIN|g" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
  systemctl enable caddy
  systemctl reload caddy || systemctl restart caddy
  echo ""
  echo "FATTO! Backend attivo su https://$API_DOMAIN (verifica: curl https://$API_DOMAIN/health)"
else
  echo ""
  echo "Backend avviato su http://127.0.0.1:4000."
  echo "Per abilitare HTTPS con Caddy, modifica /etc/caddy/Caddyfile (usando deploy/Caddyfile) e lancia: sudo systemctl reload caddy"
fi
