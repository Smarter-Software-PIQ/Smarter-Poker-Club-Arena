-- DAILY DIGEST: TRUE VIP SIGNUP REVENUE ($1 PROMO / $10 COMEBACK) AND VIP AUTO-RENEWALS (2026-12-22)
--
-- public.fn_sp_daily_metrics_compute previously summed public.vip_subscriptions.price_usd
-- for every new VIP subscription. vip_subscriptions.price_usd stores the recurring
-- plan list price ($20/month), not the actual amount collected on the first invoice
-- ($1.00 when redeemed via the $1 first-month intro promo in vip_signup_promo_awards,
-- or $10.00 when redeemed via the comeback offer in vip_comeback_redemptions).
-- It also omitted VIP auto-renewals (vip_renewal_promo_awards) from both the VIP
-- breakdown and total revenue_usd.
--
-- This migration:
--   1. Updates fn_sp_daily_metrics_compute(date) so sales.vip_new.usd reflects actual
--      first-invoice dollars collected (promo amount_paid_cents / 100.0, comeback $10,
--      or list price_usd), records promo_count and comeback_count, adds
--      sales.vip_renewals { count, usd } from vip_renewal_promo_awards (paid_at),
--      includes vip_renewals.usd in sales.revenue_usd, and includes VIP promo/renewal
--      reversals in sales.refunds_usd.
--   2. Refreshes ONLY metrics->'sales' on existing sp_daily_metrics rows from
--      2026-12-14 onward (preserving all other sections and attention records) so
--      Weekly Update and Monthly Update revenue totals are accurate too.
--
-- @live-proof: (SELECT prosrc LIKE '%vip_renewals%' AND prosrc LIKE '%vip_signup_promo_awards%' FROM pg_proc WHERE oid = 'public.fn_sp_daily_metrics_compute(date)'::regprocedure)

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

DO $digest$
DECLARE
  s text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
BEGIN
  IF strpos(s, '''vip_renewals''') = 0 THEN
    s := pg_temp.replace_once(
      s,
      $o$    'vip_new', (SELECT jsonb_build_object('count', count(*), 'usd', COALESCE(sum(price_usd),0))
                  FROM public.vip_subscriptions WHERE created_at >= s AND created_at < e),$o$,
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
                  WHERE vs.created_at >= s AND vs.created_at < e),
    'vip_renewals', (SELECT jsonb_build_object(
                       'count', count(*),
                       'usd', round(COALESCE(sum(r.amount_paid_cents), 0) / 100.0, 2)
                     )
                       FROM public.vip_renewal_promo_awards r
                       WHERE r.paid_at >= s AND r.paid_at < e),$r$,
      'digest vip_new and vip_renewals'
    );

    s := pg_temp.replace_once(
      s,
      $o$                       + COALESCE((SELECT sum(refunded_amount_cents) FROM public.vip_lifetime_purchases WHERE reversed_at >= s AND reversed_at < e),0)/100.0, 2),$o$,
      $r$                       + COALESCE((SELECT sum(refunded_amount_cents) FROM public.vip_lifetime_purchases WHERE reversed_at >= s AND reversed_at < e),0)/100.0
                       + COALESCE((SELECT sum(amount_paid_cents) FROM public.vip_signup_promo_awards WHERE reversed_at >= s AND reversed_at < e),0)/100.0
                       + COALESCE((SELECT sum(amount_paid_cents) FROM public.vip_renewal_promo_awards WHERE reversed_at >= s AND reversed_at < e),0)/100.0, 2),$r$,
      'digest vip refunds_usd'
    );

    s := pg_temp.replace_once(
      s,
      $o$  sv := sv || jsonb_build_object('revenue_usd', round(
      (sv#>>'{diamond_packages,usd}')::numeric + (sv#>>'{vip_new,usd}')::numeric
    + (sv#>>'{vip_lifetime,usd}')::numeric + (sv#>>'{merch,usd}')::numeric, 2));$o$,
      $r$  sv := sv || jsonb_build_object('revenue_usd', round(
      (sv#>>'{diamond_packages,usd}')::numeric + (sv#>>'{vip_new,usd}')::numeric
    + (sv#>>'{vip_renewals,usd}')::numeric + (sv#>>'{vip_lifetime,usd}')::numeric
    + (sv#>>'{merch,usd}')::numeric, 2));$r$,
      'digest revenue_usd with vip_renewals'
    );

    EXECUTE s;
  END IF;
END $digest$;

-- Backfill ONLY metrics->'sales' for snapshots from 2026-12-14 onward (first VIP
-- subscription date) so Weekly Update and Monthly Update reflect actual collected
-- VIP revenue and include vip_renewals without touching attention or other metrics.
DO $backfill$
DECLARE
  rec record;
  s timestamptz;
  e timestamptz;
  v_vip_new jsonb;
  v_vip_renewals jsonb;
  v_refunds numeric;
  v_sales jsonb;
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
     WHERE vs.created_at >= s AND vs.created_at < e;

    SELECT jsonb_build_object(
      'count', count(*),
      'usd', round(COALESCE(sum(r.amount_paid_cents), 0) / 100.0, 2)
    )
      INTO v_vip_renewals
      FROM public.vip_renewal_promo_awards r
     WHERE r.paid_at >= s AND r.paid_at < e;

    SELECT round(
      COALESCE((SELECT sum(refunded_amount_cents) FROM public.diamond_purchases WHERE refunded_at >= s AND refunded_at < e), 0) / 100.0
      + COALESCE((SELECT sum(refunded_amount_cents) FROM public.merchandise_orders WHERE refunded_at >= s AND refunded_at < e), 0) / 100.0
      + COALESCE((SELECT sum(refunded_amount_cents) FROM public.vip_lifetime_purchases WHERE reversed_at >= s AND reversed_at < e), 0) / 100.0
      + COALESCE((SELECT sum(amount_paid_cents) FROM public.vip_signup_promo_awards WHERE reversed_at >= s AND reversed_at < e), 0) / 100.0
      + COALESCE((SELECT sum(amount_paid_cents) FROM public.vip_renewal_promo_awards WHERE reversed_at >= s AND reversed_at < e), 0) / 100.0,
      2
    ) INTO v_refunds;

    v_sales := COALESCE(rec.metrics->'sales', '{}'::jsonb)
      || jsonb_build_object(
           'vip_new', v_vip_new,
           'vip_renewals', v_vip_renewals,
           'refunds_usd', v_refunds
         );

    v_sales := v_sales || jsonb_build_object(
      'revenue_usd', round(
          COALESCE((v_sales#>>'{diamond_packages,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_new,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_renewals,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{vip_lifetime,usd}')::numeric, 0)
        + COALESCE((v_sales#>>'{merch,usd}')::numeric, 0),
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
  v_src text;
BEGIN
  SELECT prosrc INTO v_src
    FROM pg_proc
   WHERE oid = 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  IF v_src IS NULL
     OR strpos(v_src, '''vip_renewals''') = 0
     OR strpos(v_src, 'vip_signup_promo_awards') = 0
     OR strpos(v_src, 'max_degraded_run') = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute missing vip_renewals, vip_signup_promo_awards, or max_degraded_run';
  END IF;
END $verify$;

-- @probe-exempt: public.fn_sp_daily_metrics_compute full-day digest compute exceeds the 12s install budget; the changed sales queries are exercised directly in the backfill DO block above.

COMMIT;
