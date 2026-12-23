-- 20261223174101_critical_scan_unsettled_vip_and_promo_floor.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- CATCH STUCK $1 VIP REWARDS WITHIN TWO MINUTES AND GUARD THE MIDWAY PROMO FLOOR.
--
-- WHAT WENT WRONG. On 2026-12-23 at 14:11 UTC a player paid $1 for VIP via Cash App
-- Pay (py_ charge ID). VIP turned active at 14:11:39 UTC, while the 25 promo chips
-- and 500 Diamonds did not settle until 17:10:53 UTC (~3 hours later). Because a
-- webhook returning HTTP 500 releases its stripe_webhook_events claim row for Stripe
-- retry, fn_sp_critical_scan() saw no failed row in stripe_webhook_events and never
-- paged on the unsettled active intro subscription.
--
-- WHAT THIS DOES. Extends public.fn_sp_critical_scan() with:
--   1. vip_signup_unsettled: fires if any real human has an active $1 intro
--      vip_subscriptions row (matched via vip_intro_card_fingerprints) older than
--      2 minutes (within the last 7 days) with no settled vip_signup_promo_awards
--      row while the platform is not frozen. Auto-resolves once settled or inactive.
--   2. midway_promo_wallet_low: fires if Midway Union's promo_wallet drops below
--      fn_sp_setting('midway_promo_floor_chips', 2500), protecting $1 VIP signups
--      and upcoming 30-day renewals from silent disburse_refused failures.
--
-- LOCKS: none on any table. MONEY: none moved by installing.
-- ROLLBACK: a new migration restoring the prior fn_sp_critical_scan() body.
--
-- @replaces-md5: public.fn_sp_critical_scan()=a21af4b3a9ac41ddad16dbf64f01d378
-- @probe-exempt: public.fn_sp_critical_scan Zero-arg multi-table critical scanner cannot run inside the 12s install transaction; verified by live-proof and definer/grant assertions.
-- @live-proof: position('vip_signup_unsettled' in pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure)) > 0 AND position('midway_promo_wallet_low' in pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure)) > 0
-- @live-proof: has_function_privilege('service_role', 'public.fn_sp_critical_scan()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_critical_scan()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_sp_critical_scan()', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE
  v_actual text;
  v_acl    aclitem[];
BEGIN
  v_actual := md5(pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure));
  IF v_actual IS DISTINCT FROM 'a21af4b3a9ac41ddad16dbf64f01d378' THEN
    RAISE EXCEPTION 'vip-sla-20261223: pre-image drift on public.fn_sp_critical_scan(): expected a21af4b3a9ac41ddad16dbf64f01d378, got %', v_actual;
  END IF;
END $pin$;

CREATE OR REPLACE FUNCTION public.fn_sp_critical_scan()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  lb timestamptz := now() - make_interval(mins => public.fn_sp_setting('critical_lookback_minutes',30)::int);
  r record; v_id bigint; v_new int := 0; v_resolved int := 0; v_vip_resolved int := 0;
