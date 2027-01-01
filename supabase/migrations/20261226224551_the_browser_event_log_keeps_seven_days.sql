-- 20261226224551_the_browser_event_log_keeps_seven_days
--
-- @replaces-md5: public.fn_prune_bus_event_log(integer)=f344e9ae750706c9d386819710559ecb
-- @live-proof: SELECT (SELECT i.indisvalid FROM pg_catalog.pg_index i WHERE i.indexrelid = to_regclass('public.idx_bus_event_log_created_at')) AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'bus-event-log-retention-daily' AND active AND schedule = '11,41 * * * *')
-- @probe-exempt: public.fn_prune_bus_event_log expiry of disposable browser diagnostics by pg_cron, no money and no caller; the ORDER BY is played on an isolated PostgreSQL in tests/the-browser-event-log-keeps-seven-days.law.test.ts
--
-- WHAT WAS WRONG. Browser events are kept seven days (20261027190154). The daily
-- run may delete 50,000 and finds them by reading the whole table: no index knows
-- created_at. On December 22 one account's tabs wrote 848,805 events, so the table
-- grew to 2.7 million rows and 637 MB, and the runs of December 25 and 26 hit their
-- 5 second limit and deleted nothing. A run that deletes nothing makes the next one
-- slower, so it would never have caught up.
--
-- WHAT THIS CHANGES. An index on created_at, the oldest rows first, and 25,000 rows
-- twice an hour in place of 50,000 once a day: 1.2 million a day, more than the worst
-- day ever written. When nothing is old the run reads one index page. The seven days,
-- the limits of a run and who may call it are unchanged. The flood itself is stopped
-- in the browser (src/lib/walletPushPace.ts, src/services/BusEventLogger.ts).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bus_event_log_created_at
  ON public.bus_event_log (created_at);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $retention$
DECLARE
  v_fn constant regprocedure := 'public.fn_prune_bus_event_log(integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old constant text := '   LIMIT p_batch FOR UPDATE SKIP LOCKED';
  v_acl aclitem[] := (SELECT proacl FROM pg_catalog.pg_proc WHERE oid = v_fn);
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = v_fn) <> 'f344e9ae750706c9d386819710559ecb'
     OR length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'fn_prune_bus_event_log is not the body this migration read' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index
                  WHERE indexrelid = to_regclass('public.idx_bus_event_log_created_at') AND indisvalid) THEN
    RAISE EXCEPTION 'idx_bus_event_log_created_at missing or invalid' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, '   ORDER BY created_at' || chr(10) || v_old);
  IF (SELECT proacl FROM pg_catalog.pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_prune_bus_event_log changed who may call it' USING ERRCODE = '55000';
  END IF;
END;
$retention$;

COMMENT ON FUNCTION public.fn_prune_bus_event_log(integer) IS
 'Owner-only, at most 50000 diagnostic browser events older than the original seven-day retention per call, oldest first. Skips row locks; preserves current/unknown dates. No financial or managed Realtime data.';

DO $cadence$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    SELECT j.jobid INTO v_job_id FROM cron.job j
     WHERE j.jobname = 'bus-event-log-retention-daily' AND j.active IS TRUE LIMIT 1;
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.alter_job(v_job_id, schedule := '11,41 * * * *',
        command := $job$SET statement_timeout='5s'; SET lock_timeout='500ms'; SELECT public.fn_prune_bus_event_log(25000);$job$);
    END IF;
  END IF;
END;
$cadence$;

COMMIT;
