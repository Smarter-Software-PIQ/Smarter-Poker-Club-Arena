-- 20261218012505_nightly_35k_satellites_run_into_the_night
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-18 01:25:05 UTC.
--
-- THE NIGHTLY 35K SATELLITES RUN INTO THE NIGHT (2026-12-17).
--
-- Owner, 2026-12-17 17:12 Chicago: satellites into the Nightly 35K "running
-- throughout the night and day to qualify horses and players into this event
-- every day". 20261217232007 turned both feeder series on at twelve starts a
-- day, but four of those times (1:45, 3:45, 5:45 AM, 11:45 PM) sit outside the
-- daily window (owner 2026-11-03: tournaments start 6:00 AM to 11:00 PM; every
-- game closes 4:00 to 6:00 AM, last hand 3:58), so the engine never posted
-- them. Measured live: the first spawn pass posted only the eight daytime
-- starts.
--
-- The 4:00 to 6:00 AM close stays: no order reopens it, and a 3:45 or 5:45 AM
-- satellite would be dealt into it. What the night CAN hold, this adds: the
-- Midway Union's Nightly 35K Satellite 5 may start after 11:00 PM up to 1:30
-- AM Chicago. These satellites ran 75 to 93 minutes (2026-12-03..10), so a
-- 1:30 start ends by about 3:03, nearly an hour before the last hand. The
-- engine holds the same bounds (server/src/maintenance/dailyWindow.ts,
-- NIGHTLY_35K_SATELLITE_CARVE_OUT).
--
-- Twelve starts a day, every day, Chicago:
--   f54d66e4: 6:15, 9:15, 11:45 AM; 2:45, 7:45, 11:45 PM
--   f44bc95c: 1:15, 7:45, 10:45 AM; 1:15, 4:15, 9:45 PM
-- Together: 1:15 AM, then every 1 to 2 hours from 6:15 AM to 4:15 PM, then
-- 7:45, 9:45 and 11:45 PM. Still nothing between 4:15 PM and the 7:00 PM event.
-- Postimage unchanged in size: 22 active series, 186 weekly starts, 260,250
-- weekly GTD.
--
-- HARDENING, why the four starts were silent. The schedule writer
-- (fn_upsert_tournament_schedule) refuses a start outside the daily window,
-- but a catalog migration writes the board rows directly through
-- a01_tournament_schedule_board_is_hard_coded and was never asked. The row
-- said 3:45 AM; the engine skipped it every poll without a word. From here the
-- board itself refuses an ACTIVE row with a start the engine will never post
-- (zz_a_start_the_engine_never_posts_is_refused), whatever writes it: the
-- writer's own rule (Chicago clock, a winter and a summer date, the
-- carve-out), checked at the row. Read live before adding it: no active row
-- but the two feeders this file moves carried such a start.
--
-- Chips, not money. No table, cron or repair loop.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) = 2 AND bool_and(s.active AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND cardinality(s.start_times_utc) = 6 AND NOT EXISTS (SELECT 1 FROM unnest(s.start_times_utc) st WHERE st > '01:30' AND st < '06:00')) FROM public.tournament_schedules s WHERE s.id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid, 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid)) AND smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, 'Nightly 35K Satellite 5', '01:15'::time)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 1. The database carve-out: the schedule writer asks it of every start
--    outside 6:00 AM to 11:00 PM. Read its behaviour first; it must still be
--    the single Midnight Free Buy exception this replaces.
DO $carveout_pre$
BEGIN
  IF NOT smarter_private.daily_window_start_carveout(
           'fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid,
           'Midnight Free Buy (NLH)', '00:30'::time)
     OR smarter_private.daily_window_start_carveout(
           'fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid,
           'Nightly 35K Satellite 5', '01:15'::time) THEN
    RAISE EXCEPTION 'DAILY_WINDOW_CARVEOUT_PREIMAGE_CHANGED';
  END IF;
END $carveout_pre$;

CREATE OR REPLACE FUNCTION smarter_private.daily_window_start_carveout(p_union_id uuid, p_club_id uuid, p_name text, p_local_start time without time zone)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT coalesce((p_union_id='fade0000-0000-0000-0000-000000000001'::uuid
     OR p_club_id='fade0000-0000-0000-0000-000000000001'::uuid)
   AND ((p_name='Midnight Free Buy (NLH)' AND p_local_start='00:30'::time)
        -- 20261218012505 (owner 2026-12-17): the Nightly 35K satellites start
        -- after 11:00 PM up to 1:30 AM, ending well before the 3:58 last hand.
        OR (p_name='Nightly 35K Satellite 5'
            AND (p_local_start > '23:00'::time OR p_local_start <= '01:30'::time))),false)
