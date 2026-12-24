#!/usr/bin/env bash
# Waits for freeinf.org + www to point at this box, then gets the certificate and turns HTTPS on.
# Start it BEFORE changing DNS, as root:  bash go-live.sh [hours to wait, default 6]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
HOURS="${1:-6}"
SITE=/etc/nginx/sites-available/freeinf
[ "$(id -u)" -eq 0 ] || { echo "Run as root."; exit 1; }
IP=$(ip -4 route get 1.1.1.1 | grep -oP 'src \K[0-9.]+')

# Asks Namecheap's own servers, so cached answers elsewhere don't matter.
points_here() {
  node -e '
    const { promises: d } = require("dns");
    (async () => {
      const r = new d.Resolver({ timeout: 4000, tries: 2 });
      r.setServers(await d.resolve4("dns1.registrar-servers.com"));
      for (const h of ["freeinf.org", "www.freeinf.org"]) {
        const a = await r.resolve4(h);
        if (a.length !== 1 || a[0] !== process.argv[1]) process.exit(1);
      }
    })().catch(() => process.exit(1));' "$IP"
}

echo "Waiting up to $HOURS h for freeinf.org and www.freeinf.org to point at $IP"
END=$(( $(date +%s) + HOURS * 3600 ))
until points_here; do
  [ "$(date +%s)" -lt "$END" ] || { echo "Gave up waiting. Nothing was changed."; exit 2; }
  sleep 10
done
echo "$(date -u +%T) DNS points here. Getting the certificate."

OK=
for try in 1 2 3; do
  if certbot certonly --nginx --non-interactive --cert-name freeinf.org -d freeinf.org -d www.freeinf.org; then
    OK=1
    break
  fi
  echo "Attempt $try failed."
  sleep 45
done
[ -n "$OK" ] || { echo "No certificate. HTTPS is NOT on: point DNS back at Vercel."; exit 1; }

cp "$SITE" "$SITE.before-tls"
cp "$HERE/nginx-freeinf-tls.conf" "$SITE"
if ! nginx -t; then
  cp "$SITE.before-tls" "$SITE"
  echo "nginx rejected the HTTPS config, the old one is back. HTTPS is NOT on."
  exit 1
fi
systemctl reload nginx
sleep 2

WWW=$(curl -s -o /dev/null -m 20 -w '%{http_code}' --resolve www.freeinf.org:443:127.0.0.1 https://www.freeinf.org/ || true)
APEX=$(curl -s -o /dev/null -m 20 -X POST -w '%{http_code}' --resolve freeinf.org:443:127.0.0.1 https://freeinf.org/api/game-data || true)
echo "$(date -u +%T) www: $WWW (want 200), apex POST: $APEX (want 307)"
if [ "$WWW" = 200 ] && [ "$APEX" = 307 ]; then echo "LIVE"; else echo "CHECK NEEDED"; exit 1; fi
