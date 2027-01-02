-- @standalone-clubs: Midway Union / KINGS CLUB house signup and Meta ad-offer reconciliation, stale-offer expiry, and preflight telemetry apply exclusively to the Midway Union promo wallet; standalone clubs operate independent club-funded promo campaigns and promo wallets via fn_club_promo_claim and fn_club_promo_wallet_send.
-- @replaces-md5: smarter_private.fn_reconcile_verified_signup_bonuses(integer)=2be9b01ecd8f9910d1fa396ff51653f9
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'smarter_private' AND p.proname = 'fn_expire_stale_pending_ad_offers')) AND (SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'fn_kings_club_payout_preflight')) AND (SELECT pg_get_functiondef('smarter_private.fn_reconcile_verified_signup_bonuses(integer)'::regprocedure) LIKE '%fn_expire_stale_pending_ad_offers%') AND (SELECT COALESCE((public.fn_kings_club_payout_preflight() ->> 'ok')::boolean, false))
-- Hardening suite for KINGS CLUB auto-payout pipeline:
-- 1. smarter_private.fn_expire_stale_pending_ad_offers(p_days) expires unverified pending
--    offers older than p_days (or pre-window chips25 offers) and syncs club_invite_ticket_queue.
-- 2. smarter_private.fn_reconcile_verified_signup_bonuses(p_limit) retries transient
--    sp_signup_welcome_back_awards.status = 'failed' rows (>15m old, <7d old) and runs
--    fn_expire_stale_pending_ad_offers(14) on each 30m sweep (zero new cron jobs).
-- 3. public.fn_kings_club_payout_preflight() exposes live freeze, break-held, failed-award,
--    pause-switch, daily-cap, promo-wallet (union_wallets.promo_wallet), and pg_cron health.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.fn_expire_stale_pending_ad_offers(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_days        integer := GREATEST(1, LEAST(COALESCE(p_days, 14), 90));
  v_expired_ids uuid[];
  v_offer_cnt   integer := 0;
  v_queue_cnt   integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_expire_stale_pending_ad_offers is service_role only' USING ERRCODE = '42501';
  END IF;

  WITH expired AS (
    UPDATE public.club_invite_promo_offers o
       SET status = 'expired',
           hold_reason = 'stale_unverified_expired',
           expired_at = COALESCE(o.expired_at, clock_timestamp()),
           updated_at = clock_timestamp()
      FROM public.profiles p
     WHERE p.id = o.user_id
       AND o.status = 'pending'
       AND NOT (COALESCE(p.phone_verified, false) IS TRUE AND COALESCE(p.email_verified, false) IS TRUE)
       AND (
         o.created_at < clock_timestamp() - make_interval(days => v_days)
         OR (
           o.offer_type = 'chips25'
           AND p.created_at < smarter_private.free_signup_chips_from()
         )
       )
    RETURNING o.user_id
  )
  SELECT array_agg(user_id), count(*)
    INTO v_expired_ids, v_offer_cnt
    FROM expired;

  IF v_offer_cnt > 0 AND v_expired_ids IS NOT NULL THEN
    UPDATE public.club_invite_ticket_queue q
       SET ticket_status = 'declined',
           auto_payout_status = 'expired',
           updated_at = clock_timestamp()
     WHERE q.user_id = ANY(v_expired_ids)
       AND q.ticket_status = 'pending';
    GET DIAGNOSTICS v_queue_cnt = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'days', v_days,
    'expired_offers', COALESCE(v_offer_cnt, 0),
    'expired_queue_rows', COALESCE(v_queue_cnt, 0)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_limit          integer := GREATEST(0, LEAST(COALESCE(p_limit, 25), 100));
  v_cand           record;
  v_failed_cand    record;
  v_has_sighting   boolean;
  v_session        record;
  v_attr_device    text;
  v_signin_key     text;
  v_seed_device_id text;
  v_other          record;
  v_res            jsonb;
  v_status         text;
  v_processed      integer := 0;
  v_seeded         integer := 0;
  v_granted        integer := 0;
  v_denied         integer := 0;
  v_deferred       integer := 0;
  v_retried_failed integer := 0;
  v_expiry         jsonb := '{}'::jsonb;
  v_items          jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_reconcile_verified_signup_bonuses is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_limit = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'completed',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'retried_failed', 0,
      'expired_stale_offers', 0,
      'items', '[]'::jsonb
    );
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'frozen',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'retried_failed', 0,
      'expired_stale_offers', 0,
      'items', '[]'::jsonb
    );
  END IF;

  FOR v_cand IN
    SELECT p.id AS user_id, p.username, p.created_at
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE LEAST(p.created_at, u.created_at) >= smarter_private.free_signup_chips_from()
       AND LEAST(p.created_at, u.created_at) < smarter_private.free_signup_chips_until()
       AND p.phone_verified IS TRUE
       AND smarter_private.is_december_free_signup(p.id)
       AND smarter_private.december_signup_chips_unclaimed(p.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_signup_bonus_reviews r
          WHERE r.user_id = p.id
            AND r.decision = 'denied'
       )
       AND EXISTS (
         SELECT 1
           FROM public.club_members cm
          WHERE cm.user_id = p.id
            AND cm.role <> 'owner'
            AND COALESCE(cm.is_active, true)
            AND COALESCE(cm.status, 'active') IN ('active', 'approved')
            AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
       )
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting')
     ORDER BY p.created_at ASC
     LIMIT v_limit
  LOOP
    v_has_sighting := EXISTS (
      SELECT 1
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = v_cand.user_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    );

    IF NOT v_has_sighting THEN
      v_seed_device_id := NULL;
      v_attr_device := NULL;
      v_signin_key := NULL;

      SELECT host(ss.ip)::text AS ip_text,
             left(btrim(ss.user_agent), 300) AS ua_text,
             COALESCE(ss.updated_at, ss.created_at, clock_timestamp()) AS seen_at
        INTO v_session
        FROM auth.sessions ss
       WHERE ss.user_id = v_cand.user_id
         AND ss.ip IS NOT NULL
         AND ss.user_agent IS NOT NULL
         AND btrim(ss.user_agent) <> ''
         AND lower(btrim(ss.user_agent)) <> 'node'
         AND ss.user_agent NOT ILIKE '%bot%'
         AND ss.user_agent NOT ILIKE '%headless%'
         AND ss.user_agent NOT ILIKE '%playwright%'
       ORDER BY COALESCE(ss.updated_at, ss.created_at) DESC, ss.created_at DESC
       LIMIT 1;

      IF FOUND AND NULLIF(btrim(v_session.ip_text), '') IS NOT NULL THEN
        SELECT lower(btrim(a.device_id))
          INTO v_attr_device
          FROM public.club_invite_attributions a
         WHERE a.user_id = v_cand.user_id
           AND a.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         ORDER BY COALESCE(a.joined_at, a.verified_at, a.claimed_at) DESC NULLS LAST
         LIMIT 1;

        IF v_attr_device IS NOT NULL THEN
          v_seed_device_id := v_attr_device;
        ELSE
          SELECT lower(btrim(d.device_key))
            INTO v_signin_key
            FROM public.account_sign_in_devices d
           WHERE d.user_id = v_cand.user_id
             AND NULLIF(btrim(d.device_key), '') IS NOT NULL
           ORDER BY d.last_seen_at DESC
           LIMIT 1;

          IF v_signin_key IS NOT NULL THEN
            IF v_signin_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              v_seed_device_id := v_signin_key;
            ELSE
              v_seed_device_id := md5('account-sign-in-device:' || v_signin_key)::uuid::text;
            END IF;

            FOR v_other IN
              SELECT DISTINCT d2.user_id,
                     COALESCE(
                       (SELECT host(s2.ip)::text
                          FROM auth.sessions s2
                         WHERE s2.user_id = d2.user_id
                           AND s2.ip IS NOT NULL
                           AND COALESCE(lower(btrim(s2.user_agent)), '') <> 'node'
                         ORDER BY COALESCE(s2.updated_at, s2.created_at) DESC
                         LIMIT 1),
                       ''
                     ) AS ip_text,
                     d2.first_seen_at,
                     d2.last_seen_at
                FROM public.account_sign_in_devices d2
                JOIN public.profiles op ON op.id = d2.user_id
               WHERE lower(btrim(d2.device_key)) = v_signin_key
                 AND d2.user_id <> v_cand.user_id
                 AND NOT COALESCE(op.is_horse, false)
            LOOP
              INSERT INTO public.anti_cheat_device_sightings
                (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
              VALUES
                (v_other.user_id, v_seed_device_id, COALESCE(v_other.ip_text, ''), 'account_sign_in_device_mirror',
                 COALESCE(v_other.first_seen_at, clock_timestamp()), COALESCE(v_other.last_seen_at, clock_timestamp()), 1)
              ON CONFLICT (user_id, device_id, ip) DO NOTHING;
            END LOOP;
          END IF;
        END IF;

        IF v_seed_device_id IS NOT NULL THEN
          INSERT INTO public.anti_cheat_device_sightings
            (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
          VALUES
            (v_cand.user_id, v_seed_device_id, v_session.ip_text, v_session.ua_text,
             v_session.seen_at, clock_timestamp(), 1)
          ON CONFLICT (user_id, device_id, ip) DO NOTHING;

          v_seeded := v_seeded + 1;
          v_has_sighting := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_has_sighting THEN
      v_deferred := v_deferred + 1;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'user_id', v_cand.user_id,
        'username', v_cand.username,
        'seeded', false,
        'status', 'awaiting_browser_session_or_device'
      ));
      CONTINUE;
    END IF;

    v_processed := v_processed + 1;
    v_res := public.fn_ca_signup_bonus(v_cand.user_id);
    v_status := COALESCE(v_res ->> 'status', 'unknown');

    IF COALESCE((v_res ->> 'success')::boolean, false) OR v_status IN ('granted', 'already_claimed') THEN
      v_granted := v_granted + 1;
    ELSIF v_status LIKE 'auto_denied%' OR v_status IN ('review_denied', 'existing_player', 'chip_dumping_disqualified') THEN
      v_denied := v_denied + 1;
    ELSE
      v_deferred := v_deferred + 1;
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'user_id', v_cand.user_id,
      'username', v_cand.username,
      'status', v_status,
      'success', COALESCE((v_res ->> 'success')::boolean, false)
    ));
  END LOOP;

  -- Pass 2: retry transient sp_signup_welcome_back_awards failures (>15m old, <7d old)
  -- that were not permanently denied, bounded by remaining v_limit.
  IF v_processed < v_limit THEN
    FOR v_failed_cand IN
      SELECT w.user_id, p.username
        FROM public.sp_signup_welcome_back_awards w
        JOIN public.profiles p ON p.id = w.user_id
       WHERE w.status = 'failed'
         AND COALESCE(w.failed_at, w.updated_at) < clock_timestamp() - interval '15 minutes'
         AND COALESCE(w.failed_at, w.updated_at) >= clock_timestamp() - interval '7 days'
         AND p.phone_verified IS TRUE
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_signup_bonus_reviews r
            WHERE r.user_id = w.user_id
              AND r.decision = 'denied'
         )
         AND NOT smarter_private.bankroll_challenge_has_chip_dumping(w.user_id)
       ORDER BY COALESCE(w.failed_at, w.updated_at) ASC
       LIMIT GREATEST(0, v_limit - v_processed)
    LOOP
      v_processed := v_processed + 1;
      v_retried_failed := v_retried_failed + 1;
      v_res := public.fn_ca_signup_bonus(v_failed_cand.user_id);
      v_status := COALESCE(v_res ->> 'status', 'unknown');

      IF COALESCE((v_res ->> 'success')::boolean, false) OR v_status IN ('granted', 'already_claimed') THEN
        v_granted := v_granted + 1;
      ELSIF v_status LIKE 'auto_denied%' OR v_status IN ('review_denied', 'existing_player', 'chip_dumping_disqualified') THEN
        v_denied := v_denied + 1;
      ELSE
        v_deferred := v_deferred + 1;
      END IF;

      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'user_id', v_failed_cand.user_id,
        'username', v_failed_cand.username,
        'status', v_status,
        'retried_failed', true,
        'success', COALESCE((v_res ->> 'success')::boolean, false)
      ));
    END LOOP;
  END IF;

  -- Pass 3: expire stale unverified pending ad offers (14d or pre-window)
  v_expiry := smarter_private.fn_expire_stale_pending_ad_offers(14);

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'completed',
    'processed', v_processed,
    'seeded_sightings', v_seeded,
    'granted', v_granted,
    'denied', v_denied,
    'deferred', v_deferred,
    'retried_failed', v_retried_failed,
    'expired_stale_offers', COALESCE((v_expiry ->> 'expired_offers')::integer, 0),
    'items', v_items
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_kings_club_payout_preflight()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_union               constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_platform_frozen     boolean := false;
  v_break_held          integer := 0;
  v_failed_awards_24h   integer := 0;
  v_promo_wallet        numeric := NULL;
  v_promo_floor         numeric := 5000;
  v_daily_cap           integer := 100;
  v_today_auto_issued   integer := 0;
  v_paused_all          boolean := false;
  v_paused_chips25      boolean := false;
  v_paused_ticket35     boolean := false;
  v_cron_status         text := NULL;
  v_cron_last_run_at    timestamptz := NULL;
  v_cap_pct             integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_kings_club_payout_preflight is service_role only' USING ERRCODE = '42501';
  END IF;

  v_platform_frozen := COALESCE(public.fn_platform_frozen(), false)
                    OR COALESCE(public.fn_entry_purchases_frozen(), false);

  SELECT count(*)::integer
    INTO v_break_held
    FROM smarter_private.signup_chips_held_by_break
   WHERE settled_at IS NULL;

  SELECT count(*)::integer
    INTO v_failed_awards_24h
    FROM public.sp_signup_welcome_back_awards
   WHERE status = 'failed'
     AND COALESCE(failed_at, updated_at) >= clock_timestamp() - interval '24 hours';

  SELECT uw.promo_wallet
    INTO v_promo_wallet
    FROM public.union_wallets uw
   WHERE uw.union_id = v_union;

  SELECT COALESCE(MAX(CASE WHEN key = 'kings_club_ad_offer_min_promo_wallet' THEN value END), 5000),
         GREATEST(1, COALESCE(MAX(CASE WHEN key = 'kings_club_ad_offer_daily_cap' THEN value::integer END), 100)),
         COALESCE(MAX(CASE WHEN key = 'kings_club_ad_offer_paused_all' THEN value END), 0) >= 1,
         COALESCE(MAX(CASE WHEN key = 'kings_club_ad_offer_paused_chips25' THEN value END), 0) >= 1,
         COALESCE(MAX(CASE WHEN key = 'kings_club_ad_offer_paused_ticket35' THEN value END), 0) >= 1
    INTO v_promo_floor, v_daily_cap, v_paused_all, v_paused_chips25, v_paused_ticket35
    FROM public.sp_digest_settings
   WHERE key IN (
     'kings_club_ad_offer_min_promo_wallet',
     'kings_club_ad_offer_daily_cap',
     'kings_club_ad_offer_paused_all',
     'kings_club_ad_offer_paused_chips25',
     'kings_club_ad_offer_paused_ticket35'
   );

  SELECT count(*)::integer
    INTO v_today_auto_issued
    FROM public.club_invite_promo_offers
   WHERE status = 'auto_issued'
     AND COALESCE(claimed_at, updated_at) >= (date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');

  v_cap_pct := CASE
    WHEN v_daily_cap > 0 THEN LEAST(999, ROUND((v_today_auto_issued::numeric * 100.0) / v_daily_cap::numeric)::integer)
    ELSE 0
  END;

  BEGIN
    SELECT d.status, COALESCE(d.end_time, d.start_time)
      INTO v_cron_status, v_cron_last_run_at
      FROM cron.job_run_details d
      JOIN cron.job j ON j.jobid = d.jobid
     WHERE j.jobname = 'ca-verified-signup-bonus-settle-30m'
     ORDER BY d.start_time DESC
     LIMIT 1;
  EXCEPTION
    WHEN undefined_table OR invalid_schema_name OR insufficient_privilege THEN
      v_cron_status := NULL;
      v_cron_last_run_at := NULL;
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'platform_frozen', v_platform_frozen,
    'break_held_unsettled', COALESCE(v_break_held, 0),
    'failed_awards_24h', COALESCE(v_failed_awards_24h, 0),
    'promo_wallet_chips', CASE WHEN v_promo_wallet IS NULL THEN NULL ELSE FLOOR(v_promo_wallet)::bigint END,
    'promo_wallet_floor', COALESCE(v_promo_floor, 5000),
    'daily_cap', v_daily_cap,
    'today_auto_issued', COALESCE(v_today_auto_issued, 0),
    'daily_cap_utilization_pct', v_cap_pct,
    'paused_all', v_paused_all,
    'paused_chips25', v_paused_chips25,
    'paused_ticket35', v_paused_ticket35,
    'reconcile_cron_status', v_cron_status,
    'reconcile_cron_last_run_at', v_cron_last_run_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_expire_stale_pending_ad_offers(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_expire_stale_pending_ad_offers(integer) TO service_role;

REVOKE ALL ON FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(integer) TO service_role;

REVOKE ALL ON FUNCTION public.fn_kings_club_payout_preflight() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_kings_club_payout_preflight() TO service_role;

-- Idempotent initial sweep to expire any stale unverified pre-window / >14d pending ad offers.
SELECT smarter_private.fn_expire_stale_pending_ad_offers(14);

-- @probe-for: smarter_private.fn_expire_stale_pending_ad_offers
-- @probe-for: smarter_private.fn_reconcile_verified_signup_bonuses
-- @probe-for: public.fn_kings_club_payout_preflight
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.fn_expire_stale_pending_ad_offers(14);
  IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
    RAISE EXCEPTION 'probe failed for fn_expire_stale_pending_ad_offers: %', v_res;
  END IF;
  v_res := smarter_private.fn_reconcile_verified_signup_bonuses(0);
  IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
    RAISE EXCEPTION 'probe failed for fn_reconcile_verified_signup_bonuses: %', v_res;
  END IF;
  v_res := public.fn_kings_club_payout_preflight();
  IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
    RAISE EXCEPTION 'probe failed for fn_kings_club_payout_preflight: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END
$probe$;

COMMIT;
