-- No monthly ceiling on verified referrals. Keep the rolling daily hold,
-- campaign funding, eligibility checks, and duplicate receipt protections.
-- @replaces-md5: smarter_private.midway_referral_closed(uuid)=2c40424914f0115ed69622582be36da1
-- @replaces-md5: public.fn_ca_promo_referral_status(uuid)=964457c2d4a6830972b8d713f70ca2bf
-- @replaces-md5: public.fn_ca_promo_referral_owner(jsonb)=e93bf7cdb27c8d69a19ad0262831ac35
-- @replaces-md5: public.fn_sp_digest_promo_chips(date)=ba4dc3fb0fca2da72efc36b172c7d45c
-- @live-proof: position('monthly_limit' in pg_get_functiondef('smarter_private.midway_referral_closed(uuid)'::regprocedure)) = 0 AND position('daily_limit' in pg_get_functiondef('smarter_private.midway_referral_closed(uuid)'::regprocedure)) > 0
-- @live-proof: position('monthly_limit' in pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure)) = 0 AND position('monthly_limit' in pg_get_functiondef('public.fn_ca_promo_referral_owner(jsonb)'::regprocedure)) = 0 AND position('monthly_limit' in pg_get_functiondef('public.fn_ca_promo_referral_status(uuid)'::regprocedure)) = 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_closed(p_inviter_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN c.singleton IS NULL OR NOT c.enabled THEN 'paused'
    WHEN COALESCE((SELECT w.promo_wallet FROM public.union_wallets w
                    WHERE w.union_id = 'fade0000-0000-0000-0000-000000000001'), 0) < c.amount THEN 'wallet'
    WHEN (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r
           WHERE r.paid_at >= date_trunc('week', now(), 'America/Chicago')) + c.amount > c.weekly_budget THEN 'weekly_budget'
    -- REFERRAL_DAILY_LIMIT_20261224: ten rewards for one inviter in any 24 hours.
    -- Read here, inside the payment and under its wallet lock, so no other door
    -- can pay past it. What is held stays earned and pays once there is room.
    WHEN (SELECT count(*) FROM smarter_private.midway_referral_receipts r
           WHERE r.inviter_id = p_inviter_id
             AND r.paid_at > now() - interval '24 hours') >= 10 THEN 'daily_limit'
    -- The 25 To 1K run is organic chips only, and any other credit ends it
    -- (Dan, 2026-12-02). A reward the inviter never asked for must not: it waits
    -- until the run is over, or past the run's own 45 days.
    WHEN EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e
           WHERE e.user_id = p_inviter_id AND e.status = 'active'
             AND e.started_at > now() - interval '45 days') THEN 'bankroll_challenge'
  END
  FROM (VALUES (1)) one LEFT JOIN smarter_private.midway_referral_campaign c ON c.singleton;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_referral_status(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_closed text;
  v_set record;
  v_friends jsonb;
  v_claim uuid;
  v_multiplier numeric;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id = uc.club_id
                  WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND uc.club_id = p_club_id
                    AND cm.user_id = v_actor AND cm.status IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('offered', false, 'friends', '[]'::jsonb);
  END IF;
  -- A player only promo: an agent or staff account is never offered it.
  IF NOT smarter_private.midway_referral_is_player(v_actor) THEN
    RETURN jsonb_build_object('offered', false, 'closed', 'players_only', 'friends', '[]'::jsonb);
  END IF;
  SELECT * INTO v_set FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  SELECT s.multiplier INTO v_multiplier FROM public.ca_promo_play_through_settings s
   WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from <= now();
  v_closed := smarter_private.midway_referral_closed(v_actor);

  WITH recent AS (
    SELECT a.id, a.user_id, a.claimed_at FROM public.club_invite_attributions a
     WHERE a.club_id = p_club_id AND a.inviter_id = v_actor AND a.claimed_at >= v_set.launched_at
     ORDER BY a.claimed_at DESC LIMIT 25
  ), judged AS (
    SELECT r.*, x.state, x.reason FROM recent r
      CROSS JOIN LATERAL smarter_private.midway_referral_verdict(r.id) x
     WHERE x.reason IS DISTINCT FROM 'before_launch'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', j.id, 'name', COALESCE(public.fn_player_display_name(j.user_id), 'New Player'),
           'state', j.state, 'reason', j.reason) ORDER BY j.claimed_at DESC), '[]'::jsonb)
    INTO v_friends FROM judged j;
  -- The oldest earned reward, wherever it sits: 25 newer invites must not hide it.
  IF v_closed IS NULL THEN
    SELECT a.id INTO v_claim FROM public.club_invite_attributions a
      JOIN public.profiles p ON p.id = a.user_id AND p.phone_verified
      CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
     WHERE a.club_id = p_club_id AND a.inviter_id = v_actor AND a.claimed_at >= v_set.launched_at
       AND a.fresh_signup AND x.state = 'earned'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = a.id)
     ORDER BY a.claimed_at, a.id LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'offered', v_closed IS NULL OR v_closed IN ('daily_limit', 'bankroll_challenge'),
    'closed', v_closed,
    'amount', v_set.amount,
    'play_through', v_multiplier,
    'paid_this_month', (SELECT count(*) FROM smarter_private.midway_referral_receipts r
                         WHERE r.inviter_id = v_actor AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')),
    'claim', v_claim,
    'friends', v_friends);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_referral_owner(p_changes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_old smarter_private.midway_referral_campaign%ROWTYPE;
  v_new smarter_private.midway_referral_campaign%ROWTYPE;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_actor) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  IF p_changes IS NOT NULL THEN
    IF jsonb_typeof(p_changes) <> 'object'
       OR p_changes - ARRAY['enabled', 'amount', 'weekly_budget'] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'Unknown Referral Setting' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO STRICT v_old FROM smarter_private.midway_referral_campaign c WHERE c.singleton FOR UPDATE;
    UPDATE smarter_private.midway_referral_campaign c SET
      enabled = COALESCE((p_changes ->> 'enabled')::boolean, c.enabled),
      amount = COALESCE((p_changes ->> 'amount')::numeric, c.amount),
      weekly_budget = COALESCE((p_changes ->> 'weekly_budget')::numeric, c.weekly_budget),
      updated_at = clock_timestamp(), updated_by = v_actor
     WHERE c.singleton RETURNING * INTO v_new;
    INSERT INTO smarter_private.midway_referral_settings_log(changed_by, before, after)
    VALUES (v_actor, to_jsonb(v_old), to_jsonb(v_new));
  END IF;
  SELECT * INTO STRICT v_new FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  RETURN jsonb_build_object('allowed', true,
    'enabled', v_new.enabled, 'amount', v_new.amount, 'weekly_budget', v_new.weekly_budget,
    'wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union),
    'paid_this_week', (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r
                        WHERE r.paid_at >= date_trunc('week', now(), 'America/Chicago')),
    'referrals_paid', (SELECT count(*) FROM smarter_private.midway_referral_receipts),
    'chips_paid', (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r),
    'offers', (SELECT COALESCE(jsonb_agg(o ORDER BY o.players DESC, o.offer), '[]'::jsonb) FROM (
                 SELECT t.offer, count(DISTINCT t.user_id) AS players, sum(t.taps) AS taps
                   FROM smarter_private.club_promo_offer_taps t
                   JOIN public.union_clubs uc ON uc.club_id = t.club_id AND uc.union_id = v_union
                  WHERE t.day > (now() AT TIME ZONE 'America/Chicago')::date - 30 GROUP BY t.offer) o));
