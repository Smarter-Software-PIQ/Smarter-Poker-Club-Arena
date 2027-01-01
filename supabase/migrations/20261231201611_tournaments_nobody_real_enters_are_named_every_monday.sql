-- TOURNAMENTS NOBODY REAL ENTERS ARE NAMED EVERY MONDAY (TOURNAMENT_SCORECARD_20261231).
--
-- Owner, 2026-12-31 13:36 Chicago, after a 14 day audit of which Midway
-- tournaments real players enter: "go ahead and do all of these suggestions".
-- One of them: a weekly scorecard of real players per event, with any event
-- that draws none two weeks running flagged for replacement, so the audit is a
-- standing reading and not a one-off.
--
-- The audit found the 100 Chip Mystery Bounty with 5 real entries in 13 nights,
-- the 40 Chip Bounty Freezeout with 4 in 14, and 85% of satellites with no real
-- player, and nothing had said so. The calendar had been running that way for
-- weeks.
--
--   1. smarter_private.tournament_series_real_entries(first, last) reads, for
--      each active Midway Union series, its completed events in the window:
--      how many ran, how many a real player entered, the real entries (rebuys
--      included) and the real players. A real player is an account that is not
--      a Horse and not a certification, fixture or probe account. Horses are
--      counted as players everywhere else (CLAUDE.md 10.5); this reads only
--      which events people choose, and pays, refunds or ranks nobody.
--   2. public.fn_sp_digest_tournament_scorecard(day) answers on a Monday only.
--      When a series at least 14 days old ran twice or more in the 14 days
--      before and no real player entered it, it returns ONE line naming those
--      series, with every series' figures in its detail. Otherwise, and on
--      every other day, nothing.
--   3. public.fn_sp_digest_attention adds that line to Needs Your Attention.
--
-- Read-only. No chip, seat, roster, schedule or tournament row is written, and
-- nothing here pages anyone or changes a schedule.
-- periodic-work: none added.
-- @standalone-clubs: this is the platform owner's weekly reading of the house calendar he runs himself, sent to his own daily email; a standalone club's owner reads his own events on his club's tournament pages, and the platform owner is not sent reports about another owner's club (owner, 2026-12-31)
--
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=2988ba4a8c7b78b76111d3fd45138dd5
-- @live-proof: strpos(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure), 'a := a || public.fn_sp_digest_tournament_scorecard(p_day);') > 0
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = '7510b15dcbf3741e80d881dba3890669'
-- @live-proof: public.fn_sp_digest_tournament_scorecard('2026-12-30'::date) = '[]'::jsonb
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_sp_digest_tournament_scorecard(date)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_sp_digest_tournament_scorecard(date)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) IS DISTINCT FROM '2988ba4a8c7b78b76111d3fd45138dd5' THEN
    RAISE EXCEPTION 'TOURNAMENT_SCORECARD_20261231: fn_sp_digest_attention pre-image drift';
  END IF;
END
$pre$;

CREATE FUNCTION smarter_private.tournament_series_real_entries(p_first timestamptz, p_last timestamptz)
RETURNS TABLE(schedule_id uuid, name text, created_at timestamptz, runs integer, runs_with_real integer,
              real_entries integer, real_players integer)
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  WITH series AS (
    SELECT s.id, s.name, s.created_at
      FROM public.tournament_schedules s
     WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid AND s.active
  ), ev AS (
    SELECT t.id, t.schedule_id
      FROM public.tournaments t JOIN series s ON s.id = t.schedule_id
     WHERE t.status = 'COMPLETED' AND t.start_time >= p_first AND t.start_time < p_last
  ), people AS MATERIALIZED (
    SELECT p.id
      FROM public.profiles p
     WHERE NOT coalesce(p.is_horse, false)
       AND NOT EXISTS (SELECT FROM auth.users a WHERE a.id = p.id
             AND lower(a.email) ~ '(@probe\.smarter\.poker|@example\.(com|org|net)|\.(test|invalid|example))$')
  ), re AS (
    SELECT e.schedule_id, tp.tournament_id, tp.user_id, 1 + coalesce(tp.rebuys, 0) AS entries
      FROM ev e
      JOIN public.tournament_players tp ON tp.tournament_id = e.id
      JOIN people p ON p.id = tp.user_id
  )
  SELECT s.id, s.name, s.created_at,
         (SELECT count(*) FROM ev e WHERE e.schedule_id = s.id)::integer,
         (SELECT count(DISTINCT r.tournament_id) FROM re r WHERE r.schedule_id = s.id)::integer,
         (SELECT coalesce(sum(r.entries), 0) FROM re r WHERE r.schedule_id = s.id)::integer,
         (SELECT count(DISTINCT r.user_id) FROM re r WHERE r.schedule_id = s.id)::integer
    FROM series s
