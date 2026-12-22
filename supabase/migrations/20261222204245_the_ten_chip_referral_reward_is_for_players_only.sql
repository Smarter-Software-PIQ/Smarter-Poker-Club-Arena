-- THE TEN CHIP REFERRAL REWARD IS FOR PLAYERS ONLY (2026-12-22).
--
-- Owner rule, 2026-12-22: "AGENTS DO NOT RECIVE THE 10 CHIP BONUS FOR REFERRING
-- AND SIGNING UP PLAYERS, THAT IS A PLAYER ONLY PROMO."
--
-- What was true. The verdict asked only that the inviter be an active member
-- of a Midway club with a player wallet, so every role but admin qualified. Of
-- the 16 rewards paid since launch, 15 went to the owner account that reported
-- it and 1 to a player. No agent has been paid.
--
-- Fix. One question, asked by the one verdict every payment reads and by the
-- status the app shows: does the inviter hold only the player role across the
-- Midway clubs, and own no part of the union. An owner, co-owner, admin,
-- agent, sub agent or super agent answers no, is not offered the reward, and
-- an invite of theirs reads players_only. Referral credit, club placement and
-- everything an agent earns are unchanged, and rewards already paid stay paid.
--
-- @live-proof: SELECT pg_get_functiondef('smarter_private.midway_referral_verdict(uuid)'::regprocedure) LIKE '%players_only%' AND pg_get_functiondef('public.fn_ca_promo_referral_status(uuid)'::regprocedure) LIKE '%players_only%'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'smarter_private.midway_referral_verdict(uuid)'::regprocedure) IS DISTINCT FROM '0fe806e1a61f3b0462e23332af6ada85'
     OR (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_ca_promo_referral_status(uuid)'::regprocedure) IS DISTINCT FROM 'dd9dc322fa93f031c430ddc169baff9c' THEN
    RAISE EXCEPTION 'the referral verdict or status changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.midway_referral_is_player(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM public.club_members m JOIN public.union_clubs uc ON uc.club_id = m.club_id
           WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND m.user_id = p_user_id
             AND m.status IN ('active', 'approved') AND COALESCE(m.role, 'player') <> 'player')
     AND NOT EXISTS (SELECT 1 FROM public.unions u
           WHERE u.id = 'fade0000-0000-0000-0000-000000000001' AND u.owner_id = p_user_id)
