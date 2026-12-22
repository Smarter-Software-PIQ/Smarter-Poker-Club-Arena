-- A REFERRAL REWARD WAITS FOR THE FRIEND TO JOIN THE CLUB (2026-12-22).
--
-- Owner rule, 2026-12-22: before the referral bonus goes out, the new player
-- must have fully verified email and phone and joined the club. Only then are
-- the 10 chips released, as Promo Chips from the Midway Union promo wallet.
--
-- What was true. The payment already is Promo Chips from that wallet
-- (midway_referral_pay -> fn_promo_disburse('union', Midway, 'player', ...),
-- amount 10 from the campaign row), and phone and email were already required.
-- The join was not: the verdict answered 'earned' for an invite still at
-- signed_up or verified, while the panel told the inviter "When They Join And
-- Verify Phone And Email".
--
-- Fix. The one verdict every door reads gains waiting_join: the invite must be
-- joined and the friend an active member of that club. The join is also an
-- event that settles, so the reward still pays itself the moment the last
-- condition is met. No schedule, no sweep. Nothing already paid is touched.
--
-- @live-proof: SELECT pg_get_functiondef('smarter_private.midway_referral_verdict(uuid)'::regprocedure) LIKE '%waiting_join%' AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.club_invite_attributions'::regclass AND tgname = 'zzz_midway_referral_pays_on_join' AND tgenabled = 'O')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'smarter_private.midway_referral_verdict(uuid)'::regprocedure)
     IS DISTINCT FROM '84386d9e1bc003dc03480213c4f9e9d3' THEN
    RAISE EXCEPTION 'midway_referral_verdict changed since this was written; re-read it first';
  END IF;
END $pre$;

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

-- The join is the last condition for a friend who verified first. The function
-- is the one the verified_at trigger already runs; it reads only NEW.user_id.
CREATE TRIGGER zzz_midway_referral_pays_on_join
  AFTER INSERT OR UPDATE OF status ON public.club_invite_attributions
  FOR EACH ROW
  WHEN (NEW.status = 'joined')
  EXECUTE FUNCTION smarter_private.midway_referral_on_attributed();

-- @probe-for: smarter_private.midway_referral_verdict
DO $probe$
DECLARE v_state text;
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_verdict(gen_random_uuid())) THEN
    RAISE EXCEPTION 'an unknown invite was given a verdict';
  END IF;
  -- Every recorded invite still answers, and none that is not joined is earned.
  SELECT x.state INTO v_state
    FROM public.club_invite_attributions a
    CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
   WHERE a.status <> 'joined' AND x.state = 'earned' LIMIT 1;
  IF v_state IS NOT NULL THEN
    RAISE EXCEPTION 'an invite that has not joined still reads as earned';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