$fn$;

-- Monday only: the fourteen Chicago days that ended on Sunday.
CREATE FUNCTION public.fn_sp_digest_tournament_scorecard(p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  WITH monday AS (
    SELECT p_day WHERE extract(isodow FROM p_day) = 1
  ), rows AS (
    SELECT r.*
      FROM monday m
      CROSS JOIN LATERAL smarter_private.tournament_series_real_entries(
        (m.p_day - 14)::timestamp AT TIME ZONE 'America/Chicago',
        m.p_day::timestamp AT TIME ZONE 'America/Chicago') r
  ), empty AS (
    SELECT r.name FROM rows r
     WHERE r.runs >= 2 AND r.runs_with_real = 0
       AND r.created_at <= (p_day - 14)::timestamp AT TIME ZONE 'America/Chicago'
  )
  SELECT CASE WHEN (SELECT count(*) FROM empty) = 0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
    'rule', 'tournaments_nobody_enters', 'severity', 'warning', 'dispatch', false,
    'title', format('No real player entered %s tournament series in 14 days: %s',
                    (SELECT count(*) FROM empty),
                    (SELECT string_agg(DISTINCT e.name, ', ' ORDER BY e.name) FROM empty e)),
    'detail', jsonb_build_object('window_days', 14, 'series', (
       SELECT jsonb_agg(jsonb_build_object('name', r.name, 'runs', r.runs, 'runs_with_real', r.runs_with_real,
                'real_entries', r.real_entries, 'real_players', r.real_players)
              ORDER BY r.real_entries DESC, r.name) FROM rows r)))) END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.tournament_series_real_entries(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_sp_digest_tournament_scorecard(date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_tournament_scorecard(date) TO service_role;

DO $patch$
DECLARE def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  anchor constant text := E'  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.\n';
BEGIN
  IF (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'TOURNAMENT_SCORECARD_20261231: the place to add the scorecard is not there once';
  END IF;
  -- The lines added before this one, and the rule for stuck horses, are kept as they stand.
  IF position('fn_sp_digest_safety_net_counters' IN def) = 0 OR position('fn_sp_digest_reward_claims' IN def) = 0
     OR position('max_degraded_run' IN def) = 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_SCORECARD_20261231: the daily email lost a line it had';
  END IF;
  EXECUTE replace(def, anchor, $new$  -- TOURNAMENT_SCORECARD_20261231 (owner order 2026-12-31). On the Monday email
  -- only: the tournament series no real player entered in 14 days. One line.
  BEGIN
    a := a || public.fn_sp_digest_tournament_scorecard(p_day);
  EXCEPTION WHEN OTHERS THEN
    a := a || jsonb_build_object('rule','tournament_scorecard_unknown','severity','warning','dispatch',false,
      'title','The weekly tournament scorecard could not be read', 'detail', jsonb_build_object('sqlstate', SQLSTATE));
  END;

$new$ || anchor);
END $patch$;

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', v.name, '%', 'product_health', 'warning', false, false,
       'fn_sp_digest_attention: the weekly tournament scorecard (20261231)'
  FROM (VALUES ('DailyDigest.tournaments_nobody_enters'), ('DailyDigest.tournament_scorecard_unknown')) v(name)
 WHERE NOT EXISTS (SELECT FROM smarter_private.reliability_alert_classes c
        WHERE c.source_pattern = '%' AND c.alertname_pattern = v.name AND c.severity_pattern = '%');

-- @probe-for: smarter_private.tournament_series_real_entries
-- @probe-for: public.fn_sp_digest_tournament_scorecard
-- @probe-exempt: public.fn_sp_digest_attention builds the whole daily email section from a day's metrics; the probe below exercises the one function it now also calls
DO $probe$
DECLARE res jsonb;
BEGIN
  -- A Wednesday says nothing; a Monday long before the platform has no series old enough.
  IF public.fn_sp_digest_tournament_scorecard('2026-12-30'::date) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'probe_scorecard_spoke_on_a_wednesday';
  END IF;
  IF public.fn_sp_digest_tournament_scorecard('2020-01-06'::date) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'probe_scorecard_named_a_series_before_any_existed';
  END IF;
  PERFORM * FROM smarter_private.tournament_series_real_entries(now() - interval '1 day', now());
  res := public.fn_sp_digest_attention('2020-01-06'::date, '{}'::jsonb);
  IF jsonb_typeof(res) IS DISTINCT FROM 'array' OR res::text LIKE '%tournament_scorecard%' OR res::text LIKE '%tournaments_nobody_enters%' THEN
    RAISE EXCEPTION 'probe_daily_email_rules_changed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