$fn$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_is_player(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_verdict(p_attribution_id uuid)
RETURNS TABLE (state text, reason text, referee_id uuid, inviter_id uuid, club_id uuid, phone_hash text, devices text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  a public.club_invite_attributions%ROWTYPE;
  v_launch timestamptz;
  v_created timestamptz;
  v_phone boolean;
  v_email boolean;
BEGIN
  SELECT * INTO a FROM public.club_invite_attributions t WHERE t.id = p_attribution_id;
  IF NOT FOUND THEN RETURN; END IF;
  referee_id := a.user_id; inviter_id := a.inviter_id; club_id := a.club_id;

  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = a.id) THEN
    state := 'paid'; RETURN NEXT; RETURN;
  END IF;

  SELECT c.launched_at INTO v_launch FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  SELECT u.created_at, p.phone_verified IS TRUE,
         p.email_verified IS TRUE OR (u.email_confirmed_at IS NOT NULL
           AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple'))
    INTO v_created, v_phone, v_email
    FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = a.user_id;
  SELECT b.phone_hash INTO phone_hash FROM public.ca_signup_promo_verified_phones b WHERE b.user_id = a.user_id;
  SELECT array_agg(encode(extensions.digest('midway-invite:' || d.device, 'sha256'), 'hex') ORDER BY d.device)
    INTO devices FROM (
      SELECT DISTINCT lower(s.device_id) AS device FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = a.user_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101) d;

  state := 'not_counted';
  IF v_created IS NULL OR v_launch IS NULL OR v_created < v_launch THEN reason := 'before_launch';
  ELSIF NOT a.fresh_signup THEN reason := 'existing_player';
  ELSIF a.user_id = a.inviter_id OR a.status = 'blocked' OR a.block_reason IS NOT NULL THEN
    reason := CASE a.block_reason WHEN 'same_phone' THEN 'shared_phone' WHEN 'same_device' THEN 'shared_device' ELSE 'blocked' END;
  ELSIF public.fn_ca_is_fixture_account(a.user_id) OR public.fn_ca_is_fixture_account(a.inviter_id) THEN
    reason := 'blocked';
  ELSIF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id = uc.club_id
          WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND uc.club_id = a.club_id
            AND cm.user_id = a.inviter_id AND cm.status IN ('active', 'approved')
            AND COALESCE(cm.role, 'player') <> 'admin') THEN
    -- Outside Midway, or an inviter with no player wallet there: decided here,
    -- so an invite that can never pay never stands in front of one that can.
    reason := 'not_eligible';
  -- Owner rule, 2026-12-22: a player only promo. Agents and staff earn from
  -- their players through the club, never from this reward.
  ELSIF NOT smarter_private.midway_referral_is_player(a.inviter_id) THEN reason := 'players_only';
  ELSIF a.status NOT IN ('signed_up', 'verified', 'joined')
     OR NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = a.user_id AND r.referrer_id = a.inviter_id) THEN
    reason := 'another_inviter';
  ELSIF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = a.user_id) THEN
    reason := 'already_rewarded';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM public.ca_signup_promo_verified_phones own
          WHERE own.user_id = a.inviter_id AND own.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'shared_phone';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r
          WHERE r.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'phone_already_used';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM public.anti_cheat_device_sightings s
          WHERE s.user_id = a.inviter_id
            AND encode(extensions.digest('midway-invite:' || lower(s.device_id), 'sha256'), 'hex') = ANY (devices)) THEN
    reason := 'shared_device';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_devices d
          WHERE d.device_hash = ANY (devices)) THEN
    reason := 'device_already_used';
  ELSIF cardinality(devices) > 100 THEN reason := 'blocked';
  ELSIF NOT v_phone OR phone_hash IS NULL THEN state := 'waiting_phone';
  ELSIF NOT v_email THEN state := 'waiting_email';
  ELSIF devices IS NULL THEN state := 'waiting_app';
  -- Owner rule, 2026-12-22: nothing is released until the new player has
  -- verified phone and email AND joined the club they were invited to.
  ELSIF a.status <> 'joined' OR NOT EXISTS (SELECT 1 FROM public.club_members cm
          WHERE cm.club_id = a.club_id AND cm.user_id = a.user_id
            AND cm.status IN ('active', 'approved')) THEN state := 'waiting_join';
  ELSE state := 'earned';
  END IF;
  RETURN NEXT;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_verdict(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_referral_status(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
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
    'offered', v_closed IS NULL OR v_closed IN ('monthly_limit', 'bankroll_challenge'),
    'closed', v_closed,
    'amount', v_set.amount,
    'play_through', v_multiplier,
    'monthly_limit', v_set.inviter_monthly_limit,
    'paid_this_month', (SELECT count(*) FROM smarter_private.midway_referral_receipts r
                         WHERE r.inviter_id = v_actor AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')),
    'claim', v_claim,
    'friends', v_friends);
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_referral_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_referral_status(uuid) TO authenticated;

-- @probe-for: smarter_private.midway_referral_is_player
-- @probe-for: smarter_private.midway_referral_verdict
DO $probe$
BEGIN
  IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
               CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
              WHERE x.state NOT IN ('paid', 'not_counted')
                AND NOT smarter_private.midway_referral_is_player(a.inviter_id)) THEN
    RAISE EXCEPTION 'an agent or staff account can still earn a player reward';
  END IF;
  IF smarter_private.midway_referral_is_player(gen_random_uuid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'an account with no staff role was refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The status answers only a signed-in player, so an unsigned call must refuse.
-- @probe-for: public.fn_ca_promo_referral_status
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_referral_status(gen_random_uuid());
    RAISE EXCEPTION 'the status answered a caller who is not signed in';
  EXCEPTION WHEN invalid_authorization_specification THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
