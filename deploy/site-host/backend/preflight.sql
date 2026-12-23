-- Paste into the Supabase SQL editor (current project). Read-only: it reports what has to move.
select item, value from (values
  (1, 'postgres version', current_setting('server_version')),
  (2, 'database size', pg_size_pretty(pg_database_size(current_database()))),
  (3, 'extensions', (select string_agg(extname, ', ' order by extname) from pg_extension)),
  (4, 'cron jobs', case when to_regclass('cron.job') is null then 'none (pg_cron off)'
      else (xpath('/row/c/text()', query_to_xml('select count(*) as c from cron.job', false, true, '')))[1]::text end),
  (5, 'vault secrets', case when to_regclass('vault.secrets') is null then 'none'
      else (xpath('/row/c/text()', query_to_xml('select count(*) as c from vault.secrets', false, true, '')))[1]::text end),
  (6, 'realtime tables', (select string_agg(schemaname || '.' || tablename, ', ' order by tablename)
      from pg_publication_tables where pubname = 'supabase_realtime')),
  (7, 'own triggers on auth tables', (select string_agg(t.tgname, ', ') from pg_trigger t
      join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'auth' and not t.tgisinternal)),
  (8, 'storage policies', (select count(*)::text from pg_policies where schemaname = 'storage')),
  (9, 'functions that call the web', (select string_agg(p.proname, ', ') from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosrc ~* '(net\.http|http_post|http_get|supabase\.co)')),
  (10, 'login roles of our own', (select string_agg(rolname, ', ') from pg_roles
      where rolcanlogin and rolname !~ '^(postgres|supabase|authenticator|pgbouncer|cli_login|dashboard)')),
  (11, 'schemas', (select string_agg(nspname, ', ' order by nspname) from pg_namespace
      where nspname !~ '^(pg_|information_schema)')),
  (12, 'biggest tables', (select string_agg(x.t, ', ') from (
      select relname || ' ' || pg_size_pretty(pg_total_relation_size(relid)) as t
      from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 8) x))
) as r(n, item, value) order by n;
