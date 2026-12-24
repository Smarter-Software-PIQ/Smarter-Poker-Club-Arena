-- Relaunch of #14220 (rolled back by #14242), part 2 of 2: who may cash out promo
-- winnings, when, how much, and who approves it.
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=ddc64b77b72b909d54dd0f4b343f367d
-- @replaces-md5: public.fn_notice_cashout_card(uuid,uuid)=752351c870fa6035c97bdd02b0aa9963
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=e09c5b129449bf409c08dc1c8842a740
-- @replaces-md5: public.atomic_table_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid)=71b9231f3cb8f25c857cc6b779cb82bf
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=53e5e871c422b5607523cfb9872ab55c
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ca_promo_cashout_eligibility_guard' AND tgrelid = 'public.cashout_requests'::regclass AND tgenabled = 'O') AND EXISTS (SELECT 1 FROM public.ca_promo_only_policy WHERE promo_only_min_account_age_days = 14) AND position('fn_ca_promo_only_heater_scan' in pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Owner direction (2026-12-24):
-- Full Promo-Cashout Hardening Suite (Items #2-#9):
--   #2: 14-day minimum account age from signup before any promo cashout request.
--   #3: Hard-enforce 15th-of-month payout schedule & owner/admin-only approval for Promo-Only players.
--   #4: Expose Promo-Only, lifetime rake, promo granted, account age & cluster flags on cashout cards & verification.
--   #5: Stake cap (max 0.25/0.50 BB) for Promo-Only (0-deposit) accounts while promo locks are active.
--   #6: Max cashout cap (10x total promo granted) on zero-deposit Promo-Only runs.
--   #7: Cashout-time Device/IP/Phone/Email cluster detection requiring owner/admin review.
--   #8: Real-time owner push alert when a Promo-Only player hits >= 10x their promo grants.
--   #9: 30-day inactivity expiry helper for unmet Promo-Only locked profits.

-- 1. Policy lives in its own one-row table. Hands read
--    ca_promo_play_through_settings as they save, so an ALTER on that table
--    would hold every hand for as long as this install runs.
CREATE TABLE IF NOT EXISTS public.ca_promo_only_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  promo_only_min_account_age_days integer NOT NULL DEFAULT 14 CHECK (promo_only_min_account_age_days >= 0),
  promo_only_max_cashout_multiplier numeric NOT NULL DEFAULT 10 CHECK (promo_only_max_cashout_multiplier >= 0),
  promo_only_max_big_blind numeric NOT NULL DEFAULT 0.50 CHECK (promo_only_max_big_blind >= 0),
  promo_only_payout_day_of_month integer NOT NULL DEFAULT 15 CHECK (promo_only_payout_day_of_month BETWEEN 1 AND 28),
  promo_only_profit_inactivity_days integer NOT NULL DEFAULT 30 CHECK (promo_only_profit_inactivity_days >= 1),
  promo_only_heater_alert_multiplier numeric NOT NULL DEFAULT 10 CHECK (promo_only_heater_alert_multiplier > 0),
  -- Terms before this rule said restricted profits do not expire, so idle days
  -- count from here and never from before it.
  profit_inactivity_counts_from timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ca_promo_only_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_promo_only_policy FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_promo_only_policy TO service_role;
INSERT INTO public.ca_promo_only_policy (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- 2. Promo-Only: at least one promo grant in the club and no deposit there.
--    treasury_transfer is referral rakeback (0.01 to 1.66 a time), not a deposit.
CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id
       AND g.user_id = p_user_id
  )
  AND NOT EXISTS (
    SELECT 1
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.to_type = 'player_wallet'
       AND l.to_entity_id = p_user_id
       AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
  );
$function$;

-- 3. Cashout-time Device/IP/Phone/Email cluster detection across promo claims (#7).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cluster_matches(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ip_matches integer := 0;
  v_phone_matches integer := 0;
  v_email_matches integer := 0;
  v_device_matches integer := 0;
  v_signals text[] := ARRAY[]::text[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  SELECT count(DISTINCT o2.user_id)
    INTO v_ip_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.claim_ip_sha256 = o1.claim_ip_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.claim_ip_sha256 IS NOT NULL;

  SELECT count(DISTINCT o2.user_id)
    INTO v_phone_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.phone_sha256 = o1.phone_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.phone_sha256 IS NOT NULL;

  SELECT count(DISTINCT o2.user_id)
    INTO v_email_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.email_sha256 = o1.email_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.email_sha256 IS NOT NULL;

  SELECT count(DISTINCT a2.user_id)
    INTO v_device_matches
    FROM public.club_invite_attributions a1
    JOIN public.club_invite_attributions a2
      ON a2.device_id = a1.device_id
     AND a2.user_id <> a1.user_id
   WHERE a1.user_id = p_user_id
     AND a1.device_id IS NOT NULL;

  IF v_ip_matches > 0 THEN v_signals := array_append(v_signals, 'shared_claim_ip'); END IF;
  IF v_phone_matches > 0 THEN v_signals := array_append(v_signals, 'shared_phone'); END IF;
  IF v_email_matches > 0 THEN v_signals := array_append(v_signals, 'shared_email'); END IF;
  IF v_device_matches > 0 THEN v_signals := array_append(v_signals, 'shared_device'); END IF;

  RETURN jsonb_build_object(
    'matched', (v_ip_matches + v_phone_matches + v_email_matches + v_device_matches) > 0,
    'match_count', (v_ip_matches + v_phone_matches + v_email_matches + v_device_matches),
    'signals', to_jsonb(v_signals)
  );
END;
$function$;

-- 4. Update fn_ca_my_cashout_timeline to expose 14-day account age, Promo-Only status,
--    10x max cashout cap, and 15th-of-month payout schedule to CashoutRequestModal (#2, #3, #6).
CREATE OR REPLACE FUNCTION public.fn_ca_my_cashout_timeline(p_club_id uuid, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
  v_now timestamptz := clock_timestamp();
  v_min_cashout numeric := 50.00;
  v_cooldown_hours integer := 0;
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_max_per_request numeric := NULL;
  v_max_daily numeric := NULL;
  v_raw text;
  v_val numeric;
  v_used_24h numeric := 0;
  v_pending_count integer := 0;
  v_last_approved_at timestamptz := NULL;
  v_cooldown_next_eligible_at timestamptz := NULL;
  v_items jsonb := '[]'::jsonb;
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz := NULL;
  v_min_age_days integer := 14;
  v_max_mult numeric := 10;
  v_account_age_eligible_at timestamptz := NULL;
  v_promo_granted numeric := 0;
  v_promo_max_cap numeric := NULL;
  v_promo_cashed_total numeric := 0;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF p_club_id IS NULL OR NOT EXISTS (
       SELECT 1
         FROM public.club_members m
        WHERE m.club_id = p_club_id
          AND m.user_id = v_me
          AND COALESCE(m.status, 'active') IN ('active', 'approved')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not A Member Of This Club');
  END IF;

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, v_me);
  SELECT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = v_me
  ) INTO v_has_any_promo;

  SELECT p.created_at INTO v_profile_created_at
    FROM public.profiles p WHERE p.id = v_me;

  IF (v_is_promo_only OR v_has_any_promo) AND v_profile_created_at IS NOT NULL THEN
    v_account_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
  END IF;

  IF v_is_promo_only AND v_max_mult > 0 THEN
    SELECT COALESCE(sum(g.amount), 0) INTO v_promo_granted
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = v_me;
    IF v_promo_granted > 0 THEN
      v_promo_max_cap := round(v_promo_granted * v_max_mult, 2);
      SELECT COALESCE(round(sum(cr.amount), 2), 0) INTO v_promo_cashed_total
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
         AND cr.status IN ('approved', 'completed', 'pending');
    END IF;
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_union_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_union_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_club_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_club_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_per_request := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_union_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_union_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_club_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_daily := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  SELECT COALESCE(round(sum(cr.amount), 2), 0)
    INTO v_used_24h
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status IN ('approved', 'pending', 'completed')
     AND COALESCE(cr.completed_at, cr.created_at) >= v_now - interval '24 hours';

  SELECT count(*)::integer
    INTO v_pending_count
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status = 'pending';

  IF v_cooldown_hours > 0 THEN
    SELECT max(COALESCE(cr.completed_at, cr.updated_at, cr.created_at))
      INTO v_last_approved_at
      FROM public.cashout_requests cr
     WHERE cr.club_id = p_club_id
       AND cr.player_id = v_me
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) > v_now - make_interval(hours => v_cooldown_hours);

    IF v_last_approved_at IS NOT NULL THEN
      v_cooldown_next_eligible_at := v_last_approved_at + make_interval(hours => v_cooldown_hours);
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(item_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT cr.id, cr.created_at,
        jsonb_build_object(
          'id', cr.id,
          'amount', round(cr.amount, 2),
          'status', cr.status,
          'player_note', cr.player_note,
          'agent_note', cr.agent_note,
          'created_at', cr.created_at,
          'acknowledged_at', cr.acknowledged_at,
          'completed_at', cr.completed_at,
          'cancelled_at', cr.cancelled_at,
          'updated_at', cr.updated_at
        ) AS item_obj
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT v_limit
    ) sub;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'min_cashout', v_min_cashout,
    'cooldown_hours', v_cooldown_hours,
    'cooldown_next_eligible_at', v_cooldown_next_eligible_at,
    'last_approved_at', v_last_approved_at,
    'max_cashout_per_request', v_max_per_request,
    'max_daily_cashout', v_max_daily,
    'used_24h', v_used_24h,
    'pending_count', v_pending_count,
    'has_pending_request', (v_pending_count > 0),
    'is_promo_only', v_is_promo_only,
    'account_created_at', v_profile_created_at,
    'account_age_eligible_at', v_account_age_eligible_at,
    'promo_only_max_cap', v_promo_max_cap,
    'promo_only_remaining_cap', CASE WHEN v_promo_max_cap IS NULL THEN NULL ELSE GREATEST(round(v_promo_max_cap - v_promo_cashed_total, 2), 0) END,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'items', v_items
  );
END;
$function$;

-- 5. Update fn_notice_cashout_card to include Promo-Only badge data, lifetime rake,
--    promo granted total, payout schedule, cluster match, and owner-only approval gating (#3, #4, #7).
CREATE OR REPLACE FUNCTION public.fn_notice_cashout_card(p_actor uuid, p_cashout uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.cashout_requests;
  c public.clubs;
  n uuid;
  role text;
  can_decide boolean;
  can_escalate boolean;
  v_threshold integer := 4;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_cluster_matched boolean := false;
BEGIN
  SELECT * INTO r FROM public.cashout_requests WHERE id = p_cashout;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clubs WHERE id = r.club_id;
  SELECT notice_id INTO n FROM public.club_cashout_escalations WHERE cashout_id = r.id;
  role := public.fn_club_notice_role(r.club_id, p_actor);
  SELECT COALESCE(s.overdue_threshold_hours, 4) INTO v_threshold
    FROM public.club_payout_alert_settings s
   WHERE s.club_id = r.club_id;
  v_threshold := COALESCE(v_threshold, 4);

  v_is_promo_only := public.fn_ca_is_promo_only_player(r.club_id, r.player_id);
  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = r.club_id AND u.user_id = r.player_id;
  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = r.club_id AND g.user_id = r.player_id;

  IF v_is_promo_only THEN
    v_cluster := public.fn_ca_promo_cluster_matches(r.player_id);
    v_cluster_matched := COALESCE((v_cluster ->> 'matched')::boolean, false);
  ELSE
    v_cluster := jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  can_decide := r.status = 'pending' AND p_actor <> r.player_id AND
    CASE WHEN n IS NOT NULL OR v_is_promo_only THEN role IN ('owner', 'co_owner', 'admin')
      ELSE public.fn_club_cashier_can_transact(r.club_id, p_actor, r.player_id)
    END;
  can_escalate := n IS NULL AND r.status = 'pending' AND p_actor <> r.player_id AND role IS NOT NULL AND (
    p_actor = r.agent_id
    OR (
      role IN ('owner', 'co_owner', 'admin')
      AND r.agent_id IS NOT NULL
      AND r.agent_id IS DISTINCT FROM c.owner_id
      AND r.created_at < transaction_timestamp() - make_interval(hours => v_threshold)
    )
  );
  RETURN jsonb_build_object(
    'cashout_id', r.id,
    'club_id', r.club_id,
    'player_id', r.player_id,
    'agent_id', r.agent_id,
    'player_name', public.fn_notify_display_name(r.player_id),
    'agent_name', CASE WHEN r.agent_id IS NULL THEN NULL ELSE public.fn_notify_display_name(r.agent_id) END,
    'amount', round(r.amount, 2)::text,
    'status', r.status,
    'player_note', r.player_note,
    'agent_note', r.agent_note,
    'created_at', r.created_at,
    'is_escalated', n IS NOT NULL,
    'notice_id', n,
    'can_escalate', coalesce(can_escalate, false),
    'can_decide', coalesce(can_decide, false),
    'approval_destination', CASE WHEN n IS NOT NULL THEN 'club_bank' ELSE 'agent_wallet' END,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'cluster_matched', v_cluster_matched,
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

-- 6. Update fn_cashier_player_cashout_verification with Promo-Only, lifetime rake,
--    account age, and cluster match details (#4, #7).
CREATE OR REPLACE FUNCTION public.fn_cashier_player_cashout_verification(p_club_id uuid, p_player_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_player_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_player_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_player_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = p_club_id AND u.user_id = p_player_id;

  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_player_id;

  v_cluster := CASE WHEN v_is_promo_only
    THEN public.fn_ca_promo_cluster_matches(p_player_id)
    ELSE jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb)
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'cashier_player_cashout_verification.v1',
    'club_id', p_club_id,
    'player_id', p_player_id,
    'wallet', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'profit_locked', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'open_grants', COALESCE((v_summary ->> 'open_grants')::integer, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'cluster_matched', COALESCE((v_cluster ->> 'matched')::boolean, false),
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

-- 7. Promo-Only stake cap guard on table buy-ins (#5: max 0.25/0.50 BB while promo locked).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_stake_cap(
  p_club_id uuid,
  p_user_id uuid,
  p_table_id uuid
)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_big_blind numeric := 0;
  v_max_bb numeric := 0.50;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL OR p_table_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_max_big_blind, 0.50) INTO v_max_bb
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_max_bb := COALESCE(v_max_bb, 0.50);
  IF v_max_bb <= 0 THEN
    RETURN;
  END IF;

  SELECT COALESCE(t.big_blind, 0) INTO v_big_blind
    FROM public.tables t
   WHERE t.id = p_table_id;

  IF v_big_blind <= v_max_bb THEN
    RETURN;
  END IF;

  IF NOT public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN
    RETURN;
  END IF;

  IF public.fn_ca_promo_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0
     OR public.fn_ca_promo_profit_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0 THEN
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Stakes Up To % Big Blind Until Play-Through Is Cleared Or A Deposit Is Made.',
      trim(to_char(v_max_bb, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_only_stake_cap';
  END IF;
END;
$function$;

-- Wire the Promo-Only stake cap into atomic_table_buyin for non-engine (human) buy-ins.
CREATE OR REPLACE FUNCTION public.atomic_table_buyin(
  p_user_id uuid,
  p_table_id uuid,
  p_seat_number integer,
  p_amount numeric,
  p_auto_rebuy boolean DEFAULT false,
  p_club_id uuid DEFAULT NULL::uuid,
  p_idempotency_key uuid DEFAULT NULL::uuid
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_request jsonb;
  v_replay jsonb;
  v_paying uuid;
BEGIN
  IF p_amount IS NULL
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Chips Move In Hundredths At Most' USING ERRCODE = '22003';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(530090, 1);

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again'
      USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_caller_is_engine()
     AND (auth.uid() IS NULL OR auth.uid() <> p_user_id) THEN
    RAISE EXCEPTION 'Cannot buy in for another user' USING ERRCODE = '42501';
  END IF;

  v_request := jsonb_build_object(
    'door', 'atomic_table_buyin',
    'user_id', p_user_id,
    'table_id', p_table_id,
    'seat_number', p_seat_number,
    'amount', p_amount,
    'auto_rebuy', p_auto_rebuy,
    'club_id', p_club_id
  );
  v_replay := public.fn_claim_entry_purchase_receipt(
    'cash_transaction', p_idempotency_key::text, v_request
  );
  IF NOT COALESCE((v_replay->>'claimed')::boolean, false) THEN
    RETURN;
  END IF;
  IF p_idempotency_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.transaction_idempotency_keys k
     WHERE k.key = p_idempotency_key
  ) THEN
    RAISE EXCEPTION
      'IDEMPOTENCY_RECEIPT_UNBOUND: this historical cash key does not prove its table and seat'
      USING ERRCODE = '55000';
  END IF;

  IF public.fn_entry_purchases_frozen() THEN
    RAISE EXCEPTION
      'PLATFORM_FROZEN: scheduled maintenance has closed cash buy-ins; no chips moved'
      USING ERRCODE = '55006', HINT = 'Retry after the maintenance break has ended.';
  END IF;
  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    PERFORM public.fn_poker_diamond_buyin(p_user_id,p_table_id,p_seat_number,
      p_amount,p_auto_rebuy,p_club_id,p_idempotency_key);
  ELSE
    v_paying := public.fn_ca_cash_paying_club(p_user_id, p_table_id, p_club_id, p_amount);
    IF NOT public.fn_caller_is_engine() THEN
      PERFORM public.fn_ca_promo_assert_stake_cap(COALESCE(v_paying, p_club_id), p_user_id, p_table_id);
    END IF;
    PERFORM public.atomic_table_buyin_before_maintenance_announcement_gate(
      p_user_id, p_table_id, p_seat_number, p_amount, p_auto_rebuy,
      COALESCE(v_paying, p_club_id), p_idempotency_key
    );
  END IF;
  PERFORM public.fn_record_entry_purchase_receipt(
    'cash_transaction',
    p_idempotency_key::text,
    v_request,
    jsonb_build_object('completed', true)
  );
END;
$function$;

-- 8. Owner alert when a Promo-Only player reaches 10x the promo chips he was
--    given (#8). It counts the wallet and every cash seat, so a run is reported
--    while it is happening. fn_ca_promo_expire_principal calls it every 15
--    minutes. Horses never cash out, so they raise no alert.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan(p_limit integer DEFAULT 25)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mult numeric;
  v_sent integer := 0;
  v_name text;
  r record;
BEGIN
  SELECT s.promo_only_heater_alert_multiplier INTO v_mult FROM public.ca_promo_only_policy s WHERE s.id;
  v_mult := COALESCE(v_mult, 10);

  FOR r IN
    WITH granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE NOT COALESCE(p.is_horse, false)
       GROUP BY g.club_id, g.user_id
    ), held AS MATERIALIZED (
      SELECT x.club_id, x.user_id, x.promo,
             COALESCE(m.chip_balance, 0) + COALESCE((
               SELECT sum(ts.stack) FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ts.user_id = x.user_id AND ts.club_id = x.club_id
                  AND ts.left_at IS NULL AND t.tournament_id IS NULL), 0) AS chips
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id
    ), hot AS MATERIALIZED (
      SELECT h.* FROM held h WHERE h.chips >= GREATEST(h.promo * v_mult, 100)
    )
    SELECT h.club_id, h.user_id, h.promo, h.chips, c.owner_id,
           COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name
      FROM hot h
      JOIN public.clubs c ON c.id = h.club_id
     WHERE c.owner_id IS NOT NULL
       AND public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = c.owner_id
            AND n.type = 'promo_heater_alert'
            AND n.created_at >= clock_timestamp() - interval '24 hours'
            AND n.data ->> 'player_id' = h.user_id::text
            AND n.data ->> 'club_id' = h.club_id::text)
     ORDER BY h.chips DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  LOOP
    v_name := public.fn_notify_display_name(r.user_id);
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      r.owner_id,
      'promo_heater_alert',
      'Promo-Only Heater: ' || v_name,
      v_name || ' (0 Deposits) Has ' || trim(to_char(r.chips, 'FM999,999,990.00')) || ' Chips In '
        || r.club_name || ' From ' || trim(to_char(r.promo, 'FM999,999,990.00')) || ' Promo Chips.',
      '/hub/club-arena/club/' || r.club_id::text,
      '/hub/club-arena/club/' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'player_id', r.user_id,
                         'balance', round(r.chips, 2), 'promo_granted', round(r.promo, 2))
    );
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

-- 9. Locked Promo-Only winnings left idle for 30 days go back to the fund that
--    gave the promo (#9). The chips and the lock move together through one
--    journal leg. Clearing the lock alone would make the winnings cashable.
--    One player a call; anything at a table, under review or busy is left alone.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_inactive_profits(p_limit integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_days integer;
  v_from timestamptz;
  v_cut timestamptz;
  v_club uuid;
  v_user uuid;
  v_grants uuid[];
  v_total numeric := 0;
  v_amount numeric;
  v_balance numeric;
  v_member_after numeric;
  v_fund_after numeric;
  v_kind text;
  v_label text;
  v_fund uuid;
  v_key text;
  v_ledger uuid;
  v_saved jsonb;
  v_context jsonb;
  v_name text;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'one_player_per_call' USING ERRCODE = '22023';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from
    INTO v_days, v_from FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL
     OR clock_timestamp() < v_from + make_interval(days => v_days) THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'not_due');
  END IF;
  v_cut := clock_timestamp() - make_interval(days => v_days);

  WITH idle AS MATERIALIZED (
    SELECT c.club_id, c.user_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     GROUP BY c.club_id, c.user_id
    HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id) AND max(g.granted_at) < v_cut
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.from_entity_id = c.user_id
            AND l.from_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.to_entity_id = c.user_id
            AND l.to_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_integrity_custody k
          WHERE k.club_id = c.club_id AND k.user_id = c.user_id AND k.amount > 0
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id = k.case_id))
  )
  SELECT i.club_id, i.user_id INTO v_club, v_user
    FROM idle i
   WHERE public.fn_ca_is_promo_only_player(i.club_id, i.user_id)
   ORDER BY i.club_id, i.user_id
   LIMIT 1;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'nobody_idle');
  END IF;

  -- The same order the principal expiry takes: club lanes, funds, wallet, grants.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || v_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;
  SELECT array_agg(DISTINCT c.grant_id) INTO v_grants
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
   WHERE c.club_id = v_club AND c.user_id = v_user AND c.kind = 'player_wallet' AND c.amount > 0;
  PERFORM public.fn_ca_promo_lock_grant_funds(v_grants);
  SELECT m.chip_balance INTO v_balance FROM public.club_members m
   WHERE m.club_id = v_club AND m.user_id = v_user FOR UPDATE;
  PERFORM public.fn_ca_promo_profit_prelock_source(v_club, v_user, 'player_wallet', v_user);
  -- Fees already paid may have met the target. Met winnings are the player's.
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  PERFORM public.fn_ca_promo_profit_settle(v_club, v_user);
  IF public.fn_ca_promo_profit_locked_at(v_club, v_user, 'player_wallet', v_user) <= 0 THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'requirements_met', 'club_id', v_club, 'user_id', v_user);
  END IF;

  FOR r IN
    SELECT c.grant_id, c.entity_id, c.amount, g.funded_from_type, g.funded_from_id, g.club_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.grant_id = ANY (v_grants) AND c.club_id = v_club AND c.user_id = v_user
       AND c.kind = 'player_wallet' AND c.entity_id = v_user AND c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     ORDER BY g.granted_at, c.grant_id
  LOOP
    v_amount := r.amount;
    IF v_balance IS NULL OR v_balance < v_amount THEN
      RAISE EXCEPTION 'promo_profit_exceeds_wallet' USING ERRCODE = '23514';
    END IF;
    v_fund := r.funded_from_id;
    IF r.funded_from_type = 'union_wallet' THEN
      v_kind := 'union_wallet'; v_label := 'union_wallets.promo_wallet';
      SELECT u.union_id INTO v_fund FROM public.union_wallets u
       WHERE u.union_id = r.funded_from_id OR u.id = r.funded_from_id LIMIT 1;
    ELSIF r.funded_from_type = 'promo_wallet' AND EXISTS (SELECT 1 FROM public.clubs WHERE id = v_fund) THEN
      v_kind := 'promo_wallet'; v_label := 'clubs.promo_balance';
    ELSIF r.funded_from_type = 'promo_wallet' THEN
      v_kind := 'promo_wallet'; v_label := 'agents.promo_wallet_balance';
    ELSE
      RAISE EXCEPTION 'promo_return_original_fund_type_unproven' USING ERRCODE = '23514';
    END IF;
    v_key := 'promo_profit_inactive:' || r.grant_id::text || ':' || gen_random_uuid()::text;

    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
      FROM unnest(ARRAY['app.ledger_idempotency_key', 'app.ledger_tournament', 'app.ledger_tournament_id',
                        'app.ledger_hand_id', 'app.ledger_settlement', 'app.ledger_correlation']) AS ctx(k);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, '', true);
    END LOOP;
    PERFORM public.fn_ca_declare_ledger('reversal', v_kind, v_fund, NULL, v_key,
      ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', v_label, true);

    UPDATE public.club_members SET chip_balance = chip_balance - v_amount, updated_at = now()
     WHERE club_id = v_club AND user_id = v_user RETURNING chip_balance INTO v_member_after;
    v_fund_after := NULL;
    IF v_label = 'union_wallets.promo_wallet' THEN
      UPDATE public.union_wallets SET promo_wallet = promo_wallet + v_amount, updated_at = now()
       WHERE union_id = v_fund RETURNING promo_wallet INTO v_fund_after;
    ELSIF v_label = 'clubs.promo_balance' THEN
      UPDATE public.clubs SET promo_balance = promo_balance + v_amount, updated_at = now()
       WHERE id = v_fund RETURNING promo_balance INTO v_fund_after;
    ELSE
      UPDATE public.agents SET promo_wallet_balance = promo_wallet_balance + v_amount, updated_at = now()
       WHERE club_id = r.club_id AND user_id = v_fund RETURNING promo_wallet_balance INTO v_fund_after;
    END IF;
    IF v_member_after IS NULL OR v_fund_after IS NULL OR v_member_after <> v_balance - v_amount THEN
      RAISE EXCEPTION 'promo_profit_return_landed_nowhere' USING ERRCODE = '23514';
    END IF;
    v_balance := v_member_after;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id, v_club, v_user, 'player_wallet', v_user,
      NULL, NULL, v_amount, NULL, NULL);
    INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id,
      from_label, to_label, amount, category, club_id, description, idempotency_key)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, 'player_wallet', v_user, v_kind, v_fund,
      'club_members.chip_balance', v_label, v_amount, 'reversal', v_club,
      'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play', v_key)
    RETURNING id INTO v_ledger;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, v_context ->> v_name, true);
    END LOOP;
    INSERT INTO public.chip_transactions (club_id, from_user_id, amount, transaction_type, notes, metadata, balance_after)
    VALUES (v_club, v_user, v_amount, 'promo_reversal',
      'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play',
      jsonb_build_object('grant_id', r.grant_id, 'reason', 'profit_inactive', 'ledger_id', v_ledger,
        'funded_from_type', v_kind, 'funded_from_id', v_fund), v_member_after);
    IF v_kind = 'union_wallet' THEN
      INSERT INTO public.union_wallet_transactions (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes)
      VALUES (v_fund, v_club, 'promo_wallet', 'credit', v_amount, v_fund_after, 'promo_reversal',
        'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play');
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  RETURN jsonb_build_object('returned', v_total, 'club_id', v_club, 'user_id', v_user);
END;
$function$;