END
$fn$;

-- Retain the historical settings column for compatibility, but neither
-- read it nor accept edits. Remove only the obsolete monthly digest rule.
DO $digest$
DECLARE
  original text := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  obsolete text := $rule$    UNION ALL
    -- Inviter exceeded the monthly verified referral cap in the Chicago month of p_day.
    SELECT r.inviter_id AS to_user_id, max(r.club_id::text)::uuid AS club_id,
           round(sum(r.amount), 2) AS amount, max(r.paid_at) AS created_at,
           format('Midway Verified Club Referral paid %s times this month (limit %s)', count(*), c.inviter_monthly_limit) AS detail
      FROM smarter_private.midway_referral_receipts r
      JOIN smarter_private.midway_referral_campaign c ON c.singleton
     WHERE r.paid_at >= date_trunc('month', v_s, 'America/Chicago')
       AND r.paid_at < date_trunc('month', v_s, 'America/Chicago') + interval '1 month'
       AND EXISTS (
         SELECT 1 FROM smarter_private.midway_referral_receipts t
          WHERE t.inviter_id = r.inviter_id AND t.paid_at >= v_s AND t.paid_at < v_e
       )
     GROUP BY r.inviter_id, c.inviter_monthly_limit
    HAVING count(*) > c.inviter_monthly_limit
$rule$;
BEGIN
  IF strpos(original, obsolete) = 0 THEN
    RAISE EXCEPTION 'Referral cap digest rule changed';
  END IF;
  EXECUTE replace(original, obsolete, '');
END
$digest$;

REVOKE ALL ON FUNCTION smarter_private.midway_referral_closed(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_referral_owner(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_ca_promo_referral_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_referral_owner(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_referral_status(uuid) TO authenticated, service_role;

-- @probe-for: smarter_private.midway_referral_closed
-- @probe-for: public.fn_ca_promo_referral_owner
-- @probe-for: public.fn_ca_promo_referral_status
-- @probe-for: public.fn_sp_digest_promo_chips
DO $probe$
BEGIN
  PERFORM smarter_private.midway_referral_closed(NULL::uuid);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.fn_sp_digest_promo_chips('2020-01-01'::date);
  BEGIN
    PERFORM public.fn_ca_promo_referral_owner(NULL::jsonb);
    RAISE EXCEPTION 'Anonymous settings access';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  BEGIN
    PERFORM public.fn_ca_promo_referral_status(NULL::uuid);
    RAISE EXCEPTION 'Anonymous status access';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
