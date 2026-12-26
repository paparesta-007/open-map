#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 VM tuning script for a 1 GiB RAM Azure B2ats_v2 host.
# Applies:
#   1. TCP BBR + FQ qdisc + vm.swappiness=10
#   2. zram swap with zstd compression (ram / 2)
#   3. Removal/disabling of snapd & multipathd (~80-120 MB RAM freed)
#   4. Standalone 02:00 AM Europe/Rome cron job for GTFS batch refresh
set -euo pipefail

echo "[tune-vm] 1/4 Configurazione TCP BBR e vm.swappiness=10..."
sudo tee /etc/sysctl.d/99-livetracking-tuning.conf >/dev/null <<'EOF'
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
vm.swappiness = 10
vm.vfs_cache_pressure = 50
EOF
sudo sysctl --system >/dev/null

echo "[tune-vm] 2/4 Configurazione zram (zstd)..."
if ! swapon --show | grep -q zram0; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq systemd-zram-generator
  sudo tee /etc/systemd/zram-generator.conf >/dev/null <<'EOF'
[zram0]
zram-size = ram / 2
compression-algorithm = zstd
swap-priority = 100
EOF
  sudo systemctl daemon-reload
  sudo systemctl start systemd-zram-setup@zram0.service || true
fi

echo "[tune-vm] 3/4 Rimozione servizi superflui (snapd / multipathd)..."
if systemctl is-active --quiet multipathd 2>/dev/null; then
  sudo systemctl disable --now multipathd multipathd.socket || true
fi
if systemctl is-active --quiet snapd 2>/dev/null || dpkg -l snapd 2>/dev/null | grep -q '^ii'; then
  sudo systemctl disable --now snapd snapd.socket snapd.seeded 2>/dev/null || true
  sudo apt-get purge -y -qq snapd || true
fi

echo "[tune-vm] 4/4 Installazione cron job notturno GTFS (02:00 Europe/Rome)..."
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="${SUDO_USER:-$USER}"
APP_HOME="$(getent passwd "$APP_USER" | cut -d: -f6)"
APP_HOME="${APP_HOME:-$HOME}"
mkdir -p "${APP_HOME}/.pm2/logs"
chown -R "${APP_USER}:${APP_USER}" "${APP_HOME}/.pm2" 2>/dev/null || true
CRON_CMD="/usr/bin/env bash -lc 'cd ${REPO_DIR}/backend && (command -v bun >/dev/null && bun dist/scripts/nightlyGtfsBatch.js || node --max-old-space-size=256 dist/scripts/nightlyGtfsBatch.js) >> ${APP_HOME}/.pm2/logs/gtfs-batch.log 2>&1'"
CRON_LINE="0 2 * * * ${CRON_CMD}"

(
  crontab -u "$APP_USER" -l 2>/dev/null | grep -v 'nightlyGtfsBatch.js' | grep -v '^CRON_TZ=' || true
  echo "CRON_TZ=Europe/Rome"
  echo "${CRON_LINE}"
) | crontab -u "$APP_USER" -

echo "[tune-vm] Fatto! RAM libera attuale:"
free -m
swapon --show
