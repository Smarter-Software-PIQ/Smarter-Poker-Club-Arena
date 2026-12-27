-- 20261226222605_a_rule_that_runs_at_commit_has_its_own_rights.sql
-- @live-proof: ((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.trg_fn_close_session_when_seat_vacated()')) IS TRUE)
--
-- WHAT THIS CHANGES, AND WHY:
--
-- zz_close_session_when_seat_vacated closes a cash session when a seat empties.
-- It is deferred, so it runs at COMMIT, after the function that emptied the seat
-- has returned, and its function ran with the caller's rights. Through the
-- gateway the caller at COMMIT is service_role. On the engine's own database
-- lane it is the lane's login, which may read nothing, so the first line failed
-- with "permission denied for table clubs" and the whole save was rolled back.
--
-- On December 26, from the 4 PM Central swap to 4:20, that was all 40 of the
-- lane's unknown outcomes: 24 hand saves, 9 table moves and 7 tournament
-- purchases that emptied a seat. Each was saved once, by the gateway, after the
-- wasted attempt.
--
-- Every other deferred rule on the poker tables already runs with its owner's
-- rights. This one now does too. Its body is unchanged, and it answers to the
-- same trigger only.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER FUNCTION public.trg_fn_close_session_when_seat_vacated()
  SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp';
REVOKE ALL ON FUNCTION public.trg_fn_close_session_when_seat_vacated() FROM PUBLIC, anon, authenticated;

-- @probe-for: public.trg_fn_close_session_when_seat_vacated
-- A seat nobody holds, at a table that does not exist: the rule reads and changes nothing.
DO $probe$
BEGIN
  CREATE TEMP TABLE probe_seat (table_id uuid, user_id uuid, stack numeric, left_at timestamptz) ON COMMIT DROP;
  CREATE TRIGGER probe_vacated AFTER UPDATE OF left_at ON probe_seat
    FOR EACH ROW EXECUTE FUNCTION public.trg_fn_close_session_when_seat_vacated();
  INSERT INTO probe_seat VALUES (gen_random_uuid(), gen_random_uuid(), 10, NULL);
  UPDATE probe_seat SET left_at = now() WHERE left_at IS NULL;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $assert$
DECLARE v_left text;
BEGIN
  SELECT string_agg(t.tgname, ', ') INTO v_left
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE t.tgrelid = 'public.table_seats'::regclass AND t.tgdeferrable AND NOT t.tgisinternal AND NOT p.prosecdef;
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'these rules on table_seats still run at COMMIT with the caller''s rights: %', v_left;
  END IF;
END $assert$;

COMMIT;
