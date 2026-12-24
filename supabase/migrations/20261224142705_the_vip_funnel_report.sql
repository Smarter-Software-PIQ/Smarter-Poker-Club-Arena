-- 20261224142705_the_vip_funnel_report.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- The caller is the World Hub staff console (Smarter-Poker/Smarter-Poker-World-Hub,
-- pages/api/horses/vip-funnel.js). The function is installed from here because both
-- products share this database and this repository's installer rehearses, installs and
-- proves a migration by itself. The World Hub proves the arithmetic on PostgreSQL in
-- __tests__/vip-funnel-postgres.test.mjs against the same function text.
--
-- WHY:
--   Nothing answered "of the players who sat down in a given week, how many
--   started a free week, used it, saw the $1 offer, paid it and renewed". The
--   approved VIP plan judges the free week by one number (5 percent of finished
--   trials paying $1 within 30 days), and that number could not be read.
--
-- HOW (high level):
--   - One read-only function for the World Hub staff console. It writes
--     nothing, locks nothing and returns counts only: no name, no id.
--   - Real people only: smarter_private.sp_real_humans, the list the signup,
--     retention and digest reports already use.
--   - Week: Monday to Sunday in Chicago, by the player's first recorded seat.
--     The free week starts at that seat, so vip_trials.started_at is used when
--     there is one. Older players: the earliest of the chair, the cash session
--     and the seated tournament entry (a chair row is reused by the next
--     player, so no single table holds it).
--   - NULL MEANS NOT MEASURED YET, never zero: no free week table or no free
--     week yet; no recorded offer view yet; no first $1 month has ended yet;
--     no failed diamond checkout carries a reason yet.
--   - public.vip_trials belongs to Club Arena migration 20261223065216 and may
--     be installed before or after this file, so it is looked up at run time.
--
-- LOCKS: none on an existing table. MONEY: none is read or written.
-- @live-proof: (SELECT to_regprocedure('public.fn_vip_funnel_report()') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_vip_funnel_report()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_vip_funnel_report()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_vip_funnel_report()', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';

-- 1. PRE-FLIGHT ASSERTIONS ------------------------------------------------
DO $pre$
BEGIN
  IF to_regprocedure('public.fn_vip_funnel_report()') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: fn_vip_funnel_report already exists';
  END IF;
  IF to_regclass('smarter_private.sp_real_humans') IS NULL
     OR to_regclass('public.vip_signup_promo_awards') IS NULL
     OR to_regclass('public.vip_renewal_promo_awards') IS NULL
     OR to_regclass('public.vip_paid_invoice_terms') IS NULL
     OR to_regclass('public.vip_subscriptions') IS NULL
     OR to_regclass('public.vip_feature_usage_monthly') IS NULL
     OR to_regclass('public.marketplace_funnel_events') IS NULL
     OR to_regclass('public.diamond_purchases') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: a table the VIP funnel reads is missing';
  END IF;
END $pre$;

-- 2. THE REPORT -----------------------------------------------------------
CREATE FUNCTION public.fn_vip_funnel_report()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_trials jsonb := '[]'::jsonb;
  v_report jsonb;
BEGIN
  IF to_regclass('public.vip_trials') IS NOT NULL THEN
    EXECUTE 'SELECT COALESCE(jsonb_agg(jsonb_build_object(
               ''user_id'', t.user_id, ''started_at'', t.started_at, ''ends_at'', t.ends_at)), ''[]''::jsonb)
               FROM public.vip_trials t' INTO v_trials;
  END IF;

  -- @report-query-start
  WITH humans AS MATERIALIZED (
    SELECT h.id FROM smarter_private.sp_real_humans h
  ),
  trial AS MATERIALIZED (
    SELECT t.user_id, t.started_at, t.ends_at
      FROM jsonb_to_recordset(v_trials) AS t(user_id uuid, started_at timestamptz, ends_at timestamptz)
      JOIN humans h ON h.id = t.user_id
  ),
  -- The free week has a count of its own ('trial'), and throws are kept by time.
  trial_used AS (
    SELECT t.user_id FROM trial t
     WHERE EXISTS (SELECT 1 FROM public.vip_feature_usage_monthly u
                    WHERE u.user_id = t.user_id AND u.month = 'trial' AND u.usage_count > 0)
        OR EXISTS (SELECT 1 FROM public.throw_usage w
                    WHERE w.user_id = t.user_id AND w.created_at >= t.started_at AND w.created_at < t.ends_at)
  ),
  seen AS MATERIALIZED (
    SELECT (e.properties ->> 'player')::uuid AS user_id, min(e.created_at) AS first_at
      FROM public.marketplace_funnel_events e
      JOIN humans h ON h.id::text = e.properties ->> 'player'
     WHERE e.event_name = 'store_vip_offer_seen'
     GROUP BY 1
  ),
  paid AS MATERIALIZED (
    SELECT a.user_id, a.paid_at, a.reversed_at IS NOT NULL AS reversed,
           COALESCE((SELECT min(p.period_end) FROM public.vip_paid_invoice_terms p
                      WHERE p.stripe_invoice_id = a.stripe_invoice_id),
                    a.paid_at + interval '1 month') AS first_month_ends_at
      FROM public.vip_signup_promo_awards a
      JOIN humans h ON h.id = a.user_id
     WHERE a.amount_paid_cents = 100
  ),
  member AS MATERIALIZED (
    SELECT p.user_id, p.paid_at,
           p.first_month_ends_at <= now() AS due,
           EXISTS (SELECT 1 FROM public.vip_renewal_promo_awards r
                    WHERE r.user_id = p.user_id AND r.amount_paid_cents IN (1999, 2000)
                      AND r.reversed_at IS NULL) AS renewed,
           -- Chosen by the member: still running to its end, or ended after they
           -- asked. A subscription Stripe closed for non-payment is not a choice.
           COALESCE(s.cancel_at_period_end, false)
             OR (s.status = 'canceled'
                 AND (s.cancel_reason IS NOT NULL OR s.canceled_at < p.first_month_ends_at)) AS cancelled,
           s.status,
           CASE WHEN s.cancel_reason IS NULL OR s.cancel_reason IN ('', 'unspecified') THEN 'unspecified'
                WHEN s.cancel_reason IN ('not_using', 'too_expensive', 'found_alternative',
                                         'missing_features', 'technical_issues') THEN s.cancel_reason
                ELSE 'other' END AS cancel_reason
      FROM paid p
      LEFT JOIN public.vip_subscriptions s ON s.user_id = p.user_id
     WHERE NOT p.reversed
  ),
  checkout AS MATERIALIZED (
    SELECT d.user_id,
           CASE WHEN d.status IN ('completed', 'refunded') THEN 'completed'
                WHEN d.status = 'pending' THEN 'open'
                ELSE COALESCE(CASE WHEN d.metadata -> 'failure' ->> 'category'
                                        IN ('abandoned', 'declined', 'our_error')
                                   THEN d.metadata -> 'failure' ->> 'category' END, 'unrecorded') END AS outcome
      FROM public.diamond_purchases d
      JOIN humans h ON h.id = d.user_id
  ),
  measured AS (
    SELECT EXISTS (SELECT 1 FROM trial) AS trial,
           EXISTS (SELECT 1 FROM seen) AS seen,
           EXISTS (SELECT 1 FROM member m WHERE m.due OR m.renewed) AS renewal,
           EXISTS (SELECT 1 FROM checkout c WHERE c.outcome IN ('abandoned', 'declined', 'our_error')) AS reasons
  ),
  person AS MATERIALIZED (
    SELECT x.user_id FROM (
      SELECT t.user_id FROM trial t UNION SELECT s.user_id FROM seen s
      UNION SELECT p.user_id FROM paid p UNION SELECT c.user_id FROM checkout c) x
  ),
  -- OFFSET 0 keeps each read on the player's own index. Without it the planner
  -- walks tournament_players by date looking for one player and times out.
  cohort AS MATERIALIZED (
    SELECT p.user_id,
           date_trunc('week', COALESCE(t.started_at, LEAST(seat.at, cash.at, event.at))
                              AT TIME ZONE 'America/Chicago')::date AS week
      FROM person p
      LEFT JOIN trial t ON t.user_id = p.user_id
      LEFT JOIN LATERAL (SELECT min(x.joined_at) AS at FROM (
        SELECT s.joined_at FROM public.table_seats s WHERE s.user_id = p.user_id OFFSET 0) x) seat ON true
      LEFT JOIN LATERAL (SELECT min(x.opened_at) AS at FROM (
        SELECT c.opened_at FROM public.cash_player_session c WHERE c.player_id = p.user_id OFFSET 0) x) cash ON true
      LEFT JOIN LATERAL (SELECT min(x.registered_at) AS at FROM (
        SELECT e.registered_at FROM public.tournament_players e
         WHERE e.user_id = p.user_id AND e.table_id IS NOT NULL OFFSET 0) x) event ON true
  ),
  fact AS (
    SELECT c.week,
           (t.user_id IS NOT NULL)::int AS trial_started,
           (u.user_id IS NOT NULL)::int AS used_feature,
           (s.user_id IS NOT NULL)::int AS saw_offer,
           (m.user_id IS NOT NULL)::int AS paid_intro,
           COALESCE(m.due, false)::int AS renewal_due,
           COALESCE(m.renewed, false)::int AS renewed,
           COALESCE(m.due AND NOT m.cancelled
                    AND m.status IN ('past_due', 'unpaid', 'canceled', 'incomplete_expired'), false)::int AS renewal_failed,
           COALESCE(m.cancelled, false)::int AS cancelled,
           CASE WHEN m.cancelled THEN m.cancel_reason END AS cancel_reason,
           d.*
      FROM cohort c
      LEFT JOIN trial t ON t.user_id = c.user_id
      LEFT JOIN trial_used u ON u.user_id = c.user_id
      LEFT JOIN seen s ON s.user_id = c.user_id
      LEFT JOIN member m ON m.user_id = c.user_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS opened,
               count(*) FILTER (WHERE k.outcome = 'completed')::int AS completed,
               count(*) FILTER (WHERE k.outcome = 'abandoned')::int AS abandoned,
               count(*) FILTER (WHERE k.outcome = 'declined')::int AS declined,
               count(*) FILTER (WHERE k.outcome = 'our_error')::int AS our_error,
               count(*) FILTER (WHERE k.outcome = 'unrecorded')::int AS unrecorded,
               count(*) FILTER (WHERE k.outcome = 'open')::int AS still_open
          FROM checkout k WHERE k.user_id = c.user_id) d
  ),
  line AS (
    SELECT GROUPING(f.week) = 1 AS is_total, f.week,
           jsonb_build_object(
             'week', f.week,
             'trial_started', CASE WHEN g.trial THEN sum(f.trial_started) END,
             'used_feature', CASE WHEN g.trial THEN sum(f.used_feature) END,
             'saw_offer', CASE WHEN g.seen THEN sum(f.saw_offer) END,
             'paid_intro', sum(f.paid_intro),
             'renewal_due', sum(f.renewal_due),
             'renewed', CASE WHEN g.renewal THEN sum(f.renewed) END,
             'renewal_failed', CASE WHEN g.renewal THEN sum(f.renewal_failed) END,
             'cancelled', sum(f.cancelled),
             'cancel_reasons', jsonb_strip_nulls(jsonb_build_object(
               'not_using', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'not_using'), 0),
               'too_expensive', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'too_expensive'), 0),
               'found_alternative', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'found_alternative'), 0),
               'missing_features', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'missing_features'), 0),
               'technical_issues', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'technical_issues'), 0),
               'other', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'other'), 0),
               'unspecified', NULLIF(count(*) FILTER (WHERE f.cancel_reason = 'unspecified'), 0))),
             'checkouts', jsonb_build_object(
               'opened', sum(f.opened), 'completed', sum(f.completed), 'still_open', sum(f.still_open),
               'abandoned', CASE WHEN g.reasons THEN sum(f.abandoned) END,
               'declined', CASE WHEN g.reasons THEN sum(f.declined) END,
               'our_error', CASE WHEN g.reasons THEN sum(f.our_error) END,
               'unrecorded', sum(f.unrecorded))) AS body
      FROM fact f CROSS JOIN measured g
     GROUP BY GROUPING SETS ((f.week, g.trial, g.seen, g.renewal, g.reasons),
                             (g.trial, g.seen, g.renewal, g.reasons))
  )
  SELECT jsonb_build_object(
    'as_of', now(),
    'time_zone', 'America/Chicago',
    'total', (SELECT l.body - 'week' FROM line l WHERE l.is_total),
    'weeks', COALESCE((SELECT jsonb_agg(l.body ORDER BY l.week DESC NULLS LAST) FROM line l WHERE NOT l.is_total), '[]'::jsonb),
    'context', jsonb_build_object(
      'real_people', (SELECT count(*) FROM humans),
      'offer_measured_since', (SELECT min(s.first_at) FROM seen s),
      'paid_intro_reversed', (SELECT count(*) FROM paid p WHERE p.reversed),
      'first_renewal_due_at', (SELECT min(p.first_month_ends_at) FROM paid p WHERE NOT p.reversed),
      'checkout_buyers', (SELECT count(DISTINCT c.user_id) FROM checkout c),
      -- Anyone, on any VIP they ever held: context for the free week stage.
      'used_feature_any_vip', (SELECT count(DISTINCT u.user_id) FROM public.vip_feature_usage_monthly u
                                JOIN humans h ON h.id = u.user_id WHERE u.usage_count > 0)),
    -- Judged only on free weeks that ended at least 30 days ago, so a week that
    -- ended yesterday cannot drag the figure down.
    'target', (SELECT jsonb_build_object(
        'percent', 5, 'days', 30,
        'finished', count(*) FILTER (WHERE t.ends_at <= now()),
        'judged', count(*) FILTER (WHERE t.ends_at <= now() - interval '30 days'),
        'paid', count(*) FILTER (WHERE t.ends_at <= now() - interval '30 days'
                                   AND m.paid_at >= t.started_at AND m.paid_at <= t.ends_at + interval '30 days'))
      FROM trial t LEFT JOIN member m ON m.user_id = t.user_id))
  -- @report-query-end
    INTO v_report;

  RETURN v_report;
END
$function$;

COMMENT ON FUNCTION public.fn_vip_funnel_report() IS
  'VIP funnel for the staff console: free week, gated feature, $1 offer seen, $1 paid, $20 renewal, cancellation and diamond checkouts, by Chicago week of first seat and in total. Real people only. NULL means not measured yet, never zero. Counts only. service_role only.';

REVOKE ALL ON FUNCTION public.fn_vip_funnel_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_funnel_report() TO service_role;

-- 3. POST-APPLY ASSERTIONS -------------------------------------------------
DO $post$
BEGIN
  IF has_function_privilege('anon', 'public.fn_vip_funnel_report()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_vip_funnel_report()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_vip_funnel_report()', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply assertion failed: fn_vip_funnel_report must be service_role only';
  END IF;
END $post$;

-- @probe-for: public.fn_vip_funnel_report
DO $probe$
DECLARE
  v_report jsonb;
BEGIN
  v_report := public.fn_vip_funnel_report();
  IF jsonb_typeof(v_report -> 'weeks') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_report -> 'total') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'post-apply assertion failed: fn_vip_funnel_report returned no weeks or no total';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

-- =======================================================================
-- ROLLBACK
-- =======================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.fn_vip_funnel_report();
-- COMMIT;
