-- Rewrites stored links from the old supabase.co address to api.freeinf.org.
-- Run by `move-data.sh restore`, on the NEW database only (psql variables old_url, new_url).
begin;
set local session_replication_role = replica;   -- no triggers, so updated_at stays as it was
select set_config('freeinf.old', :'old_url', true) as old, set_config('freeinf.new', :'new_url', true) as new;

do $$
declare
  c record;
  n bigint;
  o text := current_setting('freeinf.old');
  w text := current_setting('freeinf.new');
begin
  for c in
    select a.attrelid::regclass as tbl, a.attname as col, format_type(a.atttypid, a.atttypmod) as typ
    from pg_attribute a
    join pg_class t on t.oid = a.attrelid
    join pg_namespace s on s.oid = t.relnamespace
    where t.relkind = 'r' and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
      and (s.nspname = 'public'
        or (s.nspname = 'auth' and t.relname in ('users', 'identities')
            and a.attname in ('raw_user_meta_data', 'identity_data')))
      and format_type(a.atttypid, null) in ('text', 'character varying', 'json', 'jsonb', 'text[]', 'character varying[]')
  loop
    execute format('update %s set %I = replace(%I::text, $1, $2)::%s where position($1 in %I::text) > 0',
      c.tbl, c.col, c.col, c.typ, c.col) using o, w;
    get diagnostics n = row_count;
    if n > 0 then raise notice '% rows: %.%', n, c.tbl, c.col; end if;
  end loop;

  for c in
    select p.oid::regprocedure as fn from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and position(o in p.prosrc) > 0
  loop
    raise warning 'Function % still has the old address in its code. Edit it by hand.', c.fn;
  end loop;
end $$;
commit;
