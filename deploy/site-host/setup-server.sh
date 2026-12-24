#!/usr/bin/env bash
# Prepares the rented OVH VPS (Ubuntu, already serving play.freeinf.org) to host freeinf.org.
#
# Usage (as root, from a copy of this folder on the server):
#   bash setup-server.sh "<public key the GitHub deploy job will use>"
#
# Safe to re-run. It adds to the box and leaves what is there alone: the `play` nginx site, the
# relay, the firewall rules and the SSH settings are not touched. It does NOT start the site
# (that happens on the first deploy) and does NOT enable the cron timer (serverB runs the crons).
set -euo pipefail

DEPLOY_PUBKEY="${1:-}"
HERE="$(cd "$(dirname "$0")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then echo "Run as root."; exit 1; fi
if [ -z "$DEPLOY_PUBKEY" ]; then echo "Pass the deploy public key as the first argument."; exit 1; fi
command -v nginx >/dev/null || { echo "nginx is missing. Is this the right box?"; exit 1; }
node -v | grep -qE '^v(2[2-9]|[3-9][0-9])\.' || { echo "Node 22 or newer is needed, found: $(node -v)"; exit 1; }

echo "== Swap (4 GB, a cushion for the database and the nightly CDN build)"
if ! swapon --show | grep -q .; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/91-freeinf-swap.conf
  sysctl -q -p /etc/sysctl.d/91-freeinf-swap.conf
fi

echo "== web user + deploy key"
id web >/dev/null 2>&1 || useradd --create-home --shell /bin/bash web
install -d -m 700 -o web -g web /home/web/.ssh
touch /home/web/.ssh/authorized_keys
grep -qxF "$DEPLOY_PUBKEY" /home/web/.ssh/authorized_keys || echo "$DEPLOY_PUBKEY" >> /home/web/.ssh/authorized_keys
chown web:web /home/web/.ssh/authorized_keys && chmod 600 /home/web/.ssh/authorized_keys

# The deploy job may restart the site and nothing else.
cat > /etc/sudoers.d/freeinf-web <<'EOF'
web ALL=(root) NOPASSWD: /usr/bin/systemctl restart freeinf-site
EOF
chmod 440 /etc/sudoers.d/freeinf-web
visudo -cf /etc/sudoers.d/freeinf-web

echo "== Directories + env file"
install -d -o web -g web /srv/freeinf /srv/freeinf/releases
install -d -m 750 -o root -g web /etc/freeinf
if [ ! -f /etc/freeinf/site.env ]; then
  install -m 640 -o root -g web "$HERE/site.env.example" /etc/freeinf/site.env
  echo "   Created /etc/freeinf/site.env from the template: FILL IT IN before the first deploy."
fi

echo "== systemd units"
cp "$HERE/freeinf-site.service" /etc/systemd/system/
cp "$HERE/freeinf-cron@.service" /etc/systemd/system/
cp "$HERE"/freeinf-cron@*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable freeinf-site

echo "== nginx sites (next to play)"
for s in freeinf freeinf-api; do
  if [ -f "/etc/nginx/sites-available/$s" ]; then
    echo "   Kept the existing /etc/nginx/sites-available/$s."
  else
    cp "$HERE/nginx-$s.conf" "/etc/nginx/sites-available/$s"
  fi
  ln -sfn "/etc/nginx/sites-available/$s" "/etc/nginx/sites-enabled/$s"
done
if nginx -t; then
  systemctl reload nginx
else
  unlink /etc/nginx/sites-enabled/freeinf
  unlink /etc/nginx/sites-enabled/freeinf-api
  echo "nginx rejected the new site, so it was switched off again. play.freeinf.org is unaffected."
  exit 1
fi

echo
echo "Done. Next: fill /etc/freeinf/site.env, add the GitHub secrets, run the 'Deploy site (OVH)' workflow."