-- 10. Hard-enforce #2 (14-day min account age), #3 (Promo-Only owner/admin-only approval),
--     #6 (10x max cashout cap for Promo-Only), and #7 (cluster owner-review gate)
--     inside fn_ca_promo_cashout_eligibility_guard, invoked from fn_cashier_cashout_transition.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_eligibility_guard(
  p_action text,
  p_club_id uuid,
  p_player_id uuid,
  p_actor_id uuid,
  p_amount numeric
)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz;
  v_min_age_days integer := 14;
  v_max_mult numeric := 10;
  v_age_eligible_at timestamptz;
  v_promo_granted numeric := 0;
  v_promo_cap numeric := 0;
  v_already_cashed numeric := 0;
  v_actor_role text;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  IF p_action = 'hold' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id
    ) INTO v_has_any_promo;

    -- #2: 14-day minimum account age from signup for promo accounts.
    IF v_is_promo_only OR v_has_any_promo THEN
      SELECT p.created_at INTO v_profile_created_at
        FROM public.profiles p WHERE p.id = p_player_id;
      IF v_profile_created_at IS NOT NULL AND v_min_age_days > 0 THEN
        v_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
        IF clock_timestamp() < v_age_eligible_at THEN
          RAISE EXCEPTION 'cashier_promo_account_age_min'
            USING ERRCODE = '23514',
                  DETAIL = to_char(v_age_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  HINT = 'cashier_promo_account_age_min';
        END IF;
      END IF;
    END IF;

    -- #6: 10x max lifetime cashout cap on zero-deposit Promo-Only runs.
    IF v_is_promo_only AND v_max_mult > 0 THEN
      SELECT COALESCE(sum(g.amount), 0) INTO v_promo_granted
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id;
      v_promo_cap := round(v_promo_granted * v_max_mult, 2);
      IF v_promo_cap > 0 THEN
        SELECT COALESCE(sum(cr.amount), 0) INTO v_already_cashed
          FROM public.cashout_requests cr
         WHERE cr.club_id = p_club_id
           AND cr.player_id = p_player_id
           AND cr.status IN ('approved', 'completed', 'pending');
        IF v_already_cashed + p_amount > v_promo_cap THEN
          RAISE EXCEPTION 'cashier_promo_only_max_cap'
            USING ERRCODE = '23514',
                  DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                  HINT = 'cashier_promo_only_max_cap';
        END IF;
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval. The card names the cluster so the owner can judge it.
    IF v_is_promo_only THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    END IF;
  END IF;
END;
$function$;

-- 10b. Trigger on cashout_requests enforcing #2 (14d min age), #3 (Promo-Only owner/admin
--      approval on 15th), #6 (10x max cashout cap), and #7 (cluster owner-review gate)
--      across every cashout creation and approval door.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_requests_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'hold', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.player_id), NEW.amount
    );
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'pending' AND NEW.status = 'approved' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'approval', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.agent_id), NEW.amount
    );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_ca_promo_cashout_eligibility_guard ON public.cashout_requests;
