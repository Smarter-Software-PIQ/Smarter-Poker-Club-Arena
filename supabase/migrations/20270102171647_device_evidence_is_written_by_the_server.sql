-- 20270102171647_device_evidence_is_written_by_the_server.sql
--
-- DEVICE ROWS ARE WRITTEN BY THE SERVER (2027-01-02)
--
-- Permission corrected. user_sessions and user_devices record the devices an
-- account is used on, and staff checks read them. The World Hub route that
-- tracks a device writes with the service role. Browsers keep reading their own
-- rows and no longer add or change them.
--
-- Settings, Devices lets a player remove a device from his list. That call runs
-- as the player and deletes the row. It keeps working: the row is marked with
-- removed_at and no longer shown to him, and it stays for staff until the
-- retention sweep or the closing of the account, which run as the server and are
-- unchanged. A device used again comes back to the list.
--
-- No row is changed by this file.
--
-- Proof: tests/unit/deviceRowsAreWrittenByTheServer.pg.test.ts
--
-- @live-proof: NOT has_table_privilege('authenticated','public.user_sessions','INSERT') AND NOT has_table_privilege('authenticated','public.user_sessions','UPDATE') AND NOT has_table_privilege('authenticated','public.user_devices','UPDATE') AND NOT has_table_privilege('authenticated','public.user_devices','DELETE') AND (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.user_sessions'::regclass AND tgname IN ('user_sessions_removed_keeps_the_row','user_sessions_used_again_is_listed') AND tgenabled='O')=2

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

REVOKE INSERT, UPDATE ON public.user_sessions FROM PUBLIC, anon, authenticated;
REVOKE DELETE ON public.user_sessions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.user_devices FROM PUBLIC, anon, authenticated;

ALTER TABLE public.user_sessions ADD COLUMN IF NOT EXISTS removed_at timestamptz;
COMMENT ON COLUMN public.user_sessions.removed_at IS
  'When the player removed this device from his list. The row is kept for staff and hidden from him.';

DROP POLICY IF EXISTS users_insert_own_sessions ON public.user_sessions;
DROP POLICY IF EXISTS users_update_own_sessions ON public.user_sessions;
DROP POLICY IF EXISTS user_devices_self_update ON public.user_devices;
ALTER POLICY users_read_own_sessions ON public.user_sessions
  USING ((SELECT auth.uid()) = user_id AND removed_at IS NULL);

CREATE FUNCTION smarter_private.fn_user_session_removed_keeps_the_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.user_sessions SET removed_at = now() WHERE id = OLD.id AND removed_at IS NULL;
  RETURN NULL;
END $function$;

CREATE FUNCTION smarter_private.fn_user_session_used_again_is_listed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.removed_at := NULL;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.fn_user_session_removed_keeps_the_row() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.fn_user_session_used_again_is_listed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER user_sessions_removed_keeps_the_row
  BEFORE DELETE ON public.user_sessions
  FOR EACH ROW WHEN (current_user IN ('anon', 'authenticated'))
  EXECUTE FUNCTION smarter_private.fn_user_session_removed_keeps_the_row();

CREATE TRIGGER user_sessions_used_again_is_listed
  BEFORE UPDATE OF last_active ON public.user_sessions
  FOR EACH ROW WHEN (NEW.last_active IS DISTINCT FROM OLD.last_active AND OLD.removed_at IS NOT NULL)
  EXECUTE FUNCTION smarter_private.fn_user_session_used_again_is_listed();

COMMIT;