$function$;
-- Grants restated exactly as installed: postgres only (its callers run as postgres).
REVOKE ALL ON FUNCTION smarter_private.daily_window_start_carveout(uuid, uuid, text, time without time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. The feeder times, through the hard-coded catalog. Read the preimage this
--    file was written against: both feeders on, every day, at the times
--    20261217232007 gave them, inside the calendar it left (22 / 186).
DO $catalog$
DECLARE
  v_projected jsonb;
BEGIN
  IF (SELECT count(*) <> 145
             OR count(*) FILTER (WHERE (e->>'active')::boolean) <> 22
             OR coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc'))
                           FILTER (WHERE (e->>'active')::boolean), 0) <> 186
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  IF (SELECT count(*)
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE (e->>'id' = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'
              AND e->'start_times_utc' = '["03:45","07:45","11:45","14:45","19:45","23:45"]'::jsonb)
          OR (e->>'id' = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'
              AND e->'start_times_utc' = '["01:45","05:45","09:45","13:15","16:15","21:45"]'::jsonb)) <> 2 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE e->>'id'
             WHEN 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa' THEN
               jsonb_set(e, '{start_times_utc}', '["06:15","09:15","11:45","14:45","19:45","23:45"]'::jsonb, true)
             WHEN 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4' THEN
               jsonb_set(e, '{start_times_utc}', '["01:15","07:45","10:45","13:15","16:15","21:45"]'::jsonb, true)
             ELSE e END
           ORDER BY ord)
    INTO v_projected
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY AS t(e, ord);

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 145 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

  EXECUTE $create_fn$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
     RETURNS jsonb
     LANGUAGE sql
     STABLE
     SET search_path TO 'pg_catalog', 'public'
    AS $function$
      SELECT $midway_cat$
  $create_fn$ || v_projected::text || $create_fn_end$
      $midway_cat$::jsonb;
    $function$;
  $create_fn_end$;
END
$catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid,
                'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid);

-- 3. Verify: the calendar, every feeder start admitted by the same rule the
--    schedule writer applies, none in the close, none before the event.
DO $verify$
DECLARE
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
   WHERE (e->>'active')::boolean;
  IF v_n <> 22 OR v_starts <> 186 OR v_gtd <> 260250 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e,
           jsonb_array_elements_text(e->'start_times_utc') AS st(hhmm),
           smarter_private.daily_window_policy pol
     WHERE pol.singleton
       AND e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
       AND st.hhmm::time NOT BETWEEN pol.first_tournament_start AND pol.last_tournament_start
       AND NOT smarter_private.daily_window_start_carveout(
             'fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid,
             e->>'name', st.hhmm::time)) THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_START_OUTSIDE_THE_DAILY_WINDOW';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e,
           jsonb_array_elements_text(e->'start_times_utc') AS st(hhmm)
     WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
       AND ((st.hhmm > '01:30' AND st.hhmm < '06:00') OR (st.hhmm > '16:15' AND st.hhmm < '19:00'))) THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_START_IN_THE_CLOSE_OR_TOO_CLOSE_TO_ITS_TARGET';
  END IF;

  -- The carve-out admits only this event, only in the Midway Union, only to 1:30.
  IF smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid, 'Nightly 35K Satellite 5', '01:31'::time)
     OR smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid, 'Nightly 35K Satellite 5', '04:30'::time)
     OR smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid, 'Sunday Deep Stack Satellite 30', '23:45'::time)
     OR smarter_private.daily_window_start_carveout('002c2d27-9584-4e52-835a-bb2be148fc81'::uuid,
       '002c2d27-9584-4e52-835a-bb2be148fc81'::uuid, 'Nightly 35K Satellite 5', '23:45'::time)
     OR NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid, 'Midnight Free Buy (NLH)', '00:30'::time) THEN
    RAISE EXCEPTION 'DAILY_WINDOW_CARVEOUT_POSTIMAGE_MISMATCH';
  END IF;

  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid) THEN
    IF (SELECT count(*) FROM public.tournament_schedules
         WHERE id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid, 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid)
           AND active AND days_of_week = ARRAY[0,1,2,3,4,5,6]
           AND start_times_utc IN (ARRAY['06:15','09:15','11:45','14:45','19:45','23:45'],
                                   ARRAY['01:15','07:45','10:45','13:15','16:15','21:45'])) <> 2 THEN
      RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_ROWS_DID_NOT_FOLLOW_THE_CATALOG';
    END IF;
  END IF;
END
$verify$;

