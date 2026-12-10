-- 20261210063009_the_sunday_200_and_its_satellites_are_never_a_retired_bookin.sql
--
-- THE SUNDAY 200 AND ITS SATELLITES ARE NEVER A RETIRED BOOKING (2026-12-10).
--
-- Owner, 2026-12-10 00:26 Chicago: do not touch the Sunday 200 (or the 7 PM
-- 35-chip Nightly 20K, whose series is active and was never affected).
-- 20261210053018 had horses decline bookings of retired series. The Sunday 200
-- Deep Stack series (4a367d72) and its satellite series are retired, so its
-- Dec 13 event and the satellites into it would have stopped taking horse
-- entries. The Sunday 200, and any satellite whose target is a Sunday 200
-- event, are now outside the retired-booking predicate and fill as before.
--
-- periodic-work: none added.
-- @live-proof: NOT smarter_private.fn_ca_tournament_is_retired_series_booking('027a49c9-c75f-4507-ab22-cd09dd6f0d08'::uuid)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_tournament_is_retired_series_booking(p_tournament_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournaments t
      JOIN public.tournament_schedules s ON s.id = t.schedule_id
     WHERE t.id = p_tournament_id
       AND COALESCE(t.free_buy, false) = false
       -- Owner-protected: the Sunday 200 Deep Stack and every satellite into it.
       AND s.id <> '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid
       AND NOT EXISTS (
         SELECT 1
           FROM public.tournaments target
          WHERE target.id = t.satellite_target_id
            AND target.schedule_id = '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid)
       AND (s.active IS NOT TRUE
            OR NOT (extract(dow FROM t.start_time AT TIME ZONE COALESCE(s.time_zone, 'America/Chicago'))::int
                    = ANY (s.days_of_week)))
  );
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_tournament_is_retired_series_booking(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF smarter_private.fn_ca_tournament_is_retired_series_booking('027a49c9-c75f-4507-ab22-cd09dd6f0d08'::uuid) THEN
    RAISE EXCEPTION 'SUNDAY_200_STILL_TREATED_AS_RETIRED';
  END IF;
END $post$;

COMMIT;
