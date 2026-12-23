#!/usr/bin/env bash
# Installs Docker and a trimmed self-hosted Supabase in /opt/supabase. Run once as root:
#   bash setup-backend.sh
# Safe to re-run: an existing /opt/supabase/.env (with its secrets) is kept.
set -euo pipefail

TAG="self-hosted/v0.8.7"
DEST=/opt/supabase
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Run as root."; exit 1; }

echo "== Space check"
FREE_GB=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
[ "$FREE_GB" -ge 12 ] || { echo "Only ${FREE_GB} GB free on /. Need 12."; exit 1; }

echo "== Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq docker.io docker-compose-v2 git openssl jq
systemctl enable --now docker

echo "== Supabase $TAG"
if [ ! -f "$DEST/.env" ]; then
  SRC=$(mktemp -d)
  git clone -q --filter=blob:none --no-checkout --depth=1 --branch "$TAG" https://github.com/supabase/supabase "$SRC/repo"
  git -C "$SRC/repo" sparse-checkout set --cone docker
  git -C "$SRC/repo" checkout -q
  mkdir -p "$DEST"
  cp -a "$SRC/repo/docker/." "$DEST/"
  cp "$HERE/docker-compose.freeinf.yml" "$DEST/"

  # If a step below fails, the half-made .env is set aside so a re-run starts clean.
  cd "$DEST"
  install -m 600 .env.example .env
  trap 'mv -f "$DEST/.env" "$DEST/.env.failed" 2>/dev/null || true' ERR
  sh utils/generate-keys.sh --update-env > /dev/null
  sh utils/add-new-auth-keys.sh --update-env > /dev/null

  setenv() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
  setenv COMPOSE_FILE docker-compose.yml:docker-compose.freeinf.yml
  setenv SUPABASE_PUBLIC_URL https://api.freeinf.org
  setenv API_EXTERNAL_URL https://api.freeinf.org/auth/v1
  setenv SITE_URL https://www.freeinf.org
  setenv ADDITIONAL_REDIRECT_URLS "https://www.freeinf.org/**,https://freeinf.org/**,http://localhost:3000/**"
  setenv SMTP_SENDER_NAME FreeInfantry
  setenv GOOGLE_ENABLED false
  setenv GOOGLE_CLIENT_ID ""
  setenv GOOGLE_SECRET ""
  setenv STUDIO_DEFAULT_ORGANIZATION FreeInfantry
  setenv STUDIO_DEFAULT_PROJECT freeinf
  chmod 600 .env*
  docker compose config -q
  trap - ERR
else
  echo "   Keeping the existing $DEST/.env"
  cp "$HERE/docker-compose.freeinf.yml" "$DEST/"
  cd "$DEST"
  docker compose config -q
fi

echo "== Nightly backup (09:30 UTC, before the play CDN job)"
install -d -m 700 /var/backups/freeinf
install -m 700 "$HERE/backup.sh" /usr/local/sbin/freeinf-backup
echo '30 9 * * * root /usr/local/sbin/freeinf-backup >> /var/log/freeinf-backup.log 2>&1' > /etc/cron.d/freeinf-backup

cat <<'MSG'

Installed, not started. Next:
  1. nano /opt/supabase/.env   -> SMTP_*, GOOGLE_*, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY
  2. cd /opt/supabase && docker compose up -d && docker compose ps
MSG