-- 4. The board refuses a start the engine never posts.
-- SECURITY DEFINER: service_role (the engine among it) writes this table
-- directly, and the policy row and the carve-out it reads are postgres-only.
-- Read-only: it raises or returns NEW, and writes nothing.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_schedule_start_the_engine_posts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_bad text;
BEGIN
  IF NEW.active IS NOT TRUE OR coalesce(cardinality(NEW.start_times_utc), 0) = 0 THEN
    RETURN NEW;
  END IF;
  -- An unknown zone is the writer's own refusal (time_zone_unknown), not this one.
  IF NEW.time_zone IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = NEW.time_zone) THEN
    RETURN NEW;
  END IF;
  SELECT tm INTO v_bad
    FROM unnest(NEW.start_times_utc) tm,
         unnest(ARRAY['2026-01-15'::date, '2026-07-15'::date]) dd,
         smarter_private.daily_window_policy pol
   WHERE pol.singleton AND tm ~ '^\d{2}:\d{2}$'
     AND (((dd + tm::time) AT TIME ZONE coalesce(NEW.time_zone, 'UTC')) AT TIME ZONE pol.time_zone)::time
         NOT BETWEEN pol.first_tournament_start AND pol.last_tournament_start
     AND NOT smarter_private.daily_window_start_carveout(NEW.union_id, NEW.club_id, NEW.name,
           (((dd + tm::time) AT TIME ZONE coalesce(NEW.time_zone, 'UTC')) AT TIME ZONE pol.time_zone)::time)
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'SCHEDULE_START_THE_ENGINE_NEVER_POSTS: % (%) starts at % (%), outside 6:00 AM to 11:00 PM Chicago and not a daily window carve-out; the engine would skip it every poll without a word.',
      NEW.name, NEW.id, v_bad, coalesce(NEW.time_zone, 'UTC')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_schedule_start_the_engine_posts() FROM PUBLIC, anon, authenticated, service_role;

DO $none_already$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.tournament_schedules s, unnest(s.start_times_utc) tm,
           unnest(ARRAY['2026-01-15'::date, '2026-07-15'::date]) dd, smarter_private.daily_window_policy pol
     WHERE s.active AND pol.singleton AND tm ~ '^\d{2}:\d{2}$'
       AND (s.time_zone IS NULL OR EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = s.time_zone))
       AND (((dd + tm::time) AT TIME ZONE coalesce(s.time_zone, 'UTC')) AT TIME ZONE pol.time_zone)::time
           NOT BETWEEN pol.first_tournament_start AND pol.last_tournament_start
       AND NOT smarter_private.daily_window_start_carveout(s.union_id, s.club_id, s.name,
             (((dd + tm::time) AT TIME ZONE coalesce(s.time_zone, 'UTC')) AT TIME ZONE pol.time_zone)::time)) THEN
    RAISE EXCEPTION 'AN_ACTIVE_SCHEDULE_ALREADY_HAS_A_START_THE_ENGINE_NEVER_POSTS';
  END IF;
END $none_already$;

DROP TRIGGER IF EXISTS zz_a_start_the_engine_never_posts_is_refused ON public.tournament_schedules;
CREATE TRIGGER zz_a_start_the_engine_never_posts_is_refused
  BEFORE INSERT OR UPDATE ON public.tournament_schedules
  FOR EACH ROW
  WHEN (NEW.active IS TRUE)
  EXECUTE FUNCTION smarter_private.fn_ca_schedule_start_the_engine_posts();

-- Proved on a temporary copy of a feeder row (a01 would refill the real one):
-- an overnight start in the close is refused; its carved-out times and an
-- inactive row are not.
DO $guard_probe$
DECLARE v_refused boolean := false;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tournament_schedules
                  WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid) THEN
    RETURN; -- schema-only rehearsal copy: no row to try it on
  END IF;
  BEGIN
    CREATE TEMP TABLE start_guard_probe (LIKE public.tournament_schedules INCLUDING DEFAULTS) ON COMMIT DROP;
    INSERT INTO start_guard_probe SELECT * FROM public.tournament_schedules
     WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid;
    CREATE TRIGGER start_guard_probe_trg BEFORE UPDATE ON start_guard_probe
      FOR EACH ROW WHEN (NEW.active IS TRUE)
      EXECUTE FUNCTION smarter_private.fn_ca_schedule_start_the_engine_posts();
    BEGIN
      UPDATE start_guard_probe SET start_times_utc = ARRAY['03:45']
       WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid;
    EXCEPTION WHEN check_violation THEN
      v_refused := true;
    END;
    IF NOT v_refused THEN
      RAISE EXCEPTION 'START_GUARD_DID_NOT_REFUSE';
    END IF;
    UPDATE start_guard_probe SET start_times_utc = ARRAY['23:45', '01:15', '06:15']
     WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid;
    UPDATE start_guard_probe SET active = false, start_times_utc = ARRAY['03:45']
     WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $guard_probe$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 145 THEN
    RAISE EXCEPTION 'probe_catalog_len_mismatch: %', jsonb_array_length(v_cat);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
