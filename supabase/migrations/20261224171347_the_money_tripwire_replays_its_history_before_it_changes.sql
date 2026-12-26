-- 20261224171347_the_money_tripwire_replays_its_history_before_it_changes.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_ca_money_tripwire_replay(timestamptz, integer, integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_money_tripwire_replay(timestamptz, integer, integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_money_tripwire_replay_gate(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_emergency_money_freeze_evidence()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_ca_emergency_money_freeze_evidence()', 'EXECUTE') AND (public.fn_ca_emergency_money_freeze_evidence() ->> 'ok')::boolean
--
-- WHAT THIS CHANGES, AND WHY:
--   On 2026-12-23 the money tripwire froze every chip for 43 minutes over a
--   2,355,159.70 chip top-up that was not a drain. The rule had been written
--   and merged without anyone asking what it would have said about the money
--   that really moves here, and once it tripped, working out that it was
--   harmless took most of the 43 minutes.
--
--   1. fn_ca_money_tripwire_replay runs the INSTALLED tripwire, dry, over the
--      ledger as it was: the eight busiest hours for chips leaving the house
--      in the last 30 days, and one 24-hour reading every fifth day. It says
--      what each would have raised and whether any would have frozen. It names
--      no account.
--   2. fn_ca_money_tripwire_replay_gate is the part that fits inside a
--      migration. It dry-runs the rule now, and at each moment of the last 30
--      days the alarm really tripped, and raises when that would have frozen
--      more often than the caller expects. Every later migration that replaces
--      fn_ca_money_tripwire must call it before COMMIT. It starts no moment
--      after two seconds, and says how many it did not read
--      (tests/the-money-tripwire-replays-its-history.law.test.ts).
--   3. fn_ca_emergency_money_freeze_evidence gives the owner the facts behind
--      a freeze: how much, over what line, by which route and category, to how
--      many accounts, and how much of it is a registered routine. It reads. It
--      never opens or clears a freeze; fn_ca_emergency_money_freeze_clear, with
--      its own owner, session, second factor and reason checks, still does.
--
-- WHY NOT THE WINDOW: three new functions, no table, no trigger, no lock on a
-- money table.
-- THE 30-DAY REPLAY NEVER RUNS INSIDE A MIGRATION. Measured on production
-- 2026-12-25, read-only: from a cold disk eight days of the ranking took 13.3
-- seconds and a single moment 2.2 to 6.2, against a 10-second statement and a
-- 12-second installer budget. Warm, the same work took under 5, which is how
-- the first version of this file came to run it in the probe. Whoever changes
-- the rule runs fn_ca_money_tripwire_replay() by itself, after the install.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire_replay(
  p_until timestamptz DEFAULT NULL, p_days integer DEFAULT 30, p_moments integer DEFAULT 8)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_until   timestamptz := coalesce(p_until, clock_timestamp());
  v_days    integer := least(greatest(coalesce(p_days, 30), 1), 45);
  v_n       integer := least(greatest(coalesce(p_moments, 8), 1), 48);
  v_at      timestamptz;
  v_res     jsonb;
  v_hits    jsonb := '[]'::jsonb;
  v_runs    integer := 0;
  v_freezes integer := 0;
  v_max     numeric := 0;
  v_max_all numeric := 0;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'fn_ca_money_tripwire_replay is service-only' USING ERRCODE = '42501';
  END IF;
  -- The tripwire skips a run while another holds this lock. Hold it here, so
  -- every moment below is really read; the five-minute run waits its turn.
  PERFORM pg_advisory_xact_lock(hashtext('ca-money-tripwire'));
  FOR v_at IN
    WITH bucket AS (
      SELECT date_bin('5 minutes', l.created_at, timestamptz '2000-01-01 00:00:00+00') AS b, sum(l.amount) AS a
        FROM public.chip_ledger l
       WHERE l.created_at >= v_until - make_interval(days => v_days) AND l.created_at < v_until
         AND l.from_type IN ('club_treasury', 'union_bank', 'union_wallet', 'club_wallet', 'system_mint',
                             'issuance_reserve', 'bbj_pool', 'insurance_bank', 'spin_reserve',
                             'credit_facility', 'leaderboard_round')
         AND l.to_type IN ('player_wallet', 'agent_wallet', 'promo_wallet')
       GROUP BY 1
    ), rolling AS (
      SELECT b, sum(a) OVER (ORDER BY b RANGE BETWEEN interval '55 minutes' PRECEDING AND CURRENT ROW) AS s FROM bucket
    ), busiest AS (
      -- One moment per clock hour, or eight readings of one burst would hide the rest.
      SELECT DISTINCT ON (date_trunc('hour', b)) b, s FROM rolling ORDER BY date_trunc('hour', b), s DESC, b
    ), moments AS (
      (SELECT least(b + interval '5 minutes', v_until) AS t FROM busiest ORDER BY s DESC, b LIMIT v_n)
      UNION
      SELECT g FROM generate_series(v_until - make_interval(days => v_days - 1), v_until, interval '5 days') g
    )
    SELECT t FROM moments ORDER BY t
  LOOP
    v_res := public.fn_ca_money_tripwire(v_at, true);
    -- Switched off, the alarm reads nothing. Say so: never report a clean replay.
    IF (v_res -> 'enabled') = 'false'::jsonb THEN
      RETURN jsonb_build_object('ok', false, 'refused_reason', 'alarm_off', 'until', v_until, 'days', v_days,
        'moments', 0, 'would_alert', 0, 'would_freeze', 0, 'hits', '[]'::jsonb);
    END IF;
    IF coalesce((v_res ->> 'dry_run')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'MONEY_TRIPWIRE_REPLAY_DID_NOT_RUN: % at %', v_res, v_at;
    END IF;
    v_runs := v_runs + 1;
    v_max := greatest(v_max, coalesce((v_res ->> 'outflow')::numeric, 0));
    v_max_all := greatest(v_max_all, coalesce((v_res ->> 'outflow_with_horse_funding')::numeric, 0));
    -- No subject: a replay result is read by people who need no account id.
    SELECT v_hits || coalesce(jsonb_agg(jsonb_build_object('at', v_at, 'signal', h ->> 'signal', 'tier', h ->> 'tier',
             'observed', h -> 'observed', 'threshold', h -> 'threshold',
             'top_category', h -> 'evidence' ->> 'top_category')), '[]'::jsonb),
           v_freezes + (count(*) FILTER (WHERE h ->> 'tier' = 'freeze'))::integer
      INTO v_hits, v_freezes
      FROM jsonb_array_elements(coalesce(v_res -> 'hits', '[]'::jsonb)) h;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'until', v_until, 'days', v_days, 'moments', v_runs,
    'would_alert', jsonb_array_length(v_hits) - v_freezes, 'would_freeze', v_freezes,
    'largest_outflow', v_max, 'largest_outflow_with_horse_funding', v_max_all, 'hits', v_hits);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire_replay_gate(p_expected_freezes integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- One moment read from a cold disk took up to 6.2 seconds on production, and
  -- a migration has 10: no moment starts after this, so two is the worst case.
  c_start_by constant interval := interval '2 seconds';
  v_t0      timestamptz := clock_timestamp();
  v_moments timestamptz[];
  v_at      timestamptz;
  v_res     jsonb;
  v_hits    jsonb := '[]'::jsonb;
  v_runs    integer := 0;
  v_freezes integer := 0;
  v_answer  jsonb;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'fn_ca_money_tripwire_replay_gate is service-only' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ca-money-tripwire'));
  -- This minute first, then every moment of the last 30 days at which the alarm
  -- really froze or alerted, the largest first. Never a scan of the ledger.
  SELECT array_agg(m.at ORDER BY m.k, m.peak DESC, m.at DESC) INTO v_moments
    FROM (SELECT v_t0 AS at, 0 AS k, 0::numeric AS peak
          UNION ALL
          SELECT coalesce(t.tripped_at, i.opened_at), CASE WHEN t.tripped_at IS NULL THEN 2 ELSE 1 END, i.peak
            FROM smarter_private.ca_money_tripwire_incidents i
            LEFT JOIN smarter_private.ca_money_tripwire_freeze_trips t ON t.incident_id = i.id
           WHERE i.signal = 'platform_outflow' AND i.opened_at >= v_t0 - interval '30 days' AND i.opened_at < v_t0) m;
  FOREACH v_at IN ARRAY v_moments LOOP
    EXIT WHEN v_runs > 0 AND clock_timestamp() - v_t0 > c_start_by;
    v_res := public.fn_ca_money_tripwire(v_at, true);
    IF (v_res -> 'enabled') = 'false'::jsonb THEN
      -- A schema-only copy has no ledger and no switched-on alarm: nothing to replay.
      -- Anywhere chips have moved, an alarm that is off proves nothing and is refused.
      IF EXISTS (SELECT 1 FROM public.chip_ledger) THEN
        RAISE EXCEPTION 'MONEY_TRIPWIRE_REPLAY_ALARM_OFF: the alarm is switched off, so no rule can be proven'
          USING ERRCODE = '55000';
      END IF;
      RETURN jsonb_build_object('ok', false, 'refused_reason', 'alarm_off', 'moments', 0, 'moments_not_read', 0,
        'would_alert', 0, 'would_freeze', 0, 'hits', '[]'::jsonb);
    END IF;
    IF coalesce((v_res ->> 'dry_run')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'MONEY_TRIPWIRE_REPLAY_DID_NOT_RUN: % at %', v_res, v_at;
    END IF;
    v_runs := v_runs + 1;
    SELECT v_hits || coalesce(jsonb_agg(jsonb_build_object('at', v_at, 'signal', h ->> 'signal', 'tier', h ->> 'tier',
             'observed', h -> 'observed', 'threshold', h -> 'threshold',
             'top_category', h -> 'evidence' ->> 'top_category')), '[]'::jsonb),
           v_freezes + (count(*) FILTER (WHERE h ->> 'tier' = 'freeze'))::integer
      INTO v_hits, v_freezes
      FROM jsonb_array_elements(coalesce(v_res -> 'hits', '[]'::jsonb)) h;
  END LOOP;
  v_answer := jsonb_build_object('ok', true, 'moments', v_runs, 'moments_not_read', cardinality(v_moments) - v_runs,
    'would_alert', jsonb_array_length(v_hits) - v_freezes, 'would_freeze', v_freezes, 'hits', v_hits);
  RAISE NOTICE 'money tripwire replay gate: %', v_answer;
  IF v_freezes > coalesce(p_expected_freezes, 0) THEN
    RAISE EXCEPTION 'MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE: this rule would have frozen every chip % time(s) in % moments, % expected: %',
      v_freezes, v_runs, coalesce(p_expected_freezes, 0), v_hits
      USING ERRCODE = '55000';
  END IF;
  RETURN v_answer;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_evidence()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row      public.ca_emergency_money_freeze%ROWTYPE;
  v_inc      smarter_private.ca_money_tripwire_incidents%ROWTYPE;
  v_routes   jsonb;
  v_cats     jsonb;
  v_total    numeric;
  v_known    numeric;
  v_names    jsonb;
  v_evidence jsonb;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF public.fn_ca_emergency_money_freeze_caller() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  SELECT * INTO v_row FROM public.ca_emergency_money_freeze f
   ORDER BY (f.cleared_at IS NULL) DESC, f.opened_at DESC LIMIT 1;
  IF FOUND THEN
    SELECT i.* INTO v_inc
      FROM smarter_private.ca_money_tripwire_freeze_trips t
      JOIN smarter_private.ca_money_tripwire_incidents i ON i.id = t.incident_id
     WHERE t.result ->> 'freeze_id' = v_row.id::text AND t.opened
     ORDER BY t.tripped_at DESC LIMIT 1;
    IF v_inc.id IS NOT NULL THEN
      v_routes := coalesce(v_inc.evidence -> 'by_route', '[]'::jsonb);
      SELECT coalesce(sum((r ->> 'total')::numeric), 0),
             coalesce(sum((r ->> 'total')::numeric) FILTER (WHERE x.category IS NOT NULL), 0),
             coalesce(jsonb_agg(DISTINCT x.category) FILTER (WHERE x.category IS NOT NULL), '[]'::jsonb)
        INTO v_total, v_known, v_names
        FROM jsonb_array_elements(v_routes) r
        LEFT JOIN smarter_private.ca_money_tripwire_excluded_categories x
          ON x.category = r ->> 'category' AND r ->> 'from_type' = 'club_treasury' AND r ->> 'to_type' = 'player_wallet'
             -- Evidence written before 20261225162755 does not say who was paid.
             AND coalesce((r ->> 'to_horses')::boolean, true);
      -- An incident from before 20261224035139 carries its routes and no top categories.
      SELECT coalesce(jsonb_agg(c ORDER BY (c ->> 'total')::numeric DESC), '[]'::jsonb) INTO v_cats
        FROM (SELECT jsonb_build_object('category', coalesce(r ->> 'category', 'unknown'), 'total', sum((r ->> 'total')::numeric)) AS c
                FROM jsonb_array_elements(v_routes) r GROUP BY r ->> 'category' ORDER BY sum((r ->> 'total')::numeric) DESC LIMIT 5) q;
      v_evidence := jsonb_build_object(
        'incident_id', v_inc.id, 'signal', v_inc.signal, 'last_seen_at', v_inc.last_seen_at, 'resolved_at', v_inc.resolved_at,
        'amount', v_inc.peak, 'threshold', v_inc.threshold,
        'window_minutes', v_inc.evidence -> 'window_minutes', 'movements', v_inc.evidence -> 'legs',
        'top_categories', v_cats, 'routes', v_routes,
        'recipients', (SELECT coalesce(sum((r ->> 'recipients')::bigint), 0) FROM jsonb_array_elements(v_routes) r),
        'known_routine', jsonb_build_object(
          'matches', v_total > 0 AND v_known >= 0.95 * v_total,
          'share_percent', CASE WHEN v_total > 0 THEN round(100 * v_known / v_total, 1) ELSE 0 END,
          'categories', v_names));
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true,
    'open', v_row.id IS NOT NULL AND v_row.cleared_at IS NULL,
    'freeze', CASE WHEN v_row.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', v_row.id, 'opened_at', v_row.opened_at, 'reason', v_row.reason,
      'automatic', v_inc.id IS NOT NULL, 'cleared_at', v_row.cleared_at, 'clear_reason', v_row.clear_reason) END,
    'evidence', v_evidence,
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'opened_at', f.opened_at, 'cleared_at', f.cleared_at,
                         'reason', f.reason, 'clear_reason', f.clear_reason) ORDER BY f.opened_at DESC), '[]'::jsonb)
                  FROM (SELECT * FROM public.ca_emergency_money_freeze ORDER BY opened_at DESC LIMIT 10) f));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire_replay(timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire_replay(timestamptz, integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire_replay_gate(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire_replay_gate(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_evidence() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_evidence() TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ca_money_tripwire_replay_gate(integer) IS
  'Called before COMMIT by every migration that replaces fn_ca_money_tripwire: refuses a rule that would freeze now, or at a moment of the last 30 days the alarm tripped. Bounded in time; fn_ca_money_tripwire_replay reads the whole 30 days.';

-- @probe-for: public.fn_ca_money_tripwire_replay
-- @probe-for: public.fn_ca_money_tripwire_replay_gate
-- @probe-for: public.fn_ca_emergency_money_freeze_evidence
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_money_tripwire_replay_gate(0);
  IF (v_res ->> 'ok')::boolean AND (v_res ->> 'moments')::integer < 1 THEN
    RAISE EXCEPTION 'the gate read no moment: %', v_res;
  END IF;
  IF v_res::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-' THEN
    RAISE EXCEPTION 'the gate names an account: %', v_res;
  END IF;
  -- One day in 1970: the function runs from end to end and reads no chips.
  v_res := public.fn_ca_money_tripwire_replay('1970-01-02 00:00:00+00', 1, 1);
  IF v_res::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-' THEN
    RAISE EXCEPTION 'the replay names an account: %', v_res;
  END IF;
  v_res := public.fn_ca_emergency_money_freeze_evidence();
  IF coalesce((v_res ->> 'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'freeze evidence probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