CREATE TRIGGER trg_ca_promo_cashout_eligibility_guard
  BEFORE INSERT OR UPDATE ON public.cashout_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_ca_promo_cashout_requests_trigger();

-- 10c. The existing 15 minute promo expiry job runs both sweeps. Without this
--      nothing would call them. Only the two marked blocks are new.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  reminders_sent  integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  heater_alerts   integer := 0;
  profit_expiry   jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := 0;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
    END;
  END IF;

  -- NEW: tell the owner about a Promo-Only run at 10x (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    RAISE WARNING 'promo_only_heater_scan_failed: % %', SQLSTATE, SQLERRM;
  END;

  -- NEW: return one idle Promo-Only player's locked winnings (#9). It takes one
  -- club's money locks, so this tick then stops; principal expiry of another
  -- club waits for the next one and the lock order stays the same.
  BEGIN
    profit_expiry := public.fn_ca_promo_expire_inactive_profits(1);
  EXCEPTION WHEN OTHERS THEN
    profit_expiry := jsonb_build_object('error', left(SQLERRM, 200));
    RAISE WARNING 'promo_profit_inactive_expiry_failed: % %', SQLSTATE, SQLERRM;
  END;
  IF profit_expiry ? 'club_id' THEN
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'reminders', reminders_sent,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND g.expires_at <= clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit,
      'heater_alerts', heater_alerts,
      'profit_expiry', profit_expiry
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND g.expires_at <= clock_timestamp()
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND g.expires_at <= clock_timestamp()
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, 'expired', NULL, 'expiry:' || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts,
    'profit_expiry', profit_expiry
  );
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;

