#!/usr/bin/env bash
# Points the zone server at the new backend. Runs on serverB as freeinfantry, from the PC:
#   ssh serverb bash -s check  < deploy/site-host/backend/switch-zones.sh    changes nothing
#   ssh serverb bash -s apply  < deploy/site-host/backend/switch-zones.sh
#   ssh serverb bash -s undo   < deploy/site-host/backend/switch-zones.sh
#   ssh serverb bash -s daemon < deploy/site-host/backend/switch-zones.sh    restart the zone daemon only
# Running zones keep their old address until they restart. Only a USL Matches zone needs that soon:
# RockTheVote.cs writes map votes straight to the database. CTF zones only read kill phrases, which the
# frozen old project still answers, so they can wait for their next normal restart.
set -euo pipefail
OLD=https://nkinpmqnbcjaftqduujf.supabase.co
NEW=https://api.freeinf.org
cd "$HOME/zones"
FILES=(
  "scripts/zone-daemon.conf"
  "League - USL Matches/.env"
  "League - USL Matches/scripts/GameTypes/USL/RockTheVote.cs"
  "League - USL Matches/scripts/GameTypes/USL/TripleThreatStats.cs"
  "League - USL Matches2/.env"
  "League - USL Matches2/scripts/GameTypes/USL/RockTheVote.cs"
  "League - USL Matches2/scripts/GameTypes/USL/TripleThreatStats.cs"
  "CTF - Twin Peaks 2.0/scripts/GameTypes/CTF/CTFUtilities.cs"
  "CTF - CTFX Halloween/scripts/GameTypes/CTF/CTFUtilities.cs"
  "CTF - Twin Peaks Pub/scripts/GameTypes/CTF/CTFUtilities.cs"
  "Test Zone - Molo/scripts/GameTypes/TripleThreat/TripleThreatStats.cs"
)
report() {
  for f in "${FILES[@]}"; do
    [ -w "$f" ] || { echo "MISSING or not writable: $f"; continue; }
    printf 'old %s  new %s  %s\n' "$(grep -cF "$OLD" "$f" || true)" "$(grep -cF "$NEW" "$f" || true)" "$f"
  done
}
swap() { # from, to
  for f in "${FILES[@]}"; do [ -w "$f" ] || { echo "Stopped, nothing changed: cannot write $f"; exit 1; }; done
  for f in "${FILES[@]}"; do sed -i "s#${1//./\\.}#$2#g" "$f"; done
  report
}
restart_daemon() {
  local before; before=$(pgrep -xf "bash zone-daemon.sh daemon" || true)
  [ -n "$before" ] && kill $before
  echo "Daemon stopped, cron starts it again within a minute. Zones keep running."
  for _ in $(seq 1 40); do
    sleep 2
    if pgrep -xf "bash zone-daemon.sh daemon" > /dev/null; then echo "Daemon is back."; tail -3 scripts/zone-daemon.log; return; fi
  done
  echo "The daemon did not come back within 80 s."; exit 1
}
case "${1:-check}" in
check)  report ;;
apply)  swap "$OLD" "$NEW" ;;
undo)   swap "$NEW" "$OLD" ;;
daemon) restart_daemon ;;
*) echo "check, apply, undo or daemon"; exit 1 ;;
esac
