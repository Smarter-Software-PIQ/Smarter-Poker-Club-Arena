-- 20261218170101_an_engine_outage_is_never_muted_by_the_clock.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AN ENGINE OUTAGE IS NEVER MUTED BY THE CLOCK (incident 51a9b18d, 2026-12-18)
--
-- The outside watch saw the engine stop answering at 04:50:53 Chicago and
-- recorded nothing until 06:00:00.155796, after 277 failed reads. The engine
-- host had lost its network; nothing was being maintained. The cause is one
-- clause of public.fn_ca_engine_quiet_reason: every instant from 04:00 to
-- 06:00 Chicago counted as "the daily 4 to 6 AM Chicago maintenance window".
--
-- The clause does nothing the recorded breaks do not already do. A cutover
-- runs inside a five-minute break that is written to engine_maintenance_break
-- before it starts and to engine_maintenance_break_log after it, and the other
-- seven daily cycles (01, 07, 10, 13, 16, 19, 22) have always been quiet on
-- those two rows alone. Read from smarter_private.ca_engine_crash_events on
-- 2026-12-18: every planned 04:00 restart since 2026-12-04 was quiet because of
-- its break row. The clock clause alone muted exactly three failures, and all
-- three were real: 2026-12-11 04:40:59 (down 163 s), 2026-12-13 04:48:17 (down
-- 103 s) and 2026-12-18 04:50:53 (down 5 h 27 min).
--
-- WHAT THIS CHANGES: the clock clause is removed. A recorded maintenance break
-- is the only quiet window. smarter_private.ca_engine_crash_episode compared
-- against that clause's text to lower the host's own alerts to warning; the
-- text no longer exists, so that branch is removed with it. Who is paged is
-- unchanged: the owner hears only money (20261210073140).
--
-- Functions only, no table lock: an ordinary migration. Pre-images pinned.
-- Law test: tests/an-engine-crash-reaches-the-owner-with-its-cause.law.test.ts
-- @probe-for: public.fn_ca_engine_quiet_reason
-- @probe-exempt: smarter_private.ca_engine_crash_episode a trigger on live incident rows; its only change is the removal of a branch that can no longer match, and the pinned pre-image and post-image prove nothing else moved
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_engine_quiet_reason(timestamptz)'::regprocedure)) = 'c713db07d38be66f6f95fbdfca906268' AND md5(pg_get_functiondef('smarter_private.ca_engine_crash_episode()'::regprocedure)) = '77d3940b8368b1b55930ee4ca6af190b'; -- post-images over production's 614e5b40 and bf67530d

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_engine_quiet_reason(timestamptz)'::regprocedure))
     IS DISTINCT FROM '614e5b402356276fe7b4133eb7217ee1' THEN
    RAISE EXCEPTION 'ENGINE_QUIET_PREIMAGE_CHANGED: public.fn_ca_engine_quiet_reason is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.ca_engine_crash_episode()'::regprocedure))
     IS DISTINCT FROM 'bf67530d8b5fae9919e5a5132aeca568' THEN
    RAISE EXCEPTION 'ENGINE_QUIET_PREIMAGE_CHANGED: smarter_private.ca_engine_crash_episode is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_engine_quiet_reason(p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- Only a RECORDED maintenance break is quiet. Never an hour of the day: an
  -- outage at 04:50 is an outage (incident 51a9b18d, 2026-12-18).
  SELECT CASE
    WHEN p_at IS NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM public.engine_maintenance_break b
                  WHERE b.break_started_at IS NOT NULL
                    AND p_at BETWEEN b.break_started_at - interval '2 minutes'
                                 AND coalesce(b.break_ends_at, b.break_started_at + interval '12 minutes') + interval '3 minutes')
      THEN 'a maintenance break was in progress'
    WHEN EXISTS (SELECT 1 FROM public.engine_maintenance_break_log l
                  WHERE p_at BETWEEN l.break_started_at - interval '2 minutes'
                                 AND coalesce(l.break_ended_at, l.break_started_at + interval '12 minutes') + interval '3 minutes')
      THEN 'inside a logged maintenance break'
  END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_engine_quiet_reason(timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_episode()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_prefix text;
  v_key text;
BEGIN
  IF NEW.incident_class IS DISTINCT FROM 'engine_crash' THEN
    RETURN NEW;
  END IF;
  -- One message per crash: every engine_crash incident that opens (or opens
  -- again) within 15 minutes of the first joins the first one's group, so
  -- reliability_escalate attaches it to that message.
  IF TG_OP = 'INSERT' OR NEW.recurrence_count > OLD.recurrence_count THEN
    v_prefix := CASE WHEN NEW.alertname ILIKE '%Drill%' THEN 'engine_crash_drill|' ELSE 'engine_crash|' END;
    PERFORM pg_advisory_xact_lock(hashtextextended('ca-engine-crash-episode:' || v_prefix, 0));
    SELECT max(x.group_key) INTO v_key
      FROM smarter_private.reliability_incidents x
     WHERE x.group_key LIKE v_prefix || '%'
       AND x.group_key >= v_prefix || to_char((clock_timestamp() - interval '15 minutes') AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS');
    NEW.group_key := coalesce(v_key, v_prefix || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS'));
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_episode() FROM PUBLIC, anon, authenticated;

-- Read-only proof over the rows this database holds. A schema-only rehearsal
-- copy has no breaks, so the break half is asserted only where one is logged.
DO $probe$
DECLARE
  v_break timestamptz;
  v_minute timestamptz;
BEGIN
  -- No minute from 04:00 to 06:00 Chicago is quiet without a recorded break.
  FOR v_minute IN SELECT generate_series(timestamptz '2026-12-18 04:10 America/Chicago',
                                         timestamptz '2026-12-18 05:59 America/Chicago', interval '1 minute') LOOP
    IF public.fn_ca_engine_quiet_reason(v_minute) IS NOT NULL THEN
      RAISE EXCEPTION 'quiet-window probe: % is still muted (%)', v_minute, public.fn_ca_engine_quiet_reason(v_minute);
    END IF;
  END LOOP;
  SELECT max(l.break_started_at) INTO v_break FROM public.engine_maintenance_break_log l;
  IF v_break IS NOT NULL AND public.fn_ca_engine_quiet_reason(v_break + interval '20 seconds') IS NULL THEN
    RAISE EXCEPTION 'quiet-window probe: the recorded break at % is no longer quiet', v_break;
  END IF;
END $probe$;

COMMIT;
