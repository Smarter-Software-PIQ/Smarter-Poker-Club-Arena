-- 20261226143514_old_horse_hands_are_cleared_as_fast_as_they_arrive
--
-- @replaces-md5: public.sp_prune_hand_history(integer)=9dfda0d126f04eb21d06082402995bd2
-- @probe-exempt: public.sp_prune_hand_history background pg_cron hand_history retention worker locking hand_history_prune_cursor; its steps were timed on production in one rolled-back transaction with the owner's approval on 2026-12-26 and only its batch limit changes
-- @live-proof: SELECT md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure)) = '407866ce178d490aaadb7d64eac3f628' AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sp_prune_hand_history_10m' AND active AND schedule = '1-59 * * * *')
--
-- WHAT WAS WRONG. Horse-only hands are kept eight days (owner, 2026-09-17). On
-- 2026-12-26 the cleanup had reached December 4: fourteen days late, about
-- 790,000 hands. It ran every 10 seconds until December 11, then every 30, every
-- 60, and from December 21 every 10 minutes (20261221125000, to spread load), at
-- 75 hands a run. That is at most 10,800 hands a day. 70,000 to 88,000 arrive.
-- Every run succeeded, so nothing looked broken.
--
-- WHAT WAS MEASURED (2026-12-26 8:32 AM Central, rolled back). There is no fixed
-- cost worth removing: choosing the hands is under half a second, and the work is
-- 50 to 110 ms a hand (certificates and the settlement request first, then the
-- settlement keys and the play contents; the deletes themselves are 2 to 3 ms).
-- A run of 75 takes 5 to 6 seconds. The number of runs is the whole problem.
--
-- WHAT THIS CHANGES. Every minute except :00, where hourly jobs gather, and 100
-- hands a run outside prime time instead of 75. Prime time (7:45 to 10:30 PM
-- Central) keeps its 15 hands and its 4 second limit. That is about 125,000 hands
-- a day, so the backlog ends in about two weeks and the job then runs almost
-- empty. A run is 7 to 8 seconds against its 20 second limit, on one connection,
-- and pg_cron never starts a second one beside it. What may be deleted, and every
-- check before it is, is unchanged.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $batch$
DECLARE
  v_def text := pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure);
  v_old constant text := 'THEN 15 ELSE 75 END';
  v_new constant text := 'THEN 15 ELSE 100 END';
BEGIN
  IF md5(v_def) <> '9dfda0d126f04eb21d06082402995bd2'
     OR length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old)
     -- The eight days stay the owner's config row, read by the function itself.
     OR position('coalesce(horse_retention_days,8)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'sp_prune_hand_history is not the body this migration read' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure)) <> '407866ce178d490aaadb7d64eac3f628' THEN
    RAISE EXCEPTION 'sp_prune_hand_history did not become the expected body' USING ERRCODE = '55000';
  END IF;
END;
$batch$;

DO $cadence$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    SELECT j.jobid INTO v_job_id FROM cron.job j
     WHERE j.jobname = 'sp_prune_hand_history_10m' AND j.active IS TRUE LIMIT 1;
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.alter_job(v_job_id, schedule := '1-59 * * * *');
    END IF;
  END IF;
END;
$cadence$;

COMMIT;
