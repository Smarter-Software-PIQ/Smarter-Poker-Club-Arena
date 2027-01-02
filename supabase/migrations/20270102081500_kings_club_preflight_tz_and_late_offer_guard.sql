-- @standalone-clubs: Midway Union / KINGS CLUB house signup and Meta ad-offer preflight telemetry and late-offer drift guards apply exclusively to the Midway Union promo wallet; standalone clubs operate independent club-funded promo campaigns and promo wallets via fn_club_promo_claim and fn_club_promo_wallet_send.
-- @replaces-md5: public.fn_kings_club_payout_preflight()=137ab7643ef5880992e7d769dff9405e
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_guard_late_pending_ad_offer')) AND (SELECT pg_get_functiondef('public.fn_kings_club_payout_preflight()'::regprocedure) LIKE '%America/Chicago%') AND (SELECT COALESCE((public.fn_kings_club_payout_preflight() ->> 'ok')::boolean, false))
-- Audit root-cause fixes:
-- 1. Align public.fn_kings_club_payout_preflight() today_auto_issued day boundary to America/Chicago
--    (matching fn_claim_kings_club_ad_offer and /admin/signup-health; prevents 6h early reset at 00:00 UTC).
-- 2. Add BEFORE INSERT trigger trg_guard_late_pending_ad_offer on public.club_invite_promo_offers
--    so a late-seeded pending offer for a player already awarded in sp_signup_welcome_back_awards
--    or denied in ca_signup_bonus_reviews is settled immediately on insert (closes bi-directional drift).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.trg_fn_guard_late_pending_ad_offer()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_award record;
BEGIN
  IF NEW.status <> 'pending' THEN
    RETURN NEW;
  END IF;

  SELECT w.transaction_id, w.awarded_at
    INTO v_award
    FROM public.sp_signup_welcome_back_awards w
   WHERE w.user_id = NEW.user_id
     AND w.status = 'awarded'
   LIMIT 1;

  IF FOUND THEN
    NEW.status := 'already_claimed';
    NEW.hold_reason := 'prior_signup_promo_claimed';
    NEW.transaction_id := COALESCE(NEW.transaction_id, v_award.transaction_id);
    NEW.claimed_at := COALESCE(NEW.claimed_at, v_award.awarded_at, clock_timestamp());
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = NEW.user_id
       AND r.decision = 'denied'
  ) THEN
    NEW.status := 'declined';
    NEW.hold_reason := 'review_denied';
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_late_pending_ad_offer ON public.club_invite_promo_offers;
CREATE TRIGGER trg_guard_late_pending_ad_offer
  BEFORE INSERT ON public.club_invite_promo_offers
  FOR EACH ROW
  WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION smarter_private.trg_fn_guard_late_pending_ad_offer();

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
  v_day_start           timestamptz;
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

  v_day_start := date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';

  SELECT count(*)::integer
    INTO v_today_auto_issued
    FROM public.club_invite_promo_offers
   WHERE status = 'auto_issued'
     AND COALESCE(claimed_at, updated_at) >= v_day_start;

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

REVOKE ALL ON FUNCTION smarter_private.trg_fn_guard_late_pending_ad_offer() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.fn_kings_club_payout_preflight() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_kings_club_payout_preflight() TO service_role;

-- @probe-for: public.fn_kings_club_payout_preflight
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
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
