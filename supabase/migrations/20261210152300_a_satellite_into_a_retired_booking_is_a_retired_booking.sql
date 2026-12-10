-- 20261210152300_a_satellite_into_a_retired_booking_is_a_retired_booking.sql
--
-- A SATELLITE INTO A RETIRED BOOKING IS A RETIRED BOOKING (2026-12-10).
--
-- 20261210053018 has horses decline paid entries into bookings of retired
-- Midway series, and 20261210063009 keeps the Sunday 200 Deep Stack and every
-- satellite into it outside that rule (owner order: never touch the Sunday 200
-- or the 7 PM Nightly 20K). Fixed satellite feeders created before the Dec 8
-- calendar cut carry no schedule of their own, so a feeder into a retired
-- booking was not covered: satellite 6f4ade9d filled with horses at 06:00
-- Chicago on Dec 10 and seated two qualifiers into the retired Six-Card
-- Feature. A tournament is now also a retired booking when its satellite
-- target is a retired booking. Seats already won are honoured; people register
-- exactly as before; Free Buys never match.
--
-- periodic-work: none added.
-- @live-proof: smarter_private.fn_ca_tournament_is_retired_series_booking('a233967f-a1fb-4b68-b6d9-ccf4f2ad7fbf'::uuid) AND NOT smarter_private.fn_ca_tournament_is_retired_series_booking('027a49c9-c75f-4507-ab22-cd09dd6f0d08'::uuid)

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
      LEFT JOIN public.tournament_schedules s ON s.id = t.schedule_id
      LEFT JOIN public.tournaments target ON target.id = t.satellite_target_id
      LEFT JOIN public.tournament_schedules ts ON ts.id = target.schedule_id
     WHERE t.id = p_tournament_id
       AND COALESCE(t.free_buy, false) = false
       -- Owner-protected: the Sunday 200 Deep Stack and every satellite into it.
       AND t.schedule_id IS DISTINCT FROM '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid
       AND target.schedule_id IS DISTINCT FROM '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid
       AND (
         -- Its own series is retired, or no longer runs on this weekday.
         (s.id IS NOT NULL
          AND (s.active IS NOT TRUE
               OR NOT (extract(dow FROM t.start_time AT TIME ZONE COALESCE(s.time_zone, 'America/Chicago'))::int
                       = ANY (s.days_of_week))))
         OR
         -- It feeds a booking whose series is retired or no longer runs that weekday.
         (ts.id IS NOT NULL
          AND COALESCE(target.free_buy, false) = false
          AND (ts.active IS NOT TRUE
               OR NOT (extract(dow FROM target.start_time AT TIME ZONE COALESCE(ts.time_zone, 'America/Chicago'))::int
                       = ANY (ts.days_of_week))))
       )
  );
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_tournament_is_retired_series_booking(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF smarter_private.fn_ca_tournament_is_retired_series_booking('027a49c9-c75f-4507-ab22-cd09dd6f0d08'::uuid) THEN
    RAISE EXCEPTION 'SUNDAY_200_TREATED_AS_RETIRED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tournaments x
     WHERE x.satellite_target_id = '027a49c9-c75f-4507-ab22-cd09dd6f0d08'::uuid
       AND smarter_private.fn_ca_tournament_is_retired_series_booking(x.id)
  ) THEN
    RAISE EXCEPTION 'SUNDAY_200_SATELLITE_TREATED_AS_RETIRED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tournaments x
     WHERE x.schedule_id = '099ac5a4-c866-4acb-917c-31337bf468b1'::uuid
       AND x.start_time > now()
       AND smarter_private.fn_ca_tournament_is_retired_series_booking(x.id)
  ) THEN
    RAISE EXCEPTION 'NIGHTLY_20K_TREATED_AS_RETIRED';
  END IF;
END $post$;

COMMIT;
