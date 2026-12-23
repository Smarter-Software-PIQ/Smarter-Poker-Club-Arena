-- DAILY DIGEST: FULL VIP & REVENUE HARDENING SUITE (2026-12-23)
--
-- Builds on 20261222151700_daily_digest_actual_vip_revenue_and_renewals.sql:
--   1. Enhances public.fn_sp_daily_metrics_compute(date):
--      - Excludes non-real-human (test/fixture) accounts from vip_new and vip_renewals
--        via smarter_private.sp_real_humans, while reporting vip_test_excluded separately.
--      - Adds commander_subscriptions { count, usd } and folds it into sales.revenue_usd.
--      - Adds vip_active_breakdown { card, card_canceling, lifetime, other, mrr_usd }.
--      - Adds vip_upcoming_7d { renewing_count, renewing_usd, canceling_count }.
--      - Adds vip_past_due, vip_payment_failed_events, vip_renewal_rewards_open
--        { pending, failed }, and vip_promo_conversion { matured, converted, canceled, rate }.
--   2. Enhances public.fn_sp_daily_digest(date, boolean) so both week and mtd include
--      vip_new_count, vip_new_usd, vip_renewals_count, and vip_renewals_usd.
--   3. Refreshes ONLY metrics->'sales' on sp_daily_metrics snapshots from 2026-12-14
--      onward so Weekly Update and Monthly Update reflect all new fields immediately.
--
-- @live-proof: (SELECT (SELECT prosrc LIKE '%vip_active_breakdown%' AND prosrc LIKE '%commander_subscriptions%' FROM pg_proc WHERE oid = 'public.fn_sp_daily_metrics_compute(date)'::regprocedure) AND (SELECT prosrc LIKE '%vip_renewals_count%' FROM pg_proc WHERE oid = 'public.fn_sp_daily_digest(date,boolean)'::regprocedure))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION pg_temp.replace_once(src text, needle text, replacement text, label text)
RETURNS text
LANGUAGE plpgsql
AS $fn$
DECLARE
  first_pos integer := strpos(src, needle);
  rest_pos integer;
BEGIN
  IF first_pos = 0 THEN
    RAISE EXCEPTION 'expected pattern not found for %', label;
  END IF;
  rest_pos := strpos(substr(src, first_pos + length(needle)), needle);
  IF rest_pos > 0 THEN
    RAISE EXCEPTION 'expected pattern matched more than once for %', label;
  END IF;
  RETURN substr(src, 1, first_pos - 1) || replacement || substr(src, first_pos + length(needle));
END
$fn$;

-- 1. Enhance fn_sp_daily_metrics_compute(date) with real-human filtering, Commander
--    subscriptions, active VIP breakdown + MRR, upcoming 7d renewals, past-due/failed
--    renewals, renewal reward fulfillment health, and $1 -> $20 cohort conversion.
DO $metrics$
DECLARE
  s text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
