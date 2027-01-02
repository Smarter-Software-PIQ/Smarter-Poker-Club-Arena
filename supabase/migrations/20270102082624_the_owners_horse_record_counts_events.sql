-- The owner's record of his borrowed Horses counts events as it counts cash tables (owner order, Dan, 2027-01-02).
--
-- WHY. fn_club_horse_record (20270102063633) was written when a Horse only sat at cash tables. Since 20270102073255 a visit
-- may be for an event, and a Horse is expected there one look before anything is lent. A Horse that was expected and never
-- entered was counted as a visit that cost nothing, and the fees of the events Horses filled were missing beside the rake of
-- the hands they filled, so an owner read a loss and not what it had brought.
-- WHAT. A visit counts once something was lent for it, closed or still out. Beside the result, never in it, the fees of each
-- finished event a borrowed Horse played in are added to the rake, on the day the event ended; a refunded event has none.
-- Who may read it, the chips, the days and the weeks are as they were. Nothing is written by it.
-- @club-horses-db
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @replaces-md5: public.fn_club_horse_record(uuid,integer)=43d400fb6673bcff28438509ffdfd4c5
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horse_record(uuid,integer)'::regprocedure)) = '775182d7d11229535f5bd232ba69bd70'
-- @live-proof: has_function_privilege('authenticated','public.fn_club_horse_record(uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_club_horse_record(uuid,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_horse_record(uuid,integer)'::regprocedure)) IS DISTINCT FROM '43d400fb6673bcff28438509ffdfd4c5' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_club_horse_record(uuid,integer)';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION public.fn_club_horse_record(p_club_id uuid, p_days integer DEFAULT 56)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_zone constant text := 'America/Los_Angeles';
  v_today date := (now() AT TIME ZONE c_zone)::date;
  v_weeks integer := least(8, greatest(1, ceil(coalesce(p_days, 56) / 7.0)::integer));
  v_from date := date_trunc('week', v_today)::date - 7 * (v_weeks - 1);
  v_start timestamptz := v_from::timestamp AT TIME ZONE c_zone;
  v_answer jsonb;
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can See This');
  END IF;
  WITH gone AS (
    SELECT (v.closed_at AT TIME ZONE c_zone)::date AS day, 1 AS visits, v.lent, v.returned + v.late_returned AS returned, 0::numeric AS rake
      FROM smarter_private.club_horse_visits v
     WHERE v.club_id = p_club_id AND v.status = 'closed' AND v.closed_at >= v_start AND v.lent > 0
  ), dealt AS (
    -- The hands a borrowed Horse was dealt into during its visit, each once. A hand settles a moment after it is dealt.
    SELECT DISTINCT s.rake_record_id FROM smarter_private.club_horse_visits v
      JOIN public.accounting_cash_rake_sources s ON s.club_id = v.club_id AND s.player_id = v.horse_id
       AND s.earned_at >= greatest(v.opened_at, v_start) AND s.earned_at <= coalesce(v.closed_at, now()) + interval '5 minutes'
     WHERE v.club_id = p_club_id AND (v.status = 'open' OR v.closed_at >= v_start)
  ), raked AS (
    SELECT (s.earned_at AT TIME ZONE c_zone)::date AS day, 0 AS visits, 0::numeric AS lent, 0::numeric AS returned, s.rake_credit AS rake
      FROM dealt d JOIN public.accounting_cash_rake_sources s ON s.rake_record_id = d.rake_record_id AND s.club_id = p_club_id
  ), played AS (
    -- The fees of the events a borrowed Horse played in, everybody's entry, on the day the event ended.
    SELECT (t.ended_at AT TIME ZONE c_zone)::date AS day, 0 AS visits, 0::numeric AS lent, 0::numeric AS returned, coalesce(t.total_rake, 0) AS rake
      FROM public.tournaments t
     WHERE t.club_id = p_club_id AND upper(t.status) = 'COMPLETED' AND t.ended_at >= v_start
       AND t.id IN (SELECT v.tournament_id FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club_id AND v.tournament_id IS NOT NULL AND v.lent > 0)
  ), facts AS (
    SELECT * FROM gone UNION ALL SELECT * FROM raked UNION ALL SELECT * FROM played
  ), days AS (
    SELECT f.day, sum(f.visits) AS visits, sum(f.lent) AS lent, sum(f.returned) AS returned, sum(f.rake) AS rake FROM facts f GROUP BY f.day
  ), weeks AS (
    SELECT w.start, coalesce(sum(d.visits), 0) AS visits, coalesce(sum(d.lent), 0) AS lent, coalesce(sum(d.returned), 0) AS returned,
           coalesce(sum(d.rake), 0) AS rake
      FROM (SELECT v_from + 7 * g AS start FROM generate_series(0, v_weeks - 1) g) w
      LEFT JOIN days d ON d.day >= w.start AND d.day < w.start + 7
     GROUP BY w.start
  )
  SELECT jsonb_build_object(
    'success', true, 'club_id', p_club_id, 'timezone', c_zone, 'from', v_from, 'to', v_today,
    'totals', (SELECT jsonb_build_object('visits', sum(w.visits), 'lent', sum(w.lent), 'returned', sum(w.returned),
                 'result', sum(w.returned - w.lent), 'rake', sum(w.rake)) FROM weeks w),
    'still_out', (SELECT jsonb_build_object('visits', count(*), 'lent', coalesce(sum(v.lent), 0))
                    FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club_id AND v.status = 'open' AND v.lent > 0),
    'days', coalesce((SELECT jsonb_agg(jsonb_build_object('day', d.day, 'visits', d.visits, 'lent', d.lent, 'returned', d.returned,
                 'result', d.returned - d.lent, 'rake', d.rake) ORDER BY d.day DESC) FROM days d), '[]'::jsonb),
    'weeks', (SELECT jsonb_agg(jsonb_build_object('week_start', w.start, 'week_end', w.start + 6, 'visits', w.visits, 'lent', w.lent,
                 'returned', w.returned, 'result', w.returned - w.lent, 'rake', w.rake) ORDER BY w.start DESC) FROM weeks w))
    INTO v_answer;
  RETURN v_answer;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_horse_record(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horse_record(uuid, integer) TO authenticated, service_role;

-- Runs once before this commits and writes nothing. Whole events and their record run on production's own schema in
-- scripts/ci/test-borrowed-horses-in-events-on-production-schema.py.
-- @probe-for: public.fn_club_horse_record
DO $probe$
DECLARE v_answer jsonb; v_club uuid; v_owner uuid;
BEGIN
  IF public.fn_club_horse_record(gen_random_uuid()) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger read a record'; END IF;
  -- Read as its owner, where a club has a setting: nothing is written.
  SELECT s.club_id, c.owner_id INTO v_club, v_owner FROM smarter_private.club_horse_settings s JOIN public.clubs c ON c.id = s.club_id LIMIT 1;
  IF v_club IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    v_answer := public.fn_club_horse_record(v_club);
    IF jsonb_array_length(v_answer -> 'weeks') IS DISTINCT FROM 8 THEN RAISE EXCEPTION 'the record has no eight weeks: %', v_answer; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
