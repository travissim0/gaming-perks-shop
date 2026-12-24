-- Paste into the OLD project's SQL editor at the start of the switch.
-- Every API request becomes read-only: pages still load, nothing new is saved. No restart needed.
-- Do not use "alter database ... default_transaction_read_only": the API then answers 503 to everything.
create or replace function extensions.freeinf_freeze() returns void language plpgsql as $f$
begin
  perform set_config('transaction_read_only', 'on', true);
end $f$;
grant execute on function extensions.freeinf_freeze() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'extensions.freeinf_freeze';
notify pgrst, 'reload config';
