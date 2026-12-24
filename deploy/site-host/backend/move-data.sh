#!/usr/bin/env bash
# Copies everything out of the hosted Supabase project into /opt/supabase. Run as root on the VPS.
#
#   bash move-data.sh dump      read-only export of the old project
#   bash move-data.sh reset     set the current NEW database and files aside and start empty
#   bash move-data.sh restore   load the export into the empty new database
#   bash move-data.sh files     copy the storage files
#   bash move-data.sh verify    compare row counts, old against new
#
# Do a full rehearsal first, then run all five again at the real cutover.
# Needs /root/freeinf-move.env (mode 600):
#   OLD_DB_URL="postgresql://postgres.<ref>:<password>@<pooler host>:5432/postgres"   # session pooler
#   OLD_URL="https://<ref>.supabase.co"
#   OLD_SECRET_KEY="sb_secret_..."
set -euo pipefail
umask 077
[ "$(id -u)" -eq 0 ] || { echo "Run as root."; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK=/root/freeinf-move
SB=/opt/supabase
set -a; . /root/freeinf-move.env; set +a
mkdir -p "$WORK"; cd "$WORK"

psql_new() { docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
psql_admin() { docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
psql_old() { PGURL="$OLD_DB_URL" docker exec -i -e PGURL supabase-db sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 "$@"' sh "$@"; }
health() { docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null || echo missing; }

wait_db() {
  for _ in $(seq 1 60); do
    if [ "$(health supabase-db)" = healthy ] && [ "$(health supabase-auth)" = healthy ] &&
       [ "$(health supabase-storage)" = healthy ]; then return 0; fi
    sleep 3
  done
  echo "The new database, auth and storage did not all become healthy:"
  (cd "$SB" && docker compose ps)
  exit 1
}

case "${1:-}" in
dump)
  CLI="npx -y supabase@3"
  $CLI db dump --remote="$OLD_DB_URL" -f roles.sql --role-only
  $CLI db dump --remote="$OLD_DB_URL" -f schema.sql
  $CLI db dump --remote="$OLD_DB_URL" -f data.sql --use-copy --data-only \
    -x storage.buckets_vectors -x storage.vector_indexes -x storage.buckets_analytics
  # Policies and triggers we added to auth/storage tables are not in schema.sql.
  $CLI db dump --remote="$OLD_DB_URL" -f auth_storage.sql --schema auth,storage
  awk -v RS= '/^CREATE (POLICY|OR REPLACE TRIGGER|CONSTRAINT TRIGGER) / && !/EXECUTE FUNCTION "(auth|storage)"\./ { print $0 "\n" }' \
    auth_storage.sql > custom.sql
  ls -lh ./*.sql
  echo "Read custom.sql before restoring: $(grep -c '^CREATE POLICY' custom.sql || true) policies, $(grep -c 'TRIGGER' custom.sql || true) triggers."
  ;;

reset)
  cd "$SB"
  docker compose down
  STAMP=$(date -u +%Y%m%d-%H%M%S)
  if [ -d volumes/db/data ]; then
    mv volumes/db/data "volumes/db/data.old-$STAMP"
    echo "Previous database kept in $SB/volumes/db/data.old-$STAMP. Delete it yourself once the move is done."
  fi
  if [ -d volumes/storage ]; then
    mv volumes/storage "volumes/storage.old-$STAMP"
    mkdir volumes/storage
    chown --reference="volumes/storage.old-$STAMP" volumes/storage
    chmod --reference="volumes/storage.old-$STAMP" volumes/storage
    echo "Previous files kept in $SB/volumes/storage.old-$STAMP. Delete them too."
  fi
  docker compose up -d
  wait_db
  echo "Empty database is up."
  ;;

restore)
  wait_db
  N=$(psql_new -Atc 'select count(*) from auth.users')
  [ "$N" = 0 ] || { echo "The new database already has $N users. Run 'reset' first."; exit 1; }
  # Streamed, so no copy of the user data is left inside the container.
  {
    cat <<'SQL'
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
SQL
    grep -v 'pgrst.db_pre_request' roles.sql   # the freeze on the old project must not come along
    cat schema.sql
    echo 'SET session_replication_role = replica;'
    cat data.sql
  } | psql_new --single-transaction -q -f - > restore.log
  psql_new --single-transaction -q -f - < custom.sql >> restore.log
  psql_admin -v old_url="$OLD_URL" -v new_url=https://api.freeinf.org -f - < "$HERE/rewrite-urls.sql"
  # Uploading the files rewrites these columns, so keep the originals for the 'files' step.
  psql_admin -q -c 'create schema freeinf_move' \
    -c 'create table freeinf_move.objects as select bucket_id, name, owner, owner_id, created_at from storage.objects'
  # Exports leave materialized views empty, and reading an empty one is an error.
  psql_new -q -f - <<'SQL'
select format('refresh materialized view %I.%I', schemaname, matviewname) from pg_matviews where schemaname = 'public' \gexec
SQL
  psql_new -q -c 'analyze' -c "notify pgrst, 'reload schema'"
  (cd "$SB" && docker compose restart realtime rest)
  echo "Restored. Next: files, then verify."
  ;;

files)
  NEW_URL=http://127.0.0.1:8000
  NEW_SECRET_KEY=$(grep '^SUPABASE_SECRET_KEY=' "$SB/.env" | cut -d= -f2-)
  export NEW_URL NEW_SECRET_KEY
  node "$HERE/copy-storage.mjs"
  psql_admin -q -c 'update storage.objects o set owner = m.owner, owner_id = m.owner_id, created_at = m.created_at
    from freeinf_move.objects m where m.bucket_id = o.bucket_id and m.name = o.name'
  echo "File owners put back."
  ;;

verify)
  COUNTS="select table_schema || '.' || table_name || ' ' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
    from information_schema.tables
    where table_type = 'BASE TABLE' and (table_schema = 'public'
      or (table_schema, table_name) in (('auth','users'),('auth','identities'),('storage','buckets'),('storage','objects'),('vault','secrets')))
    order by 1"
  OBJ="select 'policies ' || count(*) from pg_policies where schemaname in ('public','storage')
    union all select 'functions ' || count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
    union all select 'triggers ' || count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where not tgisinternal and n.nspname in ('public','auth')
    union all select 'realtime tables ' || count(*) from pg_publication_tables where pubname = 'supabase_realtime'
    union all select 'materialized view ' || matviewname || ' filled ' || ispopulated from pg_matviews where schemaname = 'public'"
  psql_old -At -c "$COUNTS" -c "$OBJ" > counts.old & OLD_PID=$!
  psql_new -At -c "$COUNTS" -c "$OBJ" > counts.new & NEW_PID=$!
  wait "$OLD_PID" || { echo "Could not read the old project."; exit 1; }
  wait "$NEW_PID" || { echo "Could not read the new database."; exit 1; }
  if diff counts.old counts.new; then
    echo "MATCH: all $(wc -l < counts.new) counts are identical."
  else
    echo "DIFFERENT: '<' is the old project, '>' is this box."
    exit 1
  fi
  ;;

*) sed -n '2,15p' "$0"; exit 1 ;;
esac