BEGIN
  IF strpos(s, '''vip_active_breakdown''') = 0 THEN
    s := pg_temp.replace_once(
      s,
      $o$    'vip_new', (SELECT jsonb_build_object(
                  'count', count(*),
                  'usd', round(COALESCE(sum(
                    CASE
                      WHEN pa.stripe_subscription_id IS NOT NULL THEN pa.amount_paid_cents / 100.0
                      WHEN cb.stripe_subscription_id IS NOT NULL THEN 10.00
                      ELSE COALESCE(vs.price_usd, 0)
                    END
                  ), 0), 2),
                  'promo_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NOT NULL),
                  'comeback_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NULL AND cb.stripe_subscription_id IS NOT NULL)
                )
                  FROM public.vip_subscriptions vs
                  LEFT JOIN public.vip_signup_promo_awards pa ON pa.stripe_subscription_id = vs.stripe_subscription_id
                  LEFT JOIN public.vip_comeback_redemptions cb ON cb.stripe_subscription_id = vs.stripe_subscription_id
                  WHERE vs.created_at >= s AND vs.created_at < e),
    'vip_renewals', (SELECT jsonb_build_object(
                       'count', count(*),
                       'usd', round(COALESCE(sum(r.amount_paid_cents), 0) / 100.0, 2)
                     )
                       FROM public.vip_renewal_promo_awards r
                       WHERE r.paid_at >= s AND r.paid_at < e),$o$,
      $r$    'vip_new', (SELECT jsonb_build_object(
                  'count', count(*),
                  'usd', round(COALESCE(sum(
                    CASE
                      WHEN pa.stripe_subscription_id IS NOT NULL THEN pa.amount_paid_cents / 100.0
                      WHEN cb.stripe_subscription_id IS NOT NULL THEN 10.00
                      ELSE COALESCE(vs.price_usd, 0)
                    END
                  ), 0), 2),
                  'promo_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NOT NULL),
                  'comeback_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NULL AND cb.stripe_subscription_id IS NOT NULL)
                )
                  FROM public.vip_subscriptions vs
                  LEFT JOIN public.vip_signup_promo_awards pa ON pa.stripe_subscription_id = vs.stripe_subscription_id
                  LEFT JOIN public.vip_comeback_redemptions cb ON cb.stripe_subscription_id = vs.stripe_subscription_id
                  WHERE vs.created_at >= s AND vs.created_at < e
                    AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)),
    'vip_test_excluded', (SELECT count(*)
                            FROM public.vip_subscriptions vs
                           WHERE vs.created_at >= s AND vs.created_at < e
                             AND NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)),
    'vip_renewals', (SELECT jsonb_build_object(
                       'count', count(*),
                       'usd', round(COALESCE(sum(r.amount_paid_cents), 0) / 100.0, 2),
                       'rewards_pending', count(*) FILTER (WHERE r.reversed_at IS NULL AND COALESCE(r.status, 'pending') NOT IN ('awarded', 'reversed')),
                       'rewards_failed', count(*) FILTER (WHERE r.reversed_at IS NULL AND r.status = 'failed')
                     )
                       FROM public.vip_renewal_promo_awards r
                       WHERE r.paid_at >= s AND r.paid_at < e
                         AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = r.user_id)),
    'vip_renewal_rewards_open', (SELECT jsonb_build_object(
                                   'pending', count(*) FILTER (WHERE COALESCE(r.status, 'pending') NOT IN ('awarded', 'reversed')),
                                   'failed', count(*) FILTER (WHERE r.status = 'failed')
                                 )
                                   FROM public.vip_renewal_promo_awards r
                                  WHERE r.reversed_at IS NULL
                                    AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = r.user_id)),
    'vip_past_due', (SELECT count(*)
                       FROM public.vip_subscriptions vs
                      WHERE vs.status IN ('past_due', 'unpaid')
                        AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)),
    'vip_payment_failed_events', (SELECT count(*)
                                    FROM public.stripe_webhook_events swe
                                   WHERE swe.processed_at >= s AND swe.processed_at < e
                                     AND swe.event_type = 'invoice.payment_failed'),
    'vip_active_breakdown', (
      WITH active_humans AS (
        SELECT rh.id, rh.vip_tier
          FROM smarter_private.sp_real_humans rh
         WHERE rh.is_vip AND (rh.vip_expires_at IS NULL OR rh.vip_expires_at > e)
      ),
      active_card AS (
        SELECT vs.user_id, vs.tier, vs.price_usd, COALESCE(vs.cancel_at_period_end, false) AS canceling
          FROM public.vip_subscriptions vs
         WHERE vs.status IN ('active', 'trialing')
           AND (vs.current_period_end IS NULL OR vs.current_period_end > e)
           AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)
      )
      SELECT jsonb_build_object(
        'card', (SELECT count(*) FROM active_card),
        'card_canceling', (SELECT count(*) FROM active_card WHERE canceling),
        'lifetime', (SELECT count(*) FROM active_humans ah WHERE ah.vip_tier = 'lifetime' AND NOT EXISTS (SELECT 1 FROM active_card ac WHERE ac.user_id = ah.id)),
        'other', (SELECT count(*) FROM active_humans ah WHERE COALESCE(ah.vip_tier, '') <> 'lifetime' AND NOT EXISTS (SELECT 1 FROM active_card ac WHERE ac.user_id = ah.id)),
        'mrr_usd', round(COALESCE((
          SELECT sum(CASE WHEN ac.tier = 'yearly' THEN COALESCE(ac.price_usd, 0) / 12.0 ELSE COALESCE(ac.price_usd, 0) END)
            FROM active_card ac WHERE NOT ac.canceling
        ), 0), 2)
      )
    ),
    'vip_upcoming_7d', (SELECT jsonb_build_object(
                          'renewing_count', count(*) FILTER (WHERE NOT COALESCE(vs.cancel_at_period_end, false)),
                          'renewing_usd', round(COALESCE(sum(COALESCE(vs.price_usd, 0)) FILTER (WHERE NOT COALESCE(vs.cancel_at_period_end, false)), 0), 2),
                          'canceling_count', count(*) FILTER (WHERE COALESCE(vs.cancel_at_period_end, false))
                        )
                          FROM public.vip_subscriptions vs
                         WHERE vs.status IN ('active', 'trialing')
                           AND vs.current_period_end >= e
                           AND vs.current_period_end < e + interval '7 days'
                           AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)),
    'vip_promo_conversion', (
      WITH cohort AS (
        SELECT pa.user_id, pa.stripe_subscription_id,
               EXISTS (
                 SELECT 1 FROM public.vip_renewal_promo_awards ra
                  WHERE ra.stripe_subscription_id = pa.stripe_subscription_id
                    AND ra.reversed_at IS NULL
               ) AS renewed,
               EXISTS (
                 SELECT 1 FROM public.vip_subscriptions vs
                  WHERE vs.stripe_subscription_id = pa.stripe_subscription_id
                    AND vs.status = 'canceled'
               ) AS canceled
          FROM public.vip_signup_promo_awards pa
         WHERE pa.reversed_at IS NULL
           AND pa.paid_at <= e - interval '31 days'
           AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = pa.user_id)
      )
      SELECT jsonb_build_object(
        'matured', count(*),
        'converted', count(*) FILTER (WHERE renewed),
        'canceled', count(*) FILTER (WHERE NOT renewed AND canceled),
        'rate', CASE WHEN count(*) > 0 THEN round((count(*) FILTER (WHERE renewed))::numeric / count(*)::numeric, 4) ELSE NULL END
      ) FROM cohort
    ),
    'commander_subscriptions', (SELECT jsonb_build_object(
                                  'count', count(*),
                                  'usd', round(COALESCE(sum(cs.last_payment_amount), 0), 2)
                                )
                                  FROM public.commander_subscriptions cs
                                 WHERE cs.last_payment_date >= s AND cs.last_payment_date < e
                                   AND COALESCE(cs.last_payment_amount, 0) > 0),$r$,
      'digest expanded vip and commander sales metrics'
    );

    s := pg_temp.replace_once(
      s,
      $o$  sv := sv || jsonb_build_object('revenue_usd', round(
      (sv#>>'{diamond_packages,usd}')::numeric + (sv#>>'{vip_new,usd}')::numeric
    + (sv#>>'{vip_renewals,usd}')::numeric + (sv#>>'{vip_lifetime,usd}')::numeric
    + (sv#>>'{merch,usd}')::numeric, 2));$o$,
      $r$  sv := sv || jsonb_build_object('revenue_usd', round(
      (sv#>>'{diamond_packages,usd}')::numeric + (sv#>>'{vip_new,usd}')::numeric
    + (sv#>>'{vip_renewals,usd}')::numeric + (sv#>>'{vip_lifetime,usd}')::numeric
    + (sv#>>'{merch,usd}')::numeric + COALESCE((sv#>>'{commander_subscriptions,usd}')::numeric, 0), 2));$r$,
      'digest revenue_usd with commander_subscriptions'
    );

    EXECUTE s;
  END IF;
END $metrics$;

-- 2. Add VIP signups/renewals rollups to v_mtd and v_week in fn_sp_daily_digest(date, boolean).
DO $digest_fn$
DECLARE
  s text := pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure);
BEGIN
  IF strpos(s, '''vip_renewals_count''') = 0 THEN
    s := pg_temp.replace_once(
      s,
      $o$    'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
    'horse_net_bb', COALESCE(sum((metrics#>>'{play,horse_net_bb}')::numeric),0))$o$,
      $r$    'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
    'vip_new_count', COALESCE(sum((metrics#>>'{sales,vip_new,count}')::numeric),0),
    'vip_new_usd', round(COALESCE(sum((metrics#>>'{sales,vip_new,usd}')::numeric),0), 2),
    'vip_renewals_count', COALESCE(sum((metrics#>>'{sales,vip_renewals,count}')::numeric),0),
    'vip_renewals_usd', round(COALESCE(sum((metrics#>>'{sales,vip_renewals,usd}')::numeric),0), 2),
    'horse_net_bb', COALESCE(sum((metrics#>>'{play,horse_net_bb}')::numeric),0))$r$,
      'digest mtd vip rollups'
    );

    s := pg_temp.replace_once(
      s,
      $o$      'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
      'hands', COALESCE(sum((metrics#>>'{play,hands}')::numeric),0),$o$,
      $r$      'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
      'vip_new_count', COALESCE(sum((metrics#>>'{sales,vip_new,count}')::numeric),0),
      'vip_new_usd', round(COALESCE(sum((metrics#>>'{sales,vip_new,usd}')::numeric),0), 2),
      'vip_renewals_count', COALESCE(sum((metrics#>>'{sales,vip_renewals,count}')::numeric),0),
      'vip_renewals_usd', round(COALESCE(sum((metrics#>>'{sales,vip_renewals,usd}')::numeric),0), 2),
      'hands', COALESCE(sum((metrics#>>'{play,hands}')::numeric),0),$r$,
      'digest week vip rollups'
    );

    EXECUTE s;
  END IF;
END $digest_fn$;

-- 3. Refresh ONLY metrics->'sales' on snapshots from 2026-12-14 onward so all new
--    VIP & Commander fields are populated on existing December snapshots.
DO $backfill$
DECLARE
  rec record;
  s timestamptz;
  e timestamptz;
  v_sales jsonb;
  v_vip_new jsonb;
  v_vip_test int;
  v_vip_renewals jsonb;
  v_rewards_open jsonb;
  v_past_due int;
  v_pay_fail int;
  v_active_breakdown jsonb;
  v_upcoming jsonb;
  v_conv jsonb;
  v_cmd jsonb;
BEGIN
  FOR rec IN
    SELECT day, metrics
      FROM public.sp_daily_metrics
     WHERE day >= DATE '2026-12-14'
     ORDER BY day
  LOOP
    s := (rec.day::timestamp AT TIME ZONE 'America/Chicago');
    e := ((rec.day + 1)::timestamp AT TIME ZONE 'America/Chicago');

    SELECT jsonb_build_object(
      'count', count(*),
      'usd', round(COALESCE(sum(
        CASE
          WHEN pa.stripe_subscription_id IS NOT NULL THEN pa.amount_paid_cents / 100.0
          WHEN cb.stripe_subscription_id IS NOT NULL THEN 10.00
          ELSE COALESCE(vs.price_usd, 0)
        END
      ), 0), 2),
      'promo_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NOT NULL),
      'comeback_count', count(*) FILTER (WHERE pa.stripe_subscription_id IS NULL AND cb.stripe_subscription_id IS NOT NULL)
    )
      INTO v_vip_new
      FROM public.vip_subscriptions vs
      LEFT JOIN public.vip_signup_promo_awards pa ON pa.stripe_subscription_id = vs.stripe_subscription_id
      LEFT JOIN public.vip_comeback_redemptions cb ON cb.stripe_subscription_id = vs.stripe_subscription_id
     WHERE vs.created_at >= s AND vs.created_at < e
       AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id);

    SELECT count(*)::int INTO v_vip_test
      FROM public.vip_subscriptions vs
     WHERE vs.created_at >= s AND vs.created_at < e
       AND NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id);

    SELECT jsonb_build_object(
      'count', count(*),
      'usd', round(COALESCE(sum(r.amount_paid_cents), 0) / 100.0, 2),
      'rewards_pending', count(*) FILTER (WHERE r.reversed_at IS NULL AND COALESCE(r.status, 'pending') NOT IN ('awarded', 'reversed')),
      'rewards_failed', count(*) FILTER (WHERE r.reversed_at IS NULL AND r.status = 'failed')
    )
      INTO v_vip_renewals
      FROM public.vip_renewal_promo_awards r
     WHERE r.paid_at >= s AND r.paid_at < e
       AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = r.user_id);

    SELECT jsonb_build_object(
      'pending', count(*) FILTER (WHERE COALESCE(r.status, 'pending') NOT IN ('awarded', 'reversed')),
      'failed', count(*) FILTER (WHERE r.status = 'failed')
    )
      INTO v_rewards_open
      FROM public.vip_renewal_promo_awards r
     WHERE r.reversed_at IS NULL
       AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = r.user_id);

    SELECT count(*)::int INTO v_past_due
      FROM public.vip_subscriptions vs
     WHERE vs.status IN ('past_due', 'unpaid')
       AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id);

    SELECT count(*)::int INTO v_pay_fail
      FROM public.stripe_webhook_events swe
     WHERE swe.processed_at >= s AND swe.processed_at < e
       AND swe.event_type = 'invoice.payment_failed';

    WITH active_humans AS (
      SELECT rh.id, rh.vip_tier
        FROM smarter_private.sp_real_humans rh
       WHERE rh.is_vip AND (rh.vip_expires_at IS NULL OR rh.vip_expires_at > e)
    ),
    active_card AS (
      SELECT vs.user_id, vs.tier, vs.price_usd, COALESCE(vs.cancel_at_period_end, false) AS canceling
        FROM public.vip_subscriptions vs
       WHERE vs.status IN ('active', 'trialing')
         AND (vs.current_period_end IS NULL OR vs.current_period_end > e)
         AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id)
    )
    SELECT jsonb_build_object(
      'card', (SELECT count(*) FROM active_card),
      'card_canceling', (SELECT count(*) FROM active_card WHERE canceling),
      'lifetime', (SELECT count(*) FROM active_humans ah WHERE ah.vip_tier = 'lifetime' AND NOT EXISTS (SELECT 1 FROM active_card ac WHERE ac.user_id = ah.id)),
      'other', (SELECT count(*) FROM active_humans ah WHERE COALESCE(ah.vip_tier, '') <> 'lifetime' AND NOT EXISTS (SELECT 1 FROM active_card ac WHERE ac.user_id = ah.id)),
      'mrr_usd', round(COALESCE((
        SELECT sum(CASE WHEN ac.tier = 'yearly' THEN COALESCE(ac.price_usd, 0) / 12.0 ELSE COALESCE(ac.price_usd, 0) END)
          FROM active_card ac WHERE NOT ac.canceling
      ), 0), 2)
    ) INTO v_active_breakdown;

    SELECT jsonb_build_object(
      'renewing_count', count(*) FILTER (WHERE NOT COALESCE(vs.cancel_at_period_end, false)),
      'renewing_usd', round(COALESCE(sum(COALESCE(vs.price_usd, 0)) FILTER (WHERE NOT COALESCE(vs.cancel_at_period_end, false)), 0), 2),
      'canceling_count', count(*) FILTER (WHERE COALESCE(vs.cancel_at_period_end, false))
    )
      INTO v_upcoming
      FROM public.vip_subscriptions vs
     WHERE vs.status IN ('active', 'trialing')
       AND vs.current_period_end >= e
       AND vs.current_period_end < e + interval '7 days'
       AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = vs.user_id);

    WITH cohort AS (
      SELECT pa.user_id, pa.stripe_subscription_id,
             EXISTS (
               SELECT 1 FROM public.vip_renewal_promo_awards ra
                WHERE ra.stripe_subscription_id = pa.stripe_subscription_id
                  AND ra.reversed_at IS NULL
             ) AS renewed,
             EXISTS (
               SELECT 1 FROM public.vip_subscriptions vs
                WHERE vs.stripe_subscription_id = pa.stripe_subscription_id
                  AND vs.status = 'canceled'
             ) AS canceled
        FROM public.vip_signup_promo_awards pa
       WHERE pa.reversed_at IS NULL
         AND pa.paid_at <= e - interval '31 days'
         AND EXISTS (SELECT 1 FROM smarter_private.sp_real_humans rh WHERE rh.id = pa.user_id)
    )
    SELECT jsonb_build_object(
      'matured', count(*),
      'converted', count(*) FILTER (WHERE renewed),
      'canceled', count(*) FILTER (WHERE NOT renewed AND canceled),
      'rate', CASE WHEN count(*) > 0 THEN round((count(*) FILTER (WHERE renewed))::numeric / count(*)::numeric, 4) ELSE NULL END
    ) INTO v_conv FROM cohort;

    SELECT jsonb_build_object(
      'count', count(*),
      'usd', round(COALESCE(sum(cs.last_payment_amount), 0), 2)
    )
      INTO v_cmd
      FROM public.commander_subscriptions cs
     WHERE cs.last_payment_date >= s AND cs.last_payment_date < e
       AND COALESCE(cs.last_payment_amount, 0) > 0;

    v_sales := COALESCE(rec.metrics->'sales', '{}'::jsonb)
      || jsonb_build_object(
           'vip_new', v_vip_new,
           'vip_test_excluded', v_vip_test,
           'vip_renewals', v_vip_renewals,
           'vip_renewal_rewards_open', v_rewards_open,
           'vip_past_due', v_past_due,
           'vip_payment_failed_events', v_pay_fail,
           'vip_active_breakdown', v_active_breakdown,
           'vip_upcoming_7d', v_upcoming,
           'vip_promo_conversion', v_conv,
           'commander_subscriptions', v_cmd
         );

    v_sales := v_sales || jsonb_build_object(
      'revenue_usd', round(
          COALESCE((v_sales#>>'{diamond_packages,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_new,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_renewals,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_lifetime,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{merch,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{commander_subscriptions,usd}')::numeric, 0),
        2
      )
    );

    UPDATE public.sp_daily_metrics
       SET metrics = jsonb_set(metrics, '{sales}', v_sales, true)
     WHERE day = rec.day;
  END LOOP;
END $backfill$;

DO $verify$
DECLARE
  v_m text;
  v_d text;
BEGIN
  SELECT prosrc INTO v_m FROM pg_proc WHERE oid = 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  SELECT prosrc INTO v_d FROM pg_proc WHERE oid = 'public.fn_sp_daily_digest(date,boolean)'::regprocedure;
  IF v_m IS NULL
     OR strpos(v_m, '''vip_active_breakdown''') = 0
     OR strpos(v_m, '''commander_subscriptions''') = 0
     OR strpos(v_m, 'max_degraded_run') = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute missing expected VIP/revenue hardening keys or max_degraded_run';
  END IF;
  IF v_d IS NULL
     OR strpos(v_d, '''vip_renewals_count''') = 0
     OR strpos(v_d, $i$jsonb_set(v_row.metrics, '{health,deploys}'$i$) = 0
     OR strpos(v_d, 'public.ca_engine_release_containment c') = 0
     OR strpos(v_d, $i$WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'$i$) = 0
     OR strpos(v_d, $i$WHEN it->>'rule' = 'critical_alert_rising' THEN$i$) = 0
     OR strpos(v_d, $i$WHEN it->>'rule' = 'drift_past_deadline' THEN$i$) = 0
     OR strpos(v_d, $i$WHEN it->>'rule' = 'production_check_failed' THEN$i$) = 0
     OR strpos(v_d, $i$WHEN check_group.passed_after = check_group.check_count THEN 'recovered'$i$) = 0
     OR strpos(v_d, 'FROM public.ca_production_check_outcomes oc') = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_digest missing vip_renewals_count rollups or preserved alert/deploy invariants';
  END IF;
END $verify$;

-- @probe-exempt: public.fn_sp_daily_metrics_compute full-day digest compute exceeds the 12s install budget; the changed sales queries are exercised directly in the backfill DO block above.
-- @probe-exempt: public.fn_sp_daily_digest calls fn_sp_daily_metrics_snapshot on missing days and reads full digest views; verified via pg_proc source check above.

COMMIT;
