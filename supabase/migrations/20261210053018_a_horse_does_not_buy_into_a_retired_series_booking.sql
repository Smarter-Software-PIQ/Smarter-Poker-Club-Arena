-- A HORSE DOES NOT BUY INTO A RETIRED SERIES BOOKING (2026-12-10).
--
-- 20261208074455 retired 131 Midway series and removed 10 weekday starts, and
-- honored every tournament already posted (the scheduler posts three days
-- ahead). Horses kept buying into those bookings one hour before start, so
-- retired series dealt horse-only paid MTTs and satellites for days after the
-- cut (Dec 9: 29 paid MTTs + 15 satellites, 42 with no person).
--
-- A horse now declines a paid entry into a booking whose schedule is retired
-- or whose weekday the schedule no longer runs. This is a horse purchase
-- choice beside the existing four-promise reservation budget: people register
-- exactly as before and the event runs for them; an event nobody enters ends
-- through the ordinary empty-start cancellation. Free Buys are never affected.
-- Entries a horse already holds are honoured (no unregistration here).
--
-- periodic-work: none added.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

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
       AND (s.active IS NOT TRUE
            OR NOT (extract(dow FROM t.start_time AT TIME ZONE COALESCE(s.time_zone, 'America/Chicago'))::int
                    = ANY (s.days_of_week)))
  );
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_tournament_is_retired_series_booking(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $patch$
DECLARE
  v_src text := pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure);
  v_marker text := '  -- 20261119052513 (075013fd lane L): a late entry shares its event''s lane.';
  v_guard text := $g$  -- 20261210 a horse does not buy into a retired series booking (purchase
  -- choice, like the reservation budget below). People are unaffected.
  IF EXISTS (SELECT 1 FROM public.profiles h WHERE h.id=p_user_id AND h.is_horse IS TRUE)
     AND smarter_private.fn_ca_tournament_is_retired_series_booking(p_tournament_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players held
        WHERE held.tournament_id=p_tournament_id AND held.user_id=p_user_id
          AND held.status IN ('registered','playing'))
  THEN
    RETURN jsonb_build_object('ok',false,'reason','horse_skips_retired_series_booking');
  END IF;

$g$;
  v_new text;
BEGIN
  IF md5(v_src) IS DISTINCT FROM '7ebcd833d30a509a6547eb469d2ebf07' THEN
    RAISE EXCEPTION 'HORSE_REGISTRATION_PREIMAGE_CHANGED';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_marker, ''))) / length(v_marker) <> 1 THEN
    RAISE EXCEPTION 'HORSE_REGISTRATION_MARKER_NOT_UNIQUE';
  END IF;
  v_new := replace(v_src, v_marker, v_guard || v_marker);
  EXECUTE v_new;
END $patch$;

COMMIT;