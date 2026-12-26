-- A CHECK THAT RUNS AT COMMIT HAS ITS OWN RIGHTS (2026-12-26)
--
-- The engine's own database login, engine_lightning_lane, may run three functions and read no
-- table. Those functions are SECURITY DEFINER, so everything inside them has the rights it needs.
-- A deferred trigger does not run inside them. It runs at COMMIT, as the login itself.
--
-- zz_close_session_when_seat_vacated is deferred and its function ran with the caller's rights.
-- Since the 4:00 PM engine release put hand saves on that login, every save in which a player
-- left the table was refused at COMMIT with "permission denied for table clubs", undone whole,
-- and saved a second time through the gateway: 54 in the first half hour. No chips moved twice
-- and none were lost, because a refused commit leaves nothing and the second save is keyed.
--
-- Of the 88 enabled deferred triggers this was the only one on an engine path without its own
-- rights. The body does not change.
--
-- @live-proof: (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.trg_fn_close_session_when_seat_vacated()'::regprocedure)
-- @probe-exempt: public.trg_fn_close_session_when_seat_vacated a trigger function cannot be called; tests/a-check-at-commit-has-its-own-rights.law.test.ts plays it as a login with no table rights

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $check$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.trg_fn_close_session_when_seat_vacated()'::regprocedure)
     <> '2271badd9aef1983138ba110a7a83ac4' THEN
    RAISE EXCEPTION 'seat_vacated_preimage_refused';
  END IF;
END
$check$;

ALTER FUNCTION public.trg_fn_close_session_when_seat_vacated() SECURITY DEFINER;
ALTER FUNCTION public.trg_fn_close_session_when_seat_vacated() SET search_path TO 'public', 'pg_temp';
REVOKE ALL ON FUNCTION public.trg_fn_close_session_when_seat_vacated() FROM PUBLIC, anon, authenticated;

COMMIT;