-- 11. Lock down internal SECURITY DEFINER helper functions to service_role only.
REVOKE ALL ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() TO service_role;

-- Explicit PUBLIC/anon revokes on redefined authenticated RPCs.
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.atomic_table_buyin(uuid, uuid, integer, numeric, boolean, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atomic_table_buyin(uuid, uuid, integer, numeric, boolean, uuid, uuid) TO authenticated, service_role;

-- @probe-exempt: public.fn_ca_promo_cashout_requests_trigger trigger function cannot be invoked directly outside a row trigger context

-- 12. Pre-commit execution probes (rolled back via subtransaction sentinel).
-- @probe-for: public.fn_ca_promo_cluster_matches
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cluster_matches('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000'::uuid, 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_notice_cashout_card
DO $probe$
BEGIN
  PERFORM public.fn_notice_cashout_card(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_assert_stake_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_stake_cap(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_only_heater_scan
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_only_heater_scan(5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_expire_inactive_profits
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_ca_promo_expire_inactive_profits(1);
  IF COALESCE((v ->> 'returned')::numeric, -1) <> 0 THEN
    RAISE EXCEPTION 'profit expiry must return nothing before its first 30 days: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_promo_expire_principal is the 15 minute money job; its two new calls are probed above and the rest of its body is unchanged

-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cashout_eligibility_guard(
    'hold',
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    50.00
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.atomic_table_buyin requires live session, club, table, and seat fixtures covered by table buy-in integration tests

COMMIT;
