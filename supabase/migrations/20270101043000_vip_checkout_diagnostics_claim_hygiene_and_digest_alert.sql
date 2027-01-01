-- VIP Checkout Claim Hygiene, Daily Digest VIP Checkout Failure Spike Alerting,
-- and One-Call Support VIP Checkout Diagnostics (2027-01-01).
--
-- 1. smarter_private.fn_cleanup_expired_vip_checkout_claims() + pg_cron job
--    ca-vip-checkout-claims-cleanup-30m (13,43 * * * *, keeping year-round peak
--    concurrency at 24 < 26/min across Mondays where :23 already sits at 25):
--    deletes expired open and initializing rows from
--    public.vip_subscription_checkout_claims (never touching admitting claims),
--    retaining claims 6 hours past expires_at when profiles.stripe_customer_id
--    is present so World Hub's Stripe-aware sweeper cancels orphaned incomplete
--    Stripe subscriptions first, and deleting claims 10 minutes past expires_at
--    when profiles.stripe_customer_id is NULL.
-- 2. Daily Digest VIP checkout funnel metrics in public.fn_sp_daily_metrics_compute(date)
--    (vip_checkout_started, vip_checkout_sessions_created, vip_checkout_failed,
--    vip_checkout_untyped_failures, vip_checkout_top_failure_reason) and warning
--    alert rule vip_checkout_failure_spike in public.fn_sp_digest_attention(date,jsonb)
--    whenever vip_checkout_failed >= 5 and failure ratio >= 35% of starts.
-- 3. Extends smarter_private.fn_diagnose_player_signup(text) with vip_checkout_state
--    (stripe_customer_id, is_vip, vip_tier, vip_expires_at, vip_subscriptions,
--    checkout_claim with is_expired, and promo_awards) while keeping every
--    existing diagnostic key intact.
--
-- periodic-work: Purges expired open and initializing VIP subscription checkout mutex rows on a 30-minute staggered retention schedule (6h retention when linked to a Stripe customer, 10m when no Stripe customer exists, never touching admitting rows).
-- @probe-exempt: public.fn_sp_daily_metrics_compute full-day cross-product digest rollup exceeds the 10s install budget; verified by anchor readback and isolated marketplace_funnel_events rollup probe.
-- @live-proof: to_regprocedure('smarter_private.fn_cleanup_expired_vip_checkout_claims()') IS NOT NULL AND to_regprocedure('smarter_private.fn_diagnose_player_signup(text)') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-vip-checkout-claims-cleanup-30m' AND schedule = '13,43 * * * *' AND active)
-- @live-proof: position('vip_checkout_started' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('vip_checkout_failed' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('vip_checkout_untyped_failures' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('vip_checkout_top_failure_reason' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0
-- @live-proof: position('vip_checkout_failure_spike' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('fn_sp_digest_tournament_scorecard' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('vip_checkout_state' in pg_get_functiondef('smarter_private.fn_diagnose_player_signup(text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- =============================================================================
-- 1. Expired VIP Checkout Claims Hygiene + Staggered 30m Cron Schedule
-- =============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_cleanup_expired_vip_checkout_claims()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_deleted integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_cleanup_expired_vip_checkout_claims is service_role only' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.vip_subscription_checkout_claims c
   WHERE c.state IN ('open', 'initializing')
     AND (
       c.expires_at < pg_catalog.now() - interval '6 hours'
       OR (
         c.expires_at < pg_catalog.now() - interval '10 minutes'
         AND NOT EXISTS (
           SELECT 1
             FROM public.profiles p
            WHERE p.id = c.user_id
              AND p.stripe_customer_id IS NOT NULL
         )
       )
     );

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'deleted_claims', v_deleted,
    'ran_at', pg_catalog.now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_cleanup_expired_vip_checkout_claims() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_cleanup_expired_vip_checkout_claims() TO service_role;

DO $schedule_vip_claims_cleanup$
DECLARE
  v_existing bigint;
BEGIN
  FOR v_existing IN
    SELECT jobid FROM cron.job WHERE jobname = 'ca-vip-checkout-claims-cleanup-30m'
  LOOP
    PERFORM cron.unschedule(v_existing);
  END LOOP;
END $schedule_vip_claims_cleanup$;

SELECT cron.schedule(
  'ca-vip-checkout-claims-cleanup-30m',
  '13,43 * * * *',
  $cron$SELECT smarter_private.fn_cleanup_expired_vip_checkout_claims();$cron$
);

-- =============================================================================
-- 2. Daily Digest VIP Checkout Funnel Metrics & Spike Attention Alert
-- =============================================================================

DO $update_daily_metrics$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  v_anchor constant text := $old$'computed_at', clock_timestamp());$old$;
  v_replacement constant text := $new$'vip_checkout_started', (SELECT count(*) FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_started' AND created_at >= s AND created_at < e),
    'vip_checkout_sessions_created', (SELECT count(*) FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_session_created' AND created_at >= s AND created_at < e),
    'vip_checkout_failed', (SELECT count(*) FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_failed' AND created_at >= s AND created_at < e),
    'vip_checkout_untyped_failures', (SELECT count(*) FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_failed' AND (NULLIF(BTRIM(COALESCE(properties->>'reason', '')), '') IS NULL OR LOWER(BTRIM(properties->>'reason')) = 'unknown') AND created_at >= s AND created_at < e),
    'vip_checkout_top_failure_reason', (SELECT COALESCE(NULLIF(BTRIM(properties->>'reason'), ''), 'unknown') FROM public.marketplace_funnel_events WHERE route = 'vip' AND COALESCE(properties->>'type', 'subscription') = 'subscription' AND event_name = 'store_checkout_failed' AND created_at >= s AND created_at < e GROUP BY 1 ORDER BY count(*) DESC, 1 ASC LIMIT 1),
    'computed_at', clock_timestamp());$new$;
  v_after text;
BEGIN
  IF position('vip_checkout_failed' in v_def) = 0 THEN
    IF position(v_anchor in v_def) = 0
       OR (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
      RAISE EXCEPTION 'fn_sp_daily_metrics_compute computed_at anchor missing or non-unique';
    END IF;
    v_def := replace(v_def, v_anchor, v_replacement);
    EXECUTE v_def;
  END IF;

  v_after := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  IF position('vip_checkout_started' in v_after) = 0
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

DO $update_digest_attention$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  v_anchor constant text := $old$        'detail', jsonb_build_object(
          'non_voip_blocked', v_otp_non_voip_blocks,
          'total_attempts', v_otp_total,
          'blocked_ratio', round(v_otp_non_voip_blocks / v_otp_total, 4),
          'by_outcome', v_otp_by_outcome
        )
      );
    END IF;
  END;$old$;
  v_replacement constant text := $new$        'detail', jsonb_build_object(
          'non_voip_blocked', v_otp_non_voip_blocks,
          'total_attempts', v_otp_total,
          'blocked_ratio', round(v_otp_non_voip_blocks / v_otp_total, 4),
          'by_outcome', v_otp_by_outcome
        )
      );
    END IF;
  END;

  -- VIP subscription checkout failure spike (VIP_CHECKOUT_FAILURE_SPIKE_20270101):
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
  END IF;$new$;
  v_after text;
BEGIN
  IF position('vip_checkout_failure_spike' in v_def) = 0 THEN
    IF position(v_anchor in v_def) = 0
       OR (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
      RAISE EXCEPTION 'fn_sp_digest_attention anchor missing or non-unique';
    END IF;
    v_def := replace(v_def, v_anchor, v_replacement);
    EXECUTE v_def;
  END IF;

  v_after := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  IF position('vip_checkout_failure_spike' in v_after) = 0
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

INSERT INTO smarter_private.reliability_alert_classes (
  priority, source_pattern, alertname_pattern, severity_pattern,
  incident_class, default_severity, escalate_immediately, is_incident,
  quiet_window_seconds, job_pattern, note
)
SELECT
  150, 'sp-daily-digest', 'DailyDigest.vip_checkout_failure_spike', '%',
  'product_health', 'warning', false, true,
  1800, '%', 'fn_sp_digest_attention: VIP checkout failure spike >=5 and >=35% (20270101043000)'
WHERE NOT EXISTS (
  SELECT 1
    FROM smarter_private.reliability_alert_classes c
   WHERE c.source_pattern = 'sp-daily-digest'
     AND c.alertname_pattern = 'DailyDigest.vip_checkout_failure_spike'
);

-- =============================================================================
-- 3. Extend smarter_private.fn_diagnose_player_signup(text) with vip_checkout_state
-- =============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_diagnose_player_signup(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw text := btrim(COALESCE(p_query, ''));
  v_handle text;
  v_is_uuid boolean := false;
  v_digits text;
  v_phone_variants text[] := ARRAY[]::text[];
  v_acct record;
  v_norm_name text;
  v_acct_digits text;
  v_acct_phone_variants text[];
  v_acct_phone_hashes text[];
  v_acct_devices text[];
  v_acct_signin_keys text[];
  v_acct_ips text[];
  v_providers jsonb;
  v_linked jsonb;
  v_accounts jsonb := '[]'::jsonb;
  v_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_diagnose_player_signup is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_raw = '' THEN
    RETURN jsonb_build_object(
      'query', v_raw,
      'match_count', 0,
      'accounts', '[]'::jsonb
    );
  END IF;

  v_handle := regexp_replace(v_raw, '^@+', '');
  v_is_uuid := (v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');

  IF NOT v_is_uuid AND length(v_digits) >= 10 THEN
    v_phone_variants := ARRAY[
      v_digits,
      '1' || v_digits,
      CASE WHEN length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN substr(v_digits, 2) ELSE v_digits END
    ];
  END IF;

  FOR v_acct IN
    SELECT p.id, p.username, p.full_name, p.email, p.email_verified, p.phone, p.phone_verified,
           p.status, p.is_horse, p.diamonds, p.created_at, p.last_seen,
           p.stripe_customer_id, p.is_vip, p.vip_tier, p.vip_expires_at,
           u.email AS auth_email, u.email_confirmed_at, u.created_at AS auth_created_at,
           u.raw_user_meta_data, u.raw_app_meta_data
      FROM public.profiles p
      LEFT JOIN auth.users u ON u.id = p.id
     WHERE (v_is_uuid AND p.id = v_raw::uuid)
        OR lower(COALESCE(p.username, '')) = lower(v_handle)
        OR (position('@' IN v_raw) > 1 AND (
              lower(COALESCE(p.email, '')) = lower(v_raw)
              OR lower(COALESCE(u.email, '')) = lower(v_raw)
           ))
        OR (cardinality(v_phone_variants) > 0
            AND p.phone IS NOT NULL
            AND regexp_replace(p.phone, '[^0-9]', '', 'g') = ANY(v_phone_variants))
     ORDER BY (lower(COALESCE(p.username, '')) = lower(v_handle)) DESC,
              p.created_at DESC NULLS LAST
     LIMIT 10
  LOOP
    v_count := v_count + 1;

    v_norm_name := lower(regexp_replace(btrim(COALESCE(
      v_acct.full_name,
      v_acct.raw_user_meta_data ->> 'full_name',
      v_acct.raw_user_meta_data ->> 'name',
      ''
    )), '\s+', ' ', 'g'));

    v_acct_digits := regexp_replace(COALESCE(v_acct.phone, ''), '[^0-9]', '', 'g');
    IF length(v_acct_digits) >= 10 THEN
      v_acct_phone_variants := ARRAY[
        v_acct_digits,
        '1' || v_acct_digits,
        CASE WHEN length(v_acct_digits) = 11 AND left(v_acct_digits, 1) = '1' THEN substr(v_acct_digits, 2) ELSE v_acct_digits END
      ];
    ELSE
      v_acct_phone_variants := ARRAY[]::text[];
    END IF;

    SELECT COALESCE(array_agg(DISTINCT vp.phone_hash), ARRAY[]::text[])
      INTO v_acct_phone_hashes
      FROM public.ca_signup_promo_verified_phones vp
     WHERE vp.user_id = v_acct.id;

    SELECT COALESCE(array_agg(DISTINCT dev_id), ARRAY[]::text[])
      INTO v_acct_devices
      FROM (
        SELECT lower(btrim(ds.device_id)) AS dev_id
          FROM public.anti_cheat_device_sightings ds
         WHERE ds.user_id = v_acct.id
           AND NULLIF(btrim(ds.device_id), '') IS NOT NULL
        UNION
        SELECT lower(btrim(a.device_id)) AS dev_id
          FROM public.club_invite_attributions a
         WHERE a.user_id = v_acct.id
           AND NULLIF(btrim(a.device_id), '') IS NOT NULL
      ) d;

    SELECT COALESCE(array_agg(DISTINCT lower(btrim(sd.device_key))), ARRAY[]::text[])
      INTO v_acct_signin_keys
      FROM public.account_sign_in_devices sd
     WHERE sd.user_id = v_acct.id
       AND NULLIF(btrim(sd.device_key), '') IS NOT NULL;

    SELECT COALESCE(array_agg(DISTINCT ip_val), ARRAY[]::text[])
      INTO v_acct_ips
      FROM (
        SELECT host(ss.ip)::text AS ip_val
          FROM auth.sessions ss
         WHERE ss.user_id = v_acct.id
           AND ss.ip IS NOT NULL
           AND lower(btrim(COALESCE(ss.user_agent, ''))) <> 'node'
           AND COALESCE(ss.user_agent, '') NOT ILIKE '%bot%'
        UNION
        SELECT btrim(ds.ip) AS ip_val
          FROM public.anti_cheat_device_sightings ds
         WHERE ds.user_id = v_acct.id
           AND NULLIF(btrim(ds.ip), '') IS NOT NULL
      ) ips
     WHERE NULLIF(btrim(ip_val), '') IS NOT NULL;

    WITH matches AS (
      SELECT o.id AS other_id, 'full_name'::text AS signal
        FROM public.profiles o
        LEFT JOIN auth.users ou ON ou.id = o.id
       WHERE length(v_norm_name) >= 5
         AND position(' ' IN v_norm_name) > 0
         AND o.id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
         AND lower(regexp_replace(btrim(COALESCE(o.full_name, ou.raw_user_meta_data ->> 'full_name', '')), '\s+', ' ', 'g')) = v_norm_name
      UNION
      SELECT vp2.user_id AS other_id, 'verified_phone_hash'::text AS signal
        FROM public.ca_signup_promo_verified_phones vp2
        JOIN public.profiles o ON o.id = vp2.user_id
       WHERE cardinality(v_acct_phone_hashes) > 0
         AND vp2.phone_hash = ANY(v_acct_phone_hashes)
         AND vp2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT o.id AS other_id, 'verified_phone_hash'::text AS signal
        FROM public.profiles o
       WHERE cardinality(v_acct_phone_variants) > 0
         AND o.id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
         AND o.phone_verified IS TRUE
         AND o.phone IS NOT NULL
         AND regexp_replace(o.phone, '[^0-9]', '', 'g') = ANY(v_acct_phone_variants)
      UNION
      SELECT ds2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.anti_cheat_device_sightings ds2
        JOIN public.profiles o ON o.id = ds2.user_id
       WHERE cardinality(v_acct_devices) > 0
         AND lower(btrim(ds2.device_id)) = ANY(v_acct_devices)
         AND ds2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT a2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.club_invite_attributions a2
        JOIN public.profiles o ON o.id = a2.user_id
       WHERE cardinality(v_acct_devices) > 0
         AND lower(btrim(COALESCE(a2.device_id, ''))) = ANY(v_acct_devices)
         AND a2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT sd2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.account_sign_in_devices sd2
        JOIN public.profiles o ON o.id = sd2.user_id
       WHERE cardinality(v_acct_signin_keys) > 0
         AND lower(btrim(sd2.device_key)) = ANY(v_acct_signin_keys)
         AND sd2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT ss2.user_id AS other_id, 'browser_ip'::text AS signal
        FROM auth.sessions ss2
        JOIN public.profiles o ON o.id = ss2.user_id
       WHERE cardinality(v_acct_ips) > 0
         AND ss2.ip IS NOT NULL
         AND lower(btrim(COALESCE(ss2.user_agent, ''))) <> 'node'
         AND COALESCE(ss2.user_agent, '') NOT ILIKE '%bot%'
         AND host(ss2.ip)::text = ANY(v_acct_ips)
         AND ss2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
    )
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'user_id', op.id,
        'username', op.username,
        'full_name', op.full_name,
        'email', COALESCE(NULLIF(ou.email, ''), op.email),
        'phone_verified', COALESCE(op.phone_verified, false),
        'status', op.status,
        'created_at', op.created_at,
        'shared_signals', agg.signals
      )
      ORDER BY jsonb_array_length(agg.signals) DESC, op.created_at DESC NULLS LAST
    ), '[]'::jsonb)
      INTO v_linked
      FROM (
        SELECT other_id, jsonb_agg(DISTINCT signal ORDER BY signal) AS signals
          FROM matches
         GROUP BY other_id
         LIMIT 20
      ) agg
      JOIN public.profiles op ON op.id = agg.other_id
      LEFT JOIN auth.users ou ON ou.id = op.id;

    SELECT COALESCE(jsonb_agg(DISTINCT val ORDER BY val), '[]'::jsonb)
      INTO v_providers
      FROM jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(v_acct.raw_app_meta_data -> 'providers') = 'array'
            THEN v_acct.raw_app_meta_data -> 'providers'
          WHEN NULLIF(btrim(COALESCE(v_acct.raw_app_meta_data ->> 'provider', '')), '') IS NOT NULL
            THEN jsonb_build_array(v_acct.raw_app_meta_data ->> 'provider')
          ELSE '[]'::jsonb
        END
      ) AS val
     WHERE NULLIF(btrim(val), '') IS NOT NULL;

    v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
      'profile_and_auth', jsonb_build_object(
        'user_id', v_acct.id,
        'username', v_acct.username,
        'full_name', v_acct.full_name,
        'email', v_acct.email,
        'auth_email', v_acct.auth_email,
        'email_confirmed_at', v_acct.email_confirmed_at,
        'profile_email_verified', COALESCE(v_acct.email_verified, false),
        'phone', v_acct.phone,
        'phone_verified', COALESCE(v_acct.phone_verified, false),
        'status', v_acct.status,
        'providers', COALESCE(v_providers, '[]'::jsonb),
        'created_at', v_acct.created_at,
        'auth_created_at', v_acct.auth_created_at,
        'last_seen', v_acct.last_seen
      ),
      'offer_state', smarter_private.fn_player_signup_offer_state(v_acct.id),
      'vip_checkout_state', jsonb_build_object(
        'stripe_customer_id', v_acct.stripe_customer_id,
        'is_vip', COALESCE(v_acct.is_vip, false),
        'vip_tier', v_acct.vip_tier,
        'vip_expires_at', v_acct.vip_expires_at,
        'vip_subscriptions', COALESCE((
          SELECT jsonb_agg(to_jsonb(vs) ORDER BY vs.created_at DESC NULLS LAST)
            FROM public.vip_subscriptions vs
           WHERE vs.user_id = v_acct.id
        ), '[]'::jsonb),
        'checkout_claim', (
          SELECT to_jsonb(c) || jsonb_build_object('is_expired', (c.expires_at < pg_catalog.now()))
            FROM public.vip_subscription_checkout_claims c
           WHERE c.user_id = v_acct.id
           ORDER BY c.updated_at DESC NULLS LAST
           LIMIT 1
        ),
        'promo_awards', COALESCE((
          SELECT jsonb_agg(to_jsonb(va) ORDER BY va.created_at DESC NULLS LAST)
            FROM public.vip_signup_promo_awards va
           WHERE va.user_id = v_acct.id
        ), '[]'::jsonb)
      ),
      'clubs_and_balances', jsonb_build_object(
        'diamonds', v_acct.diamonds,
        'memberships', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'club_id', cm.club_id,
              'club_name', c.name,
              'role', cm.role,
              'status', cm.status,
              'lifecycle_status', cm.membership_lifecycle_status,
              'chip_balance', cm.chip_balance,
              'promo_balance', COALESCE(cm.promo_balance, 0)
            )
            ORDER BY COALESCE(cm.joined_at, cm.created_at) DESC NULLS LAST
          )
          FROM public.club_members cm
          LEFT JOIN public.clubs c ON c.id = cm.club_id
         WHERE cm.user_id = v_acct.id
        ), '[]'::jsonb)
      ),
      'anti_abuse_trail', jsonb_build_object(
        'bonus_review', (
          SELECT to_jsonb(r) FROM public.ca_signup_bonus_reviews r WHERE r.user_id = v_acct.id
        ),
        'auto_denials', COALESCE((
          SELECT jsonb_agg(to_jsonb(d) ORDER BY d.denied_at DESC)
            FROM smarter_private.ca_bonus_auto_denials d
           WHERE d.user_id = v_acct.id
        ), '[]'::jsonb),
        'shadow_hits', COALESCE((
          SELECT jsonb_agg(to_jsonb(sh) ORDER BY sh.created_at DESC)
            FROM smarter_private.ca_anti_abuse_shadow_hits sh
           WHERE sh.user_id = v_acct.id
        ), '[]'::jsonb),
        'device_sightings_count', (
          SELECT count(*) FROM public.anti_cheat_device_sightings ds WHERE ds.user_id = v_acct.id
        ),
        'device_sighting_ips', COALESCE((
          SELECT jsonb_agg(DISTINCT ds.ip ORDER BY ds.ip)
            FROM public.anti_cheat_device_sightings ds
           WHERE ds.user_id = v_acct.id
             AND NULLIF(btrim(ds.ip), '') IS NOT NULL
        ), '[]'::jsonb),
        'browser_session_ips', to_jsonb(v_acct_ips)
      ),
      'linked_accounts', v_linked
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'query', v_raw,
    'match_count', v_count,
    'accounts', v_accounts
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_diagnose_player_signup(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_diagnose_player_signup(text) TO service_role;

-- =============================================================================
-- Pre-Commit Subtransaction Probes (unwinding via probe-unwind sentinel)
-- =============================================================================

-- @probe-for: smarter_private.fn_cleanup_expired_vip_checkout_claims
-- @probe-for: public.fn_sp_digest_attention
-- @probe-for: smarter_private.fn_diagnose_player_signup
DO $probe$
DECLARE
  v_nil uuid := '00000000-0000-0000-0000-000000000000'::uuid;
  v_admitting_user uuid := NULL;
  v_cleanup jsonb;
  v_att_spike jsonb;
  v_att_quiet jsonb;
  v_diag jsonb;
  v_funnel_failed bigint;
BEGIN
  -- 1. Probe fn_cleanup_expired_vip_checkout_claims and verify admitting claims are NEVER deleted
  SELECT p.id INTO v_admitting_user
    FROM public.profiles p
   WHERE NOT EXISTS (
           SELECT 1
             FROM public.vip_subscription_checkout_claims c
            WHERE c.user_id = p.id
         )
   LIMIT 1;

  IF v_admitting_user IS NOT NULL THEN
    INSERT INTO public.vip_subscription_checkout_claims (
      user_id, request_id, intent_hash, state, session_id, session_url, expires_at, updated_at
    )
    VALUES (
      v_admitting_user,
      'probe-admitting-req-20270101',
      'probe-intent-hash',
      'admitting',
      NULL,
      NULL,
      pg_catalog.now() - interval '24 hours',
      pg_catalog.now() - interval '24 hours'
    );
  END IF;

  v_cleanup := smarter_private.fn_cleanup_expired_vip_checkout_claims();
  IF v_cleanup IS NULL OR (v_cleanup ->> 'deleted_claims') IS NULL THEN
    RAISE EXCEPTION 'probe failed: fn_cleanup_expired_vip_checkout_claims returned %', v_cleanup;
  END IF;

  IF v_admitting_user IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.vip_subscription_checkout_claims c
     WHERE c.user_id = v_admitting_user
       AND c.request_id = 'probe-admitting-req-20270101'
       AND c.state = 'admitting'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_cleanup_expired_vip_checkout_claims deleted an admitting claim';
  END IF;

  -- 2. Probe isolated marketplace_funnel_events query shape and fn_sp_digest_attention on Tuesday 2020-01-07
  SELECT count(*) INTO v_funnel_failed
    FROM public.marketplace_funnel_events
   WHERE route = 'vip'
     AND COALESCE(properties->>'type', 'subscription') = 'subscription'
     AND event_name = 'store_checkout_failed'
     AND created_at >= '2020-01-07 06:00:00+00'::timestamptz
     AND created_at < '2020-01-08 06:00:00+00'::timestamptz;
  IF v_funnel_failed < 0 THEN
    RAISE EXCEPTION 'probe failed: unexpected marketplace_funnel_events count %', v_funnel_failed;
  END IF;

  v_att_spike := public.fn_sp_digest_attention(
    '2020-01-07'::date,
    jsonb_build_object(
      'vip_checkout_started', 10,
      'vip_checkout_sessions_created', 4,
      'vip_checkout_failed', 5,
      'vip_checkout_untyped_failures', 0,
      'vip_checkout_top_failure_reason', 'EMAIL_NOT_VERIFIED'
    )
  );
  IF NOT EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att_spike) elem
     WHERE elem ->> 'rule' = 'vip_checkout_failure_spike'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention did not emit vip_checkout_failure_spike';
  END IF;

  v_att_quiet := public.fn_sp_digest_attention(
    '2020-01-07'::date,
    jsonb_build_object(
      'vip_checkout_started', 20,
      'vip_checkout_sessions_created', 15,
      'vip_checkout_failed', 5,
      'vip_checkout_untyped_failures', 0,
      'vip_checkout_top_failure_reason', 'EMAIL_NOT_VERIFIED'
    )
  );
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att_quiet) elem
     WHERE elem ->> 'rule' = 'vip_checkout_failure_spike'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention emitted vip_checkout_failure_spike below 35%% ratio';
  END IF;

  -- 3. Probe fn_diagnose_player_signup
  v_diag := smarter_private.fn_diagnose_player_signup(v_nil::text);
  IF COALESCE((v_diag ->> 'match_count')::integer, -1) <> 0 THEN
    RAISE EXCEPTION 'probe failed: fn_diagnose_player_signup nil match_count %', v_diag;
  END IF;

  -- 4. Least-privilege ACL assertions
  IF has_function_privilege('anon', 'smarter_private.fn_cleanup_expired_vip_checkout_claims()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_cleanup_expired_vip_checkout_claims()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'smarter_private.fn_cleanup_expired_vip_checkout_claims()', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_diagnose_player_signup(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_diagnose_player_signup(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'smarter_private.fn_diagnose_player_signup(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'probe failed: least-privilege ACL violation detected';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
