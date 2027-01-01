-- 20270101163047_the_owner_sees_where_new_clubs_stall.sql
--
-- THE OWNER SEES WHERE NEW CLUBS STALL (2027-01-01).
--
-- How many new clubs reached each step: created, first other player joined, first
-- game played, still active in the second week. By the week the club was created
-- (Monday, Chicago time), standalone and union clubs apart, test clubs left out,
-- with the name of every club and the step it is at.
--
-- FROM ROWS THAT EXIST. Joined: club_members, anybody but the owner, not one still
-- waiting for approval, and not the union's owner whom the union rule puts in.
-- Played: member_record_daily_facts, hands dealt to somebody but the owner, cash and
-- tournaments, which is kept when the hands themselves are pruned. Its days are
-- UTC, so the second week is days 7 to 13 after the UTC day the club opened. Each
-- step counts the clubs that reached it or a later one. Horses count as players.
--
-- NOT DUE. A club's second week is waiting until fourteen days after it opened.
-- A club that closed before then is no longer waiting.
--
-- WHO. Only the platform owner: the 'god' account that clears a money freeze, or an
-- active platform entry in ca_incident_recipients, which is how every owner notice
-- finds him. Staff with the admin role are refused. Read only. No new index, table
-- or event.
--
-- @standalone-clubs: nothing differs for a club; the platform owner's count prints standalone and union clubs in two lists and leaves the union's own owner out of who joined.
-- @replaces-md5: smarter_private.ca_caller_is_platform_owner()=none
-- @replaces-md5: public.fn_ca_new_club_progress(integer)=none
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_ca_new_club_progress(integer)', 'EXECUTE')
-- @live-proof: public.fn_ca_new_club_progress(1) ->> 'reason' = 'not_owner'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.ca_caller_is_platform_owner()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'god')
          OR EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                      WHERE r.scope = 'platform' AND r.active AND r.user_id = auth.uid()));
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_caller_is_platform_owner() FROM PUBLIC, anon, authenticated;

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
  IF NOT smarter_private.ca_caller_is_platform_owner() THEN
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
                      AND NOT EXISTS (SELECT 1 FROM public.unions u
                                       WHERE u.id = f.union_id AND u.owner_id = m.user_id)) AS joined
      FROM fresh f
      CROSS JOIN LATERAL (
        SELECT COALESCE(bool_or(true), false) AS played,
               COALESCE(bool_or(d.played_on >= (f.created_at AT TIME ZONE 'UTC')::date + 7
                            AND d.played_on < (f.created_at AT TIME ZONE 'UTC')::date + 14), false) AS second_week
          FROM public.member_record_daily_facts d
         WHERE d.club_id = f.id AND d.user_id <> f.owner_id AND d.hands > 0) g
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

-- @probe-for: smarter_private.ca_caller_is_platform_owner
-- @probe-for: public.fn_ca_new_club_progress
DO $probe$
DECLARE v_owner uuid; v_answer jsonb;
BEGIN
  IF public.fn_ca_new_club_progress(12) ->> 'reason' IS DISTINCT FROM 'not_owner' THEN
    RAISE EXCEPTION 'a signed-out caller was answered';
  END IF;
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.user_id IS NOT NULL LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    v_answer := public.fn_ca_new_club_progress(12);
    IF (v_answer ->> 'ok')::boolean IS NOT TRUE
       OR (SELECT COALESCE(sum((w ->> 'created')::bigint), 0) FROM jsonb_array_elements(v_answer -> 'weeks') w)
          <> jsonb_array_length(v_answer -> 'clubs') THEN
      RAISE EXCEPTION 'the counts and the names differ: %', v_answer;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
