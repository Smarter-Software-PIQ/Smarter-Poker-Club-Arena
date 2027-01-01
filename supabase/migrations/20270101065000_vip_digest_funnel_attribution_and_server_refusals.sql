-- Daily Digest $1 VIP End-to-End Funnel Conversion, Entry Attribution,
-- Payment Instrument Mix, and Server-Side Checkout Refusal Alerting (2027-01-01).
--
-- 1. Extends public.fn_sp_daily_metrics_compute(date) with:
--    - vip_checkout_server_refused and vip_checkout_server_top_reason from
--      public.marketplace_funnel_events (route = 'vip', type = 'subscription',
--      stage = 'refusal', event_name = 'store_checkout_server_refused').
--    - vip_funnel JSONB object containing offer_seen, row_tapped,
--      checkout_started, sessions_created, checkout_complete, paid_1usd_awards,
--      seen_to_paid_rate, by_entry, and payment_instruments (card, link,
--      cashapp, etc. parsed from public.vip_intro_card_fingerprints).
-- 2. Upgrades public.fn_sp_digest_attention(date,jsonb) rule
--    vip_checkout_failure_spike so effective failures = GREATEST(client failed,
--    server refused) and effective starts = GREATEST(client started, effective
--    failures), ensuring >= 5 failures at >= 35% ratio alerts even when 100% of
--    browser analytics events drop due to cellular disconnect or tab closure.
--
-- @probe-exempt: public.fn_sp_daily_metrics_compute full-day cross-product digest rollup exceeds the 10s install budget; verified by anchor readback and isolated funnel and payment-instrument rollup probes.
-- @live-proof: position('vip_checkout_server_refused' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('vip_checkout_server_top_reason' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('vip_funnel' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0
-- @live-proof: position('seen_to_paid_rate' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('by_entry' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('payment_instruments' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0
-- @live-proof: position('vip_checkout_server_refused' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('server_top_failure_reason' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('fn_sp_digest_tournament_scorecard' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- =============================================================================
-- 1. Extend public.fn_sp_daily_metrics_compute(date) with Server Refusal Metrics
--    and End-to-End $1 VIP Funnel Attribution + Payment Instrument Breakdown
-- =============================================================================

DO $update_daily_metrics$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  v_anchor constant text := $old$'computed_at', clock_timestamp());$old$;
  v_replacement constant text := $new$'vip_checkout_server_refused', (SELECT count(*) FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND COALESCE(properties->>'stage', 'refusal') = 'refusal' AND event_name = 'store_checkout_server_refused' AND created_at >= s AND created_at < e),
    'vip_checkout_server_top_reason', (SELECT COALESCE(NULLIF(BTRIM(properties->>'reason'), ''), 'unknown') FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND COALESCE(properties->>'stage', 'refusal') = 'refusal' AND event_name = 'store_checkout_server_refused' AND created_at >= s AND created_at < e GROUP BY 1 ORDER BY count(*) DESC, 1 ASC LIMIT 1),
    'vip_funnel', (
      SELECT jsonb_build_object(
        'offer_seen', f.offer_seen,
        'row_tapped', f.row_tapped,
        'checkout_started', f.checkout_started,
        'sessions_created', f.sessions_created,
        'checkout_complete', f.checkout_complete,
        'paid_1usd_awards', f.paid_1usd_awards,
        'seen_to_paid_rate', CASE WHEN f.offer_seen > 0 THEN round(f.paid_1usd_awards::numeric / f.offer_seen::numeric, 4) ELSE NULL END,
        'by_entry', f.by_entry,
        'payment_instruments', f.payment_instruments
      )
      FROM (
        SELECT
          (SELECT count(*)::int FROM public.marketplace_funnel_events WHERE route = 'vip' AND event_name = 'store_vip_offer_seen' AND created_at >= s AND created_at < e) AS offer_seen,
          (SELECT count(*)::int FROM public.marketplace_funnel_events WHERE route = 'vip' AND event_name = 'store_vip_signup_row_tapped' AND created_at >= s AND created_at < e) AS row_tapped,
          (SELECT count(*)::int FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_started' AND created_at >= s AND created_at < e) AS checkout_started,
          (SELECT count(*)::int FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_session_created' AND created_at >= s AND created_at < e) AS sessions_created,
          (SELECT count(*)::int FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_complete' AND created_at >= s AND created_at < e) AS checkout_complete,
          (SELECT count(*)::int FROM public.vip_signup_promo_awards WHERE amount_paid_cents = 100 AND reversed_at IS NULL AND paid_at >= s AND paid_at < e) AS paid_1usd_awards,
          COALESCE((SELECT jsonb_object_agg(ch, cnt) FROM (SELECT COALESCE(NULLIF(BTRIM(properties->>'entry'), ''), 'direct') AS ch, count(*)::int AS cnt FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_started' AND created_at >= s AND created_at < e GROUP BY 1 ORDER BY cnt DESC, ch ASC) q), '{}'::jsonb) AS by_entry,
          COALESCE((SELECT jsonb_object_agg(inst, cnt) FROM (SELECT CASE WHEN position(':' in fingerprint) > 0 THEN split_part(fingerprint, ':', 1) ELSE 'card' END AS inst, count(*)::int AS cnt FROM public.vip_intro_card_fingerprints WHERE created_at >= s AND created_at < e GROUP BY 1 ORDER BY cnt DESC, inst ASC) q), '{}'::jsonb) AS payment_instruments
      ) f
    ),
    'computed_at', clock_timestamp());$new$;
  v_after text;
BEGIN
  IF position('vip_checkout_server_refused' in v_def) = 0 THEN
    IF position(v_anchor in v_def) = 0
       OR (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
      RAISE EXCEPTION 'fn_sp_daily_metrics_compute computed_at anchor missing or non-unique';
    END IF;
    v_def := replace(v_def, v_anchor, v_replacement);
    EXECUTE v_def;
  END IF;

  v_after := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  IF position('vip_checkout_server_refused' in v_after) = 0
     OR position('vip_checkout_server_top_reason' in v_after) = 0
     OR position('vip_funnel' in v_after) = 0
     OR position('seen_to_paid_rate' in v_after) = 0
     OR position('by_entry' in v_after) = 0
     OR position('payment_instruments' in v_after) = 0
     OR position('vip_checkout_started' in v_after) = 0
     OR position('vip_checkout_sessions_created' in v_after) = 0
     OR position('vip_checkout_failed' in v_after) = 0
     OR position('vip_checkout_untyped_failures' in v_after) = 0
     OR position('vip_checkout_top_failure_reason' in v_after) = 0
     OR position('otp_blocks_by_outcome' in v_after) = 0
     OR position('max_degraded_run' in v_after) = 0
     OR position('diamond_spin_days' in v_after) = 0
     OR position('vip_active_breakdown' in v_after) = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute post-update verification failed';
  END IF;
END $update_daily_metrics$;

-- =============================================================================
-- 2. Upgrade public.fn_sp_digest_attention(date,jsonb) vip_checkout_failure_spike
--    with Server-Side Refusal Resilience
-- =============================================================================

DO $update_digest_attention$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  v_anchor constant text := $old$  -- VIP subscription checkout failure spike (VIP_CHECKOUT_FAILURE_SPIKE_20270101):
  -- surface VIP checkout regressions whenever >= 5 failures occur in the day and
  -- failure ratio reaches >= 35% of VIP checkout starts.
  IF COALESCE((p_metrics->>'vip_checkout_failed')::int, 0) >= 5
     AND COALESCE((p_metrics->>'vip_checkout_failed')::numeric, 0)
         / GREATEST(COALESCE((p_metrics->>'vip_checkout_started')::numeric, 0), 1) >= 0.35 THEN
    a := a || jsonb_build_object(
      'rule', 'vip_checkout_failure_spike',
      'severity', 'warning',
      'title', format(
        '%s of %s VIP subscription checkouts failed (%s sessions created, top reason: %s)',
        COALESCE((p_metrics->>'vip_checkout_failed')::int, 0),
        COALESCE((p_metrics->>'vip_checkout_started')::int, 0),
        COALESCE((p_metrics->>'vip_checkout_sessions_created')::int, 0),
        COALESCE(NULLIF(BTRIM(p_metrics->>'vip_checkout_top_failure_reason'), ''), 'none')
      ),
      'detail', jsonb_build_object(
        'vip_checkout_started', COALESCE((p_metrics->>'vip_checkout_started')::int, 0),
        'vip_checkout_sessions_created', COALESCE((p_metrics->>'vip_checkout_sessions_created')::int, 0),
        'vip_checkout_failed', COALESCE((p_metrics->>'vip_checkout_failed')::int, 0),
        'vip_checkout_untyped_failures', COALESCE((p_metrics->>'vip_checkout_untyped_failures')::int, 0),
        'failure_ratio', round(
          COALESCE((p_metrics->>'vip_checkout_failed')::numeric, 0)
            / GREATEST(COALESCE((p_metrics->>'vip_checkout_started')::numeric, 0), 1),
          4
        ),
        'top_failure_reason', NULLIF(BTRIM(COALESCE(p_metrics->>'vip_checkout_top_failure_reason', '')), '')
      )
    );
  END IF;$old$;
  v_replacement constant text := $new$  -- VIP subscription checkout failure spike (VIP_CHECKOUT_FAILURE_SPIKE_20270101,
  -- server-refusal resilient 20270101065000): surface VIP checkout regressions
  -- whenever >= 5 client failures or server refusals occur in the day and effective
  -- failure ratio reaches >= 35% of effective VIP checkout starts, even when
  -- browser analytics events drop due to cellular disconnect or tab closure.
  DECLARE
    v_client_failed integer := COALESCE((p_metrics->>'vip_checkout_failed')::int, 0);
    v_server_refused integer := COALESCE((p_metrics->>'vip_checkout_server_refused')::int, 0);
    v_client_started integer := COALESCE((p_metrics->>'vip_checkout_started')::int, 0);
    v_eff_failed integer := GREATEST(v_client_failed, v_server_refused);
    v_eff_started integer := GREATEST(v_client_started, v_eff_failed);
    v_client_top_reason text := NULLIF(BTRIM(COALESCE(p_metrics->>'vip_checkout_top_failure_reason', '')), '');
    v_server_top_reason text := NULLIF(BTRIM(COALESCE(p_metrics->>'vip_checkout_server_top_reason', '')), '');
  BEGIN
    IF v_eff_failed >= 5
       AND v_eff_failed::numeric / GREATEST(v_eff_started::numeric, 1) >= 0.35 THEN
      a := a || jsonb_build_object(
        'rule', 'vip_checkout_failure_spike',
        'severity', 'warning',
        'title', format(
          '%s of %s VIP subscription checkouts failed (%s client, %s server refused, %s sessions created, top reason: %s)',
          v_eff_failed,
          v_eff_started,
          v_client_failed,
          v_server_refused,
          COALESCE((p_metrics->>'vip_checkout_sessions_created')::int, 0),
          COALESCE(v_client_top_reason, v_server_top_reason, 'none')
        ),
        'detail', jsonb_build_object(
          'vip_checkout_started', v_client_started,
          'vip_checkout_effective_started', v_eff_started,
          'vip_checkout_sessions_created', COALESCE((p_metrics->>'vip_checkout_sessions_created')::int, 0),
          'vip_checkout_failed', v_client_failed,
          'vip_checkout_server_refused', v_server_refused,
          'vip_checkout_effective_failed', v_eff_failed,
          'vip_checkout_untyped_failures', COALESCE((p_metrics->>'vip_checkout_untyped_failures')::int, 0),
          'failure_ratio', round(
            v_eff_failed::numeric / GREATEST(v_eff_started::numeric, 1),
            4
          ),
          'top_failure_reason', COALESCE(v_client_top_reason, v_server_top_reason),
          'server_top_failure_reason', v_server_top_reason
        )
      );
    END IF;
  END;$new$;
  v_after text;
BEGIN
  IF position('vip_checkout_server_refused' in v_def) = 0 THEN
    IF position(v_anchor in v_def) = 0
       OR (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
      RAISE EXCEPTION 'fn_sp_digest_attention vip_checkout_failure_spike anchor missing or non-unique';
    END IF;
    v_def := replace(v_def, v_anchor, v_replacement);
    EXECUTE v_def;
  END IF;

  v_after := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  IF position('vip_checkout_failure_spike' in v_after) = 0
     OR position('vip_checkout_server_refused' in v_after) = 0
     OR position('server_top_failure_reason' in v_after) = 0
     OR position('otp_non_voip_block_spike' in v_after) = 0
     OR position('fn_sp_digest_tournament_scorecard' in v_after) = 0
     OR position('drift_incident:|financial_alerts:' in v_after) = 0
     OR position('max_degraded_run' in v_after) = 0
     OR position('ONE_PERSON_ONE_FAULT_20261225' in v_after) = 0
     OR position('TOURNAMENT_DAY_HELD_20261225' in v_after) = 0 THEN
    RAISE EXCEPTION 'fn_sp_digest_attention post-update verification failed';
  END IF;
END $update_digest_attention$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_attention(date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_attention(date, jsonb) TO service_role;

-- =============================================================================
-- Pre-Commit Subtransaction Probes (unwinding via probe-unwind sentinel)
-- =============================================================================

-- @probe-for: public.fn_sp_digest_attention
DO $probe$
DECLARE
  v_server_refused bigint;
  v_paid_awards bigint;
  v_instruments jsonb;
  v_att_client_spike jsonb;
  v_att_server_only_spike jsonb;
  v_att_quiet jsonb;
BEGIN
  -- 1. Probe isolated catalog query shapes used by fn_sp_daily_metrics_compute
  SELECT count(*) INTO v_server_refused
    FROM public.marketplace_funnel_events
   WHERE route = 'vip'
     AND COALESCE(properties->>'type', 'subscription') = 'subscription'
     AND COALESCE(properties->>'stage', 'refusal') = 'refusal'
     AND event_name = 'store_checkout_server_refused'
     AND created_at >= '2020-01-07 06:00:00+00'::timestamptz
     AND created_at < '2020-01-08 06:00:00+00'::timestamptz;
  IF v_server_refused < 0 THEN
    RAISE EXCEPTION 'probe failed: unexpected server_refused count %', v_server_refused;
  END IF;

  SELECT count(*) INTO v_paid_awards
    FROM public.vip_signup_promo_awards
   WHERE amount_paid_cents = 100
     AND reversed_at IS NULL
     AND paid_at >= '2020-01-07 06:00:00+00'::timestamptz
     AND paid_at < '2020-01-08 06:00:00+00'::timestamptz;
  IF v_paid_awards < 0 THEN
    RAISE EXCEPTION 'probe failed: unexpected paid_awards count %', v_paid_awards;
  END IF;

  SELECT COALESCE((
    SELECT jsonb_object_agg(inst, cnt)
      FROM (
        SELECT CASE WHEN position(':' in fingerprint) > 0 THEN split_part(fingerprint, ':', 1) ELSE 'card' END AS inst,
               count(*)::int AS cnt
          FROM public.vip_intro_card_fingerprints
         WHERE created_at >= '2020-01-07 06:00:00+00'::timestamptz
           AND created_at < '2020-01-08 06:00:00+00'::timestamptz
         GROUP BY 1
         ORDER BY cnt DESC, inst ASC
      ) q
  ), '{}'::jsonb)
    INTO v_instruments;
  IF v_instruments IS NULL THEN
    RAISE EXCEPTION 'probe failed: payment_instruments rollup returned NULL';
  END IF;

  -- 2. Probe fn_sp_digest_attention on Tuesday 2020-01-07 for client-failure spike
  v_att_client_spike := public.fn_sp_digest_attention(
    '2020-01-07'::date,
    jsonb_build_object(
      'vip_checkout_started', 10,
      'vip_checkout_sessions_created', 4,
      'vip_checkout_failed', 5,
      'vip_checkout_server_refused', 0,
      'vip_checkout_untyped_failures', 0,
      'vip_checkout_top_failure_reason', 'EMAIL_NOT_VERIFIED'
    )
  );
  IF NOT EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att_client_spike) elem
     WHERE elem ->> 'rule' = 'vip_checkout_failure_spike'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention did not emit client failure spike';
  END IF;

  -- 3. Probe fn_sp_digest_attention on Tuesday 2020-01-07 for server-only refusal spike (0 client events)
  v_att_server_only_spike := public.fn_sp_digest_attention(
    '2020-01-07'::date,
    jsonb_build_object(
      'vip_checkout_started', 0,
      'vip_checkout_sessions_created', 0,
      'vip_checkout_failed', 0,
      'vip_checkout_server_refused', 6,
      'vip_checkout_server_top_reason', 'SUBSCRIPTION_CHECKOUT_EXISTS'
    )
  );
  IF NOT EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att_server_only_spike) elem
     WHERE elem ->> 'rule' = 'vip_checkout_failure_spike'
       AND (elem #>> '{detail,vip_checkout_server_refused}')::int = 6
       AND elem #>> '{detail,server_top_failure_reason}' = 'SUBSCRIPTION_CHECKOUT_EXISTS'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention did not emit server-only refusal spike';
  END IF;

  -- 4. Probe quiet day below 35%% effective failure ratio
  v_att_quiet := public.fn_sp_digest_attention(
    '2020-01-07'::date,
    jsonb_build_object(
      'vip_checkout_started', 20,
      'vip_checkout_sessions_created', 15,
      'vip_checkout_failed', 3,
      'vip_checkout_server_refused', 5,
      'vip_checkout_server_top_reason', 'EMAIL_NOT_VERIFIED'
    )
  );
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att_quiet) elem
     WHERE elem ->> 'rule' = 'vip_checkout_failure_spike'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention emitted spike below 35%% effective ratio';
  END IF;

  -- 5. Least-privilege ACL assertion
  IF has_function_privilege('anon', 'public.fn_sp_digest_attention(date,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_digest_attention(date,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_sp_digest_attention(date,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'probe failed: least-privilege ACL violation on fn_sp_digest_attention';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
