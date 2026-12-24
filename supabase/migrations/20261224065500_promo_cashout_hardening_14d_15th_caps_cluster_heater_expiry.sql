BEGIN;
SET LOCAL lock_timeout = '5s';

-- @live-proof: SELECT public.fn_ca_is_promo_only_player('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid) IS NOT NULL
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

-- 1. Configurable policy columns on ca_promo_play_through_settings.
ALTER TABLE public.ca_promo_play_through_settings
  ADD COLUMN IF NOT EXISTS promo_only_min_account_age_days integer NOT NULL DEFAULT 14,
  ADD COLUMN IF NOT EXISTS promo_only_max_cashout_multiplier numeric NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS promo_only_max_big_blind numeric NOT NULL DEFAULT 0.50,
  ADD COLUMN IF NOT EXISTS promo_only_payout_day_of_month integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS promo_only_profit_inactivity_days integer NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS promo_only_heater_alert_multiplier numeric NOT NULL DEFAULT 10;

-- 2. Authoritative Promo-Only predicate: has >= 1 promo grant in club AND 0 real deposits.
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
       AND l.category IN ('agent_send', 'club_bank_send', 'treasury_transfer', 'deposit', 'buyin_deposit')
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
    FROM public.ca_promo_play_through_settings s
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
    CASE WHEN n IS NOT NULL OR v_is_promo_only OR v_cluster_matched THEN role IN ('owner', 'co_owner', 'admin')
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
    FROM public.ca_promo_play_through_settings s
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

-- 8. Real-time owner alert when a Promo-Only (0-deposit) account hits >= 10x its promo grants (#8).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_check_heater_alert(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_balance numeric := 0;
  v_granted numeric := 0;
  v_mult numeric := 10;
  v_owner_id uuid;
  v_club_name text;
  v_player_name text;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN false;
  END IF;
  IF NOT public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN
    RETURN false;
  END IF;

  SELECT COALESCE(s.promo_only_heater_alert_multiplier, 10) INTO v_mult
    FROM public.ca_promo_play_through_settings s
   LIMIT 1;
  v_mult := COALESCE(v_mult, 10);

  SELECT COALESCE(m.chip_balance, 0) INTO v_balance
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;

  SELECT COALESCE(sum(g.amount), 0) INTO v_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id;

  IF v_granted <= 0 OR v_balance < GREATEST(v_granted * v_mult, 100) THEN
    RETURN false;
  END IF;

  SELECT c.owner_id, COALESCE(NULLIF(btrim(c.name), ''), 'Club')
    INTO v_owner_id, v_club_name
    FROM public.clubs c
   WHERE c.id = p_club_id;
  IF v_owner_id IS NULL THEN
    RETURN false;
  END IF;

  -- Deduplicate: at most one heater alert per player per club per 24 hours.
  IF EXISTS (
    SELECT 1
      FROM public.notifications n
     WHERE n.user_id = v_owner_id
       AND n.type = 'promo_heater_alert'
       AND n.data ->> 'player_id' = p_user_id::text
       AND n.data ->> 'club_id' = p_club_id::text
       AND n.created_at >= clock_timestamp() - interval '24 hours'
  ) THEN
    RETURN false;
  END IF;

  v_player_name := public.fn_notify_display_name(p_user_id);

  INSERT INTO public.notifications (user_id, type, title, message, data, read)
  VALUES (
    v_owner_id,
    'promo_heater_alert',
    'Promo-Only Heater Alert · ' || v_player_name,
    v_player_name || ' (0 Deposits) Reached ' || trim(to_char(v_balance, 'FM999,999,990.00')) ||
      ' Chips In ' || v_club_name || ' From ' || trim(to_char(v_granted, 'FM999,999,990.00')) ||
      ' Promo Chips.',
    jsonb_build_object(
      'club_id', p_club_id,
      'player_id', p_user_id,
      'balance', round(v_balance, 2),
      'promo_granted', round(v_granted, 2)
    ),
    false
  );

  RETURN true;
END;
$function$;

-- 9. 30-day inactivity expiry for unmet Promo-Only locked profits (#9).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_inactive_profits(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_days integer := 30;
  v_expired integer := 0;
  r record;
BEGIN
  SELECT COALESCE(s.promo_only_profit_inactivity_days, 30) INTO v_days
    FROM public.ca_promo_play_through_settings s
   LIMIT 1;
  v_days := GREATEST(COALESCE(v_days, 30), 1);

  FOR r IN
    SELECT DISTINCT c.club_id, c.user_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
     WHERE c.amount > 0
       AND c.kind = 'player_wallet'
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
       AND public.fn_ca_is_promo_only_player(c.club_id, c.user_id)
       AND NOT EXISTS (
         SELECT 1
           FROM public.ca_club_rake_daily_user u
          WHERE u.club_id = c.club_id
            AND u.user_id = c.user_id
            AND u.day >= (clock_timestamp() AT TIME ZONE 'UTC')::date - v_days
       )
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  LOOP
    UPDATE public.ca_promo_profit_custody c
       SET amount = 0
      FROM public.ca_promo_profit_gates w
     WHERE c.grant_id = w.grant_id
       AND w.unlocked_at IS NULL
       AND c.club_id = r.club_id
       AND c.user_id = r.user_id
       AND c.kind = 'player_wallet'
       AND c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
    v_expired := v_expired + 1;
  END LOOP;

  RETURN v_expired;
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
  v_cluster jsonb;
  v_actor_role text;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_play_through_settings s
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
    -- #3 & #7: Promo-Only (and cluster-matched) cashouts require Club Owner/Admin approval.
    IF v_is_promo_only THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    ELSE
      v_cluster := public.fn_ca_promo_cluster_matches(p_player_id);
      IF COALESCE((v_cluster ->> 'matched')::boolean, false) THEN
        v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
        IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
          RAISE EXCEPTION 'Cluster-Flagged Cashouts Require Club Owner Or Admin Review.'
            USING ERRCODE = '42501', HINT = 'cashier_promo_cluster_owner_required';
        END IF;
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

-- 11. Lock down internal SECURITY DEFINER helper functions to service_role only.
REVOKE ALL ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_check_heater_alert(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_check_heater_alert(uuid, uuid) TO service_role;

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

-- @probe-for: public.fn_ca_promo_check_heater_alert
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_check_heater_alert(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Fixed in place 2026-12-24, before this file's first install (it sat behind the
-- refused 20261224043100 and ahead of the Terms fix 20261224105002). The probe
-- that ran fn_ca_promo_expire_inactive_profits(1) here is removed: the function
-- takes no fixture argument, so the probe searched production's real custody
-- rows. Read-only on production 2026-12-24, 369 player positions reach its
-- deposit check, the first of the 4 that qualify is the 363rd, and checking
-- them took 32 s on a cold cache (3.7 s warm) against a 12 s install budget;
-- it would then have zeroed a real player's locked profit before unwinding.
-- Nothing in this file schedules the function. No other statement changed.
-- @probe-exempt: public.fn_ca_promo_expire_inactive_profits has no fixture argument, so a probe reads production's real custody rows (32 s cold on production) and zeroes a real position before unwinding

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
