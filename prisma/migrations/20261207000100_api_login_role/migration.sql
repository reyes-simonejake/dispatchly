-- Login role for the API (handoff backend -> db, item 1).
--
-- `dispatchly_app` stays NOLOGIN and holds every table privilege. The API connects as `dispatchly_api`, a
-- LOGIN role that is only a MEMBER of dispatchly_app, and runs `SET LOCAL ROLE dispatchly_app` in every request
-- transaction (env DB_APP_ROLE). NOINHERIT means the login itself has NO table rights: a code path that forgets
-- the role switch fails closed ("permission denied") instead of silently reading as a privileged role.
-- The role is NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE, so RLS applies to it even before the switch.
--
-- No password is stored in git. Set it out of band (see prisma/README.md):
--   ALTER ROLE dispatchly_api PASSWORD '<secret>';
-- Without a password, password authentication is impossible, so the role is unusable until an operator sets one.
--
-- Nothing here changes any policy or grant on a table.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dispatchly_api') THEN
    CREATE ROLE dispatchly_api LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE dispatchly_app;
  END IF;
END $$;

/* DOWN (manual): DROP ROLE dispatchly_api;  (revoke its sessions first; the role owns nothing) */
