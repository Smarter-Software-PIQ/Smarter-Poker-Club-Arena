-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_publish_tournament_blind_level(uuid,uuid,integer,integer,numeric,numeric,numeric)'::regprocedure)) = 'aa62a178e5ba30bfad5a8cf71dffb723')
-- 20261223050020_the_blind_guard_covers_the_whole_add_on_break.sql
--
-- THE BLIND GUARD COVERS THE WHOLE ADD-ON BREAK (2026-12-23 UTC).
--
-- Owner, 2026-12-22: "give it 90 seconds for the add on period, only for
-- tournaments with a 35 chip buy in or higher". The engine sets the window
-- (server/src/tournament/addOnBreakLength.ts).
--
-- fn_publish_tournament_blind_level refuses a level change during the add-on break,
-- and reads the break as the last addon_break_minutes of the window. That column is a
-- whole number of minutes and is 1 on every event, so the first 30 seconds of a
-- 90 second break would not be covered. The engine already stops its level clock for
-- the whole break; this is the database's own refusal behind it.
--
-- WHAT CHANGES. The break is the whole persisted window. Only an event with an early
-- offer (addon_from_start) can have a longer window than its break, and for it the
-- last minute is read as before. One comparison in one function; no table is locked,
-- no row is written and no chips move. Nothing else in the database limits a window to
-- 60 seconds except for early offer events, which stay at 60.
--
-- UNDO: a new migration with the previous comparison.
-- Native proof: scripts/ci/test-the-blind-guard-covers-the-add-on-break-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $edit$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_publish_tournament_blind_level(uuid,uuid,integer,integer,numeric,numeric,numeric)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
  v_after text;
  o1 constant text := $o1$         AND clock_timestamp()>=v_t.addon_period_ends_at-make_interval(mins =>
           LEAST(10,GREATEST(1,COALESCE(v_t.addon_break_minutes,1))))) THEN
$o1$;
  n1 constant text := $n1$         /* The break is the whole window (60 or 90 seconds, 20261223050020). Only
            an early offer's window is longer than its break. */
         AND clock_timestamp()>=CASE WHEN COALESCE(v_t.addon_from_start,false)
             OR v_t.addon_period_started_at IS NULL
           THEN v_t.addon_period_ends_at-make_interval(mins =>
             LEAST(10,GREATEST(1,COALESCE(v_t.addon_break_minutes,1))))
           ELSE v_t.addon_period_started_at END) THEN
$n1$;
BEGIN
  IF md5(v_def) = 'aa62a178e5ba30bfad5a8cf71dffb723' THEN RETURN; END IF;
  IF md5(v_def) <> 'c2a22e10d243018259c782b17973b910' THEN
    RAISE EXCEPTION 'fn_publish_tournament_blind_level is not the version this file was written against';
  END IF;
  SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) INTO v_before FROM pg_proc WHERE oid = v_sig;
  EXECUTE replace(v_def, o1, n1);
  SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) INTO v_after FROM pg_proc WHERE oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'the edit changed the owner, grants or settings of fn_publish_tournament_blind_level';
  END IF;
  IF md5(pg_get_functiondef(v_sig)) <> 'aa62a178e5ba30bfad5a8cf71dffb723' THEN
    RAISE EXCEPTION 'fn_publish_tournament_blind_level did not become the expected version';
  END IF;
END
$edit$;

COMMIT;
