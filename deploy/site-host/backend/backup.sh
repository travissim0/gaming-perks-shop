#!/usr/bin/env bash
# Nightly backup: 14 rotating database dumps + 2 rotating weekly storage archives.
# Old ones are overwritten in place, so disk use stays flat.
#
# Set BACKUP_REMOTE in /etc/freeinf/backup.env (an rclone target such as b2:freeinf-backups)
# to copy them off this box. Without it, losing the VPS loses the backups too.
set -euo pipefail
umask 077
DIR=/var/backups/freeinf
if [ -f /etc/freeinf/backup.env ]; then . /etc/freeinf/backup.env; fi

DAY=$(( $(date -u +%s) / 86400 ))
DB="$DIR/db-$(printf '%02d' $((DAY % 14))).dump"
ST="$DIR/storage-$((DAY / 7 % 2)).tar"

docker exec supabase-db pg_dump -U supabase_admin -Fc postgres > "$DIR/db.part"
docker exec -i supabase-db pg_restore --list < "$DIR/db.part" > /dev/null    # is it readable?
mv -f "$DIR/db.part" "$DB"

# Storage once a week: when this week's archive is missing or left over from an earlier round.
if [ -z "$(find "$ST" -mtime -7 2>/dev/null)" ]; then
  tar -cf "$DIR/storage.part" -C /opt/supabase/volumes storage
  mv -f "$DIR/storage.part" "$ST"
fi

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rclone copy "$DIR" "$BACKUP_REMOTE" --exclude '*.part'
else
  echo "WARNING: BACKUP_REMOTE is not set, this backup only exists on this box."
fi
echo "$(date -u +%FT%TZ) ok: $DB $(du -h "$DB" | cut -f1)"
