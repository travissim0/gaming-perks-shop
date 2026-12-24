-- Undo of freeze-old.sql: the old project accepts writes again.
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
