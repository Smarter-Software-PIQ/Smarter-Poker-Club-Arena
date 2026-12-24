-- AN AGENT'S INVITE NEVER PAYS THE TEN CHIP REWARD (2026-12-23).
--
-- Owner rule, 2026-12-23: "agents are not supposed to receive 10 chips when
-- then sign up a player. make sure they do not get 10 chips when referring a
-- player as there downline".
--
-- What was true. Since 20261222204245 the verdict refuses an inviter who is an
-- agent, staff or an owner NOW, and none has been paid since. But a reward is
-- paid whenever the friend finishes verifying, which can be weeks after the
-- signup. An agent made a player again in between was judged as a player, so
-- the friends signed up as an agent's downline would have paid 10 chips each.
--
-- Fix. The verdict also asks what the inviter was when the friend signed up
-- and when the friend joined the club. accounting_agreement_history already
-- records every change of a membership's role and status, append only, so the
-- answer does not move when a role or an upline does. Someone who was an agent
-- once and a player when they sent the invite is still paid.
--
-- Read on production before writing this: all 63 invites agents and owners
-- sent since launch answer "not a player then", and every one of the 38 paid
-- or waiting invites from players answers "a player then". Nobody's reward
-- changes today. Rewards already paid stay paid.
--
-- @live-proof: SELECT pg_get_functiondef('smarter_private.midway_referral_verdict(uuid)'::regprocedure) LIKE '%midway_referral_was_player(a.inviter_id, a.claimed_at)%'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'smarter_private.midway_referral_verdict(uuid)'::regprocedure) IS DISTINCT FROM '7de35730935942306d62a24e5ff91fa1' THEN
    RAISE EXCEPTION 'the referral verdict changed since this was written; re-read it first';
  END IF;
END $pre$;

-- What a membership was at a moment: the last change recorded by then, or what
-- the first change after it replaced. With no change on record it is what it is
-- now, which midway_referral_is_player has already answered.
CREATE FUNCTION smarter_private.midway_referral_was_player(p_user_id uuid, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT p_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.union_clubs uc
      CROSS JOIN LATERAL (
        SELECT s.terms FROM (
          (SELECT 1 AS pick, h.after_terms AS terms FROM public.accounting_agreement_history h
            WHERE h.entity_type = 'club_members' AND h.entity_key = uc.club_id::text || ':' || p_user_id::text
              AND h.observed_at <= p_at ORDER BY h.observed_at DESC, h.id DESC LIMIT 1)
          UNION ALL
          (SELECT 2, h.before_terms FROM public.accounting_agreement_history h
            WHERE h.entity_type = 'club_members' AND h.entity_key = uc.club_id::text || ':' || p_user_id::text
              AND h.observed_at > p_at ORDER BY h.observed_at, h.id LIMIT 1)) s
         ORDER BY s.pick LIMIT 1) then_was
     WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001'
       AND then_was.terms ->> 'status' IN ('active', 'approved')
       AND COALESCE(then_was.terms ->> 'role', 'player') <> 'player')
$fn$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_was_player(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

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
  -- Owner rule, 2026-12-23: nor for a friend an agent brought in as their
  -- downline, even once that agent is an ordinary player again.
  ELSIF NOT smarter_private.midway_referral_was_player(a.inviter_id, a.claimed_at)
     OR NOT smarter_private.midway_referral_was_player(a.inviter_id, a.joined_at) THEN reason := 'players_only';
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

-- @probe-for: smarter_private.midway_referral_was_player
-- @probe-for: smarter_private.midway_referral_verdict
DO $probe$
BEGIN
  IF smarter_private.midway_referral_was_player(gen_random_uuid(), now()) IS NOT TRUE THEN
    RAISE EXCEPTION 'an account with no staff role on record was refused';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
               CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
              WHERE x.state NOT IN ('paid', 'not_counted')
                AND NOT smarter_private.midway_referral_was_player(a.inviter_id, a.claimed_at)) THEN
    RAISE EXCEPTION 'a friend an agent signed up can still pay the reward';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
