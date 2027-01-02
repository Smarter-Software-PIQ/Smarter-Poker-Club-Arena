-- 20270102104934_the_new_club_page_checks_its_own_caller.sql
--
-- THE NEW CLUB PAGE CHECKS ITS OWN CALLER (2027-01-02).
--
-- SEEN. Telemetry Exposure went red at 5:31 PM Chicago on January 1 and kept the hourly audit red
-- overnight: fn_ca_new_club_progress can be run by a signed-in browser and, as far as the scanner
-- could tell, never asks who is calling.
--
-- NOTHING WAS EXPOSED. Its first line has always refused everybody but the platform owner, through
-- smarter_private.ca_caller_is_platform_owner, which asks auth.uid(). The scanner follows helpers in
-- public only, so it could not see that.
--
-- WHAT CHANGES. The function asks auth.uid() itself as well. Everybody who was refused still is, with
-- the same answer, and the owner reads the same figures. The scanner is not loosened and no exception
-- is recorded.
--
-- @replaces-md5: public.fn_ca_new_club_progress(integer)=335a7d395ed4ed3cf0546062e71898af
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) = '93d095d0b487e4539703718da2c839f8'
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.fn_ca_browser_reachable_telemetry() t WHERE t.proname = 'fn_ca_new_club_progress')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) IS DISTINCT FROM '335a7d395ed4ed3cf0546062e71898af' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_ca_new_club_progress(integer)';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_new_club_progress(p_weeks integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_weeks integer := LEAST(GREATEST(COALESCE(p_weeks, 12), 1), 52);
  v_from timestamptz;
  v_answer jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT smarter_private.ca_caller_is_platform_owner() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_owner');
  END IF;
  v_from := (date_trunc('week', now() AT TIME ZONE 'America/Chicago') - make_interval(weeks => v_weeks - 1))
            AT TIME ZONE 'America/Chicago';
  WITH fresh AS MATERIALIZED (
    SELECT c.id, c.name, c.owner_id, c.union_id, c.created_at, c.lifecycle_status = 'active' AS open,
           date_trunc('week', c.created_at AT TIME ZONE 'America/Chicago')::date AS week,
           CASE WHEN c.union_id IS NULL THEN 'standalone' ELSE 'union' END AS kind
      FROM public.clubs c
     WHERE c.created_at >= v_from AND c.asset = 'chips'
       AND NOT COALESCE(c.is_union, false) AND NOT COALESCE(c.is_platform, false)
       AND NOT smarter_private.ca_is_test_club(c.id)
  ), reached AS (
    SELECT f.*, g.played, g.second_week,
           EXISTS (SELECT 1 FROM public.club_members m
                    WHERE m.club_id = f.id AND m.user_id <> f.owner_id
                      AND COALESCE(m.status, 'active') <> 'pending'
                      -- A Horse the club's bank lent itself did not join.
                      AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                                       WHERE v.club_id = f.id AND v.horse_id = m.user_id)
                      AND NOT EXISTS (SELECT 1 FROM public.unions u
                                       WHERE u.id = f.union_id AND u.owner_id = m.user_id)) AS joined
      FROM fresh f
      CROSS JOIN LATERAL (
        SELECT COALESCE(bool_or(true), false) AS played,
               COALESCE(bool_or(d.played_on >= (f.created_at AT TIME ZONE 'UTC')::date + 7
                            AND d.played_on < (f.created_at AT TIME ZONE 'UTC')::date + 14), false) AS second_week
          FROM public.member_record_daily_facts d
         WHERE d.club_id = f.id AND d.user_id <> f.owner_id AND d.hands > 0
           AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                                       WHERE v.club_id = f.id AND v.horse_id = d.user_id)) g
  ), placed AS (
    SELECT r.*,
           CASE WHEN r.second_week THEN 4 WHEN r.played THEN 3 WHEN r.joined THEN 2 ELSE 1 END AS step,
           NOT r.second_week AND r.open AND now() < r.created_at + interval '14 days' AS waiting
      FROM reached r
  )
  SELECT jsonb_build_object(
    'ok', true, 'read_at', now(), 'weeks_shown', v_weeks,
    'weeks', COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.week DESC, w.kind) FROM (
      SELECT p.week, p.kind, count(*) AS created,
             count(*) FILTER (WHERE p.step >= 2) AS joined,
             count(*) FILTER (WHERE p.step >= 3) AS played,
             count(*) FILTER (WHERE p.step >= 4) AS second_week,
             count(*) FILTER (WHERE p.waiting) AS second_week_waiting
        FROM placed p GROUP BY p.week, p.kind) w), '[]'::jsonb),
    'clubs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'kind', p.kind, 'created_at', p.created_at,
        'open', p.open, 'step', p.step, 'waiting', p.waiting) ORDER BY p.created_at DESC)
      FROM placed p), '[]'::jsonb))
  INTO v_answer;
  RETURN v_answer;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_new_club_progress(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_new_club_progress(integer) TO authenticated;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) IS DISTINCT FROM '93d095d0b487e4539703718da2c839f8' THEN
    RAISE EXCEPTION 'not installed as this file writes it: public.fn_ca_new_club_progress(integer)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.fn_ca_browser_reachable_telemetry() t WHERE t.proname = 'fn_ca_new_club_progress') THEN
    RAISE EXCEPTION 'the scanner still cannot see who it asks';
  END IF;
END
$post$;

-- @probe-for: public.fn_ca_new_club_progress
DO $probe$
DECLARE v_owner uuid;
BEGIN
  IF public.fn_ca_new_club_progress(12) ->> 'reason' IS DISTINCT FROM 'not_owner' THEN
    RAISE EXCEPTION 'a signed-out caller was answered';
  END IF;
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.user_id IS NOT NULL LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    IF (public.fn_ca_new_club_progress(12) ->> 'ok')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'the owner was refused';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