BEGIN
  FOR r IN
    WITH pages(dedupe_key, rule, title, detail) AS (
      SELECT 'ledger:' || txid::text || ':' || account_key, 'ledger_findings',
             'Ledger invariant broken on ' || account_key,
             jsonb_build_object('delta', balance_delta, 'ledger_net', ledger_net, 'actor', actor_service, 'found_at', found_at)
        FROM public.ca_ledger_invariant_findings WHERE found_at >= lb
      UNION ALL
      SELECT 'supply:' || id, 'money_not_reconciling', 'Chip supply has ' || round(unexplained,2) || ' unexplained chips',
             jsonb_build_object('snapshot_id', id, 'taken_at', taken_at, 'unexplained', unexplained)
        FROM public.ca_supply_snapshots WHERE taken_at >= lb
         AND abs(COALESCE(unexplained,0)) >= public.fn_sp_setting('supply_page_threshold_chips', 100)
      UNION ALL
      SELECT 'stuck:' || id, 'stuck_tournament',
             tournament_type || ' "' || name || '" is stuck RUNNING since ' || to_char(started_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM'),
             jsonb_build_object('tournament_id', id, 'players', current_players)
        FROM public.tournaments
       WHERE status = 'RUNNING' AND started_at < now() - make_interval(hours => public.fn_sp_setting('stuck_tournament_hours',12)::int)
      UNION ALL
      SELECT 'stripe:' || event_id, 'payment_problem',
             'Stripe webhook ' || COALESCE(event_type,'event') || ' did not complete (' || COALESCE(processing_status,'unknown') || ')',
             jsonb_build_object('event_id', event_id)
        FROM public.stripe_webhook_events
       WHERE processed_at >= lb AND processing_status IN ('failed','error','dead_letter')
      UNION ALL
      SELECT 'dispute:' || id, 'payment_problem', 'Lifetime VIP payment disputed (' || COALESCE(dispute_status,'open') || ')',
             jsonb_build_object('purchase_id', id, 'usd', price_usd)
        FROM public.vip_lifetime_purchases WHERE dispute_id IS NOT NULL AND updated_at >= lb
      UNION ALL
      SELECT 'spins:' || (now() AT TIME ZONE 'America/Chicago')::date, 'spins_underfunded',
             count(*) || ' Diamond Spins or Diamond game hosts are funded below 2,500 diamonds',
             jsonb_build_object('hosts', count(*), 'floor_chips', public.fn_diamond_spins_allowance_floor())
        FROM (SELECT host_id FROM public.wheel_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor()
              UNION ALL
              SELECT host_id FROM public.diamond_game_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor()) u
      HAVING count(*) > 0
      UNION ALL
      SELECT 'midway_watch:' || (w.x->>'key'), w.x->>'rule', w.x->>'title', w.x->'detail'
        FROM jsonb_array_elements(public.fn_sp_midway_free_buy_watch()) AS w(x)
       WHERE w.x->>'severity' = 'critical'
      UNION ALL
      SELECT 'vip_unsettled:' || vs.stripe_subscription_id, 'vip_signup_unsettled',
             'Active 1 USD VIP subscription ' || vs.stripe_subscription_id || ' has unsettled rewards after 2 minutes',
             jsonb_build_object('user_id', vs.user_id, 'stripe_subscription_id', vs.stripe_subscription_id, 'created_at', vs.created_at)
        FROM public.vip_subscriptions vs
        JOIN public.vip_intro_card_fingerprints f ON f.first_subscription_id = vs.stripe_subscription_id
        JOIN smarter_private.sp_real_humans rh ON rh.id = vs.user_id
        LEFT JOIN public.vip_signup_promo_awards a ON a.stripe_subscription_id = vs.stripe_subscription_id
       WHERE vs.status = 'active'
         AND vs.created_at < now() - interval '2 minutes'
         AND vs.created_at >= now() - interval '7 days'
         AND NOT public.fn_platform_frozen()
         AND (a.stripe_subscription_id IS NULL OR (a.reversed_at IS NULL AND COALESCE(a.diamonds_status, '') <> 'granted'))
      UNION ALL
      SELECT 'midway_promo_floor:' || (now() AT TIME ZONE 'America/Chicago')::date, 'midway_promo_wallet_low',
             'Midway Union promo wallet is below ' || round(public.fn_sp_setting('midway_promo_floor_chips', 2500), 0) || ' chips (' || round(COALESCE(uw.promo_wallet, 0), 2) || ' remaining)',
             jsonb_build_object('union_id', uw.union_id, 'promo_wallet', uw.promo_wallet, 'floor_chips', public.fn_sp_setting('midway_promo_floor_chips', 2500))
        FROM public.union_wallets uw
       WHERE uw.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
         AND COALESCE(uw.promo_wallet, 0) < public.fn_sp_setting('midway_promo_floor_chips', 2500))
    SELECT p.* FROM pages p WHERE NOT EXISTS (SELECT 1 FROM public.sp_critical_pages c WHERE c.dedupe_key = p.dedupe_key)
  LOOP
    v_id := public.fn_record_operational_alert('sp-critical-pager', r.dedupe_key, 'CriticalPage.' || r.rule, 'firing', 'critical',
              jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca', 'summary', r.title, 'detail', r.detail));
    INSERT INTO public.sp_critical_pages(dedupe_key, rule, title, detail, alert_event_id)
    VALUES (r.dedupe_key, r.rule, r.title, r.detail, v_id) ON CONFLICT (dedupe_key) DO NOTHING;
    v_new := v_new + 1;
  END LOOP;

  -- STUCK TOURNAMENT NOTICES RESOLVE AT THEIR SOURCE (20261117173255).
  -- The stuck_tournament condition ends when its tournament is no longer
  -- RUNNING. Both sp notices of it (this pager's and the daily digest's)
  -- are closed here, in place, so the controller sees the resolved signal of
  -- the member that fired. A notice whose tournament still runs stays firing.
  WITH open_notices AS (
    SELECT e.id,
           CASE WHEN pg_input_is_valid(e.payload#>>'{detail,tournament_id}', 'uuid')
                THEN (e.payload#>>'{detail,tournament_id}')::uuid END AS tournament_id
      FROM public.operational_alert_events e
     WHERE e.status = 'firing'
       AND ((e.source = 'sp-critical-pager' AND e.alertname = 'CriticalPage.stuck_tournament')
         OR (e.source = 'sp-daily-digest' AND e.alertname = 'DailyDigest.stuck_tournament'))
  ), ended AS (
    SELECT o.id, t.status
      FROM open_notices o
      LEFT JOIN public.tournaments t ON t.id = o.tournament_id
     WHERE o.tournament_id IS NOT NULL
       AND (t.id IS NULL OR t.status IS DISTINCT FROM 'RUNNING')
  )
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         last_received_at = clock_timestamp(),
         payload = e.payload || jsonb_build_object(
           'resolved_at', clock_timestamp(),
           'resolution', CASE WHEN x.status IS NULL
                              THEN 'the tournament no longer exists'
                              ELSE 'the tournament is ' || x.status || ', no longer RUNNING' END,
           'resolved_by', 'fn_sp_critical_scan')
    FROM ended x
   WHERE e.id = x.id AND e.status = 'firing';
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- UNSETTLED $1 VIP NOTICES RESOLVE AT THEIR SOURCE (20261223174101).
  WITH open_vip AS (
    SELECT e.id,
           e.payload#>>'{detail,stripe_subscription_id}' AS sub_id
      FROM public.operational_alert_events e
     WHERE e.status = 'firing'
       AND e.source = 'sp-critical-pager'
       AND e.alertname = 'CriticalPage.vip_signup_unsettled'
  ), settled_vip AS (
    SELECT o.id,
           vs.status AS sub_status,
           a.diamonds_status,
           a.reversed_at
      FROM open_vip o
      LEFT JOIN public.vip_subscriptions vs ON vs.stripe_subscription_id = o.sub_id
      LEFT JOIN public.vip_signup_promo_awards a ON a.stripe_subscription_id = o.sub_id
     WHERE o.sub_id IS NOT NULL
       AND (vs.stripe_subscription_id IS NULL
         OR vs.status IS DISTINCT FROM 'active'
         OR a.reversed_at IS NOT NULL
         OR a.diamonds_status = 'granted')
  )
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         last_received_at = clock_timestamp(),
         payload = e.payload || jsonb_build_object(
           'resolved_at', clock_timestamp(),
           'resolution', CASE WHEN x.diamonds_status = 'granted'
                              THEN 'the 1 USD VIP signup rewards settled'
                              WHEN x.reversed_at IS NOT NULL
                              THEN 'the 1 USD VIP payment was reversed'
                              ELSE 'the subscription is no longer active' END,
           'resolved_by', 'fn_sp_critical_scan')
    FROM settled_vip x
   WHERE e.id = x.id AND e.status = 'firing';
  GET DIAGNOSTICS v_vip_resolved = ROW_COUNT;
  v_resolved := v_resolved + v_vip_resolved;

  RETURN jsonb_build_object('new', v_new, 'resolved', v_resolved,
    'pending', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'rule', rule, 'title', title, 'detail', detail,
                                   'detected_at', detected_at, 'attempts', attempts, 'need_email', emailed_at IS NULL, 'need_sms', sms_at IS NULL) ORDER BY id)
                          FROM public.sp_critical_pages WHERE (emailed_at IS NULL OR sms_at IS NULL) AND attempts < 5
                           AND detected_at > now() - interval '1 day'), '[]'::jsonb));
END $function$;

REVOKE ALL ON FUNCTION public.fn_sp_critical_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_critical_scan() TO service_role;

DO $verify$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure);
  IF position('vip_signup_unsettled' in v_def) = 0 OR position('midway_promo_wallet_low' in v_def) = 0 THEN
    RAISE EXCEPTION 'vip-sla-20261223: fn_sp_critical_scan missing expected VIP SLA or promo floor guards';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.fn_sp_critical_scan()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_critical_scan()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_sp_critical_scan()', 'EXECUTE') THEN
    RAISE EXCEPTION 'vip-sla-20261223: unexpected grants on public.fn_sp_critical_scan()';
  END IF;
END $verify$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_critical_scan()', '62c3860707b2293cea9a06182b84ddbb')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'vip-sla-20261223: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
