-- EVERY REFERRAL REWARD WAITS FOR A VERIFIED MEMBER, AND IS REALLY PAID (2026-12-22).
--
-- Owner rule, 2026-12-22: "make sure that before any referral bonus go's out
-- that the new player has fully verified there email and phone, and has joined
-- the kings club." The 10 promo chips already wait (20261222164106). The 500
-- and 100 Diamond referral reward still paid at the email confirmation alone.
-- This also narrows the 2026-10-17 rule ("YES PAY OUT DIAMONDS FOR ALL
-- REFERRALS") in timing only: every referral still pays, once those three
-- things are true.
--
-- Two defects read from production while doing it.
--
-- 1. A settlement that ran inside a player's own request was refused by the
--    balance guard ("profiles.diamonds is server-managed", 42501) and logged as
--    a warning. Fourteen times in the last 24 hours. Every invite claimed after
--    the email was already confirmed took this path; most were rescued only
--    because the web app also calls the settlement endpoint afterwards.
-- 2. Verifying a phone then marked the referral completed without paying it
--    (fn_club_invite_mark_verified), so the failure read as a success. Ten
--    referrals say completed with no Diamond credit to anybody.
--
-- Fix. fn_settle_signup_referral is the only writer of 'completed'. It records
-- the referral at once (club placement reads that record), pays once
-- smarter_private.referral_waiting_on answers nothing, and issues the award as
-- the server whoever's request it is in. The phone verification, the email
-- verification, the recorded join and the friend opening the app each call it.
-- Browsers lose the write grants on public.referrals: a signed-in player could
-- insert a row naming any referrer. Every real writer is a definer function or
-- the server key.
--
-- The ten. They return to pending and go through the same settlement: 8 friends
-- are fully verified members, so their inviters (kingfish five, Probyourmom,
-- twin2983 and burls one each) receive the 500 and each friend the 100. rioux
-- and Quaker have not verified an email yet and pay when they do. No chips
-- move, nothing already paid changes, and nothing is taken from anybody.
--
-- @live-proof: SELECT to_regprocedure('smarter_private.referral_waiting_on(uuid)') IS NOT NULL AND pg_get_functiondef('public.fn_settle_signup_referral(uuid)'::regprocedure) LIKE '%referral_waiting_on%' AND NOT has_table_privilege('authenticated', 'public.referrals', 'INSERT')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(e.sig, ', ') INTO v_bad FROM (VALUES
    ('public.fn_settle_signup_referral(uuid)', '339778bf71c7df28520c718d7c8bc0c1'),
    ('public.fn_club_invite_mark_verified(uuid)', '5e3397f03f5eea02e7c67aebf2ca1a42'),
    ('public.trg_club_invite_phone_verified()', '2e63ba6696b6a02eebd83169b7210e3f'),
    ('smarter_private.midway_referral_settle_friend(uuid)', 'f6336a2228ab3b6a6c764d17c4bac034')
  ) e(sig, md5)
   WHERE (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(e.sig)) IS DISTINCT FROM e.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: %', v_bad;
  END IF;
END $pre$;

-- What a new player still owes before any referral reward for them is released:
-- 'phone', 'email', 'join', or NULL when all three are done. The email rule is
-- the one midway_referral_verdict uses.
CREATE FUNCTION smarter_private.referral_waiting_on(p_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT CASE
    WHEN p.phone_verified IS NOT TRUE THEN 'phone'
    WHEN NOT (p.email_verified IS TRUE OR (u.email_confirmed_at IS NOT NULL
           AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple'))) THEN 'email'
    WHEN NOT EXISTS (SELECT 1 FROM public.club_members m
           WHERE m.user_id = p.id AND m.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
             AND m.status IN ('active', 'approved')) THEN 'join'
  END
  FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = p_user_id
  UNION ALL
  SELECT 'phone' WHERE NOT EXISTS (SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = p_user_id)
$fn$;

CREATE OR REPLACE FUNCTION public.fn_settle_signup_referral(p_referee uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $fn$
DECLARE
    v_confirmed  timestamptz;
    v_referrer   uuid;
    v_number     text;
    v_referrer_r jsonb;
    v_referee_r  jsonb;
    v_ok_referrer boolean;
    v_ok_referee  boolean;
    v_status      text;
    v_waiting     text;
    v_claims      text;
    v_role        text;
    v_sub         text;
BEGIN
    IF p_referee IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
    END IF;

    -- One settlement per new player at a time (the triggers and the endpoint can race).
    PERFORM pg_advisory_xact_lock(1799876947, hashtext(p_referee::text));
    -- This settlement's own INSERT into public.referrals must not re-enter it
    -- through on_referral_recorded_settles_referral.
    PERFORM set_config('ca.settling_referral', p_referee::text, true);

    SELECT u.email_confirmed_at INTO v_confirmed FROM auth.users u WHERE u.id = p_referee;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_user');
    END IF;
    IF v_confirmed IS NULL AND NOT EXISTS (SELECT 1 FROM public.profiles p
                                             WHERE p.id = p_referee AND p.email_verified IS TRUE) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'email_not_verified');
    END IF;

    -- A referral already on record keeps its referrer; otherwise read the sign-up record.
    SELECT r.referrer_id, r.referral_code_used INTO v_referrer, v_number
      FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_referrer IS NULL THEN
        SELECT s.referrer_id, s.player_number INTO v_referrer, v_number
          FROM public.fn_signup_referrer(p_referee) s;
    END IF;
    IF v_referrer IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'no_referral');
    END IF;
    IF v_referrer = p_referee THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'self_referral');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_referee) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_profile');
    END IF;

    -- A pending row (fn_club_invite_claim records one) is kept and completed below.
    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_referrer, p_referee, COALESCE(v_number, ''), 'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_referrer
     WHERE id = p_referee AND referred_by IS NULL;

    -- Settled is settled: a repeat call issues nothing and changes nothing.
    SELECT r.status INTO v_status FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_status = 'completed' THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'paid', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;
    -- A self referral caught by phone or device never pays.
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_referee AND a.inviter_id = v_referrer AND a.status = 'blocked') THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'blocked', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;
    -- Owner rule, 2026-12-22: recorded now, paid only once the new player has
    -- verified phone and email and joined the KINGS CLUB. Whichever comes last
    -- calls this again.
    v_waiting := smarter_private.referral_waiting_on(p_referee);
    IF v_waiting IS NOT NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'waiting_' || v_waiting, 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    -- The award is the server's, whoever's request it runs in. Under a player's
    -- own session the balance guard refused it (42501) and the trigger could
    -- only log it, so the friend's own claim of an invite never paid anybody.
    v_claims := current_setting('request.jwt.claims', true);
    v_role   := current_setting('request.jwt.claim.role', true);
    v_sub    := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    v_referrer_r := public.award_diamonds_v2(
        v_referrer, 'referral_qualified',
        'referral_qualified_' || v_referrer || '_' || p_referee,
        p_referee::text,
        jsonb_build_object('referee_id', p_referee, 'source', 'fn_settle_signup_referral')
    );
    v_referee_r := public.award_diamonds_v2(
        p_referee, 'referral_referee',
        'referral_referee_' || p_referee || '_' || v_referrer,
        v_referrer::text,
        jsonb_build_object('referrer_id', v_referrer, 'source', 'fn_settle_signup_referral')
    );

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);

    -- Paid is read from the journal, never from the refusal's wording. A
    -- repeat call the same day is refused 'action_limit' (referral_referee is
    -- one a day) before 'already_claimed' is ever reached, and must not undo a
    -- completed referral.
    v_ok_referrer := COALESCE((v_referrer_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = v_referrer AND t.amount > 0
                      AND t.reference_id = 'referral_qualified_' || v_referrer || '_' || p_referee);
    v_ok_referee := COALESCE((v_referee_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = p_referee AND t.amount > 0
                      AND t.transaction_type = 'referral_referee');

    UPDATE public.referrals
       SET reward_claimed_referrer = COALESCE(reward_claimed_referrer, false) OR v_ok_referrer,
           reward_claimed_referee  = COALESCE(reward_claimed_referee, false) OR v_ok_referee,
           status       = CASE WHEN v_ok_referrer AND v_ok_referee THEN 'completed' ELSE status END,
           completed_at = CASE WHEN v_ok_referrer AND v_ok_referee THEN COALESCE(completed_at, now()) ELSE completed_at END
     WHERE referee_id = p_referee;

    RETURN jsonb_build_object(
        'ok', v_ok_referrer AND v_ok_referee,
        'reason', CASE WHEN v_ok_referrer AND v_ok_referee THEN 'paid' ELSE 'award_refused' END,
        'referrer_id', v_referrer,
        'referrer', v_referrer_r,
        'referee', v_referee_r
    );
END;
$fn$;

-- One of the three facts just became true for this player. It can never undo
-- the event that called it.
CREATE FUNCTION smarter_private.referral_settle_if_waiting(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = p_user_id AND r.status = 'pending')
     AND smarter_private.referral_waiting_on(p_user_id) IS NULL THEN
    PERFORM public.fn_settle_signup_referral(p_user_id);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral settlement for % failed: % (%)', p_user_id, SQLERRM, SQLSTATE;
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_club_invite_mark_verified(p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $fn$
DECLARE
  v_me        record;
  v_row       record;
  v_inv_phone text;
  v_my_phone  text;
  v_count     integer := 0;
BEGIN
  SELECT id, COALESCE(NULLIF(btrim(alias), ''), username) AS username, phone, phone_verified INTO v_me FROM public.profiles WHERE id = p_user_id FOR NO KEY UPDATE;
  IF FOUND AND v_me.phone_verified IS TRUE THEN
    PERFORM public.fn_club_membership_lock(p_user_id);
  END IF;
  IF NOT FOUND OR v_me.phone_verified IS NOT TRUE THEN RETURN 0; END IF;

  v_my_phone := right(regexp_replace(COALESCE(v_me.phone, ''), '\D', '', 'g'), 10);

  -- A player may join before or after verifying: both are verified once, here.
  FOR v_row IN
    SELECT a.* FROM public.club_invite_attributions a
     WHERE a.user_id = p_user_id
       AND (a.status = 'signed_up' OR (a.status = 'joined' AND a.verified_at IS NULL))
     -- @lifecycle-exclusive-lock: this player's own invite rows, unchanged from the live body; no tournament row is read.
     FOR UPDATE
  LOOP
    SELECT right(regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g'), 10)
      INTO v_inv_phone FROM public.profiles p WHERE p.id = v_row.inviter_id;

    IF length(v_my_phone) = 10 AND v_my_phone = v_inv_phone
       AND NOT public.fn_club_invite_is_exempt(p_user_id)
       AND NOT public.fn_club_invite_is_exempt(v_row.inviter_id) THEN
      UPDATE public.club_invite_attributions
         SET status = 'blocked', block_reason = 'same_phone'
       WHERE id = v_row.id;
      DELETE FROM public.referrals
       WHERE referee_id = p_user_id AND referrer_id = v_row.inviter_id AND status = 'pending';
      UPDATE public.profiles SET referred_by = NULL
       WHERE id = p_user_id AND referred_by = v_row.inviter_id;
      PERFORM smarter_private.remove_blocked_invite_placement(v_row.club_id,p_user_id,v_row.inviter_id);
      CONTINUE;
    END IF;

    IF v_row.status = 'joined' THEN
      UPDATE public.club_invite_attributions SET verified_at = now() WHERE id = v_row.id;
    ELSE
      UPDATE public.club_invite_attributions
         SET status = 'verified', verified_at = now()
       WHERE id = v_row.id;
    END IF;
    v_count := v_count + 1;

    -- The referral is completed by fn_settle_signup_referral, which pays it,
    -- and by nothing else.
  END LOOP;

  RETURN v_count;
END $fn$;

CREATE OR REPLACE FUNCTION public.trg_club_invite_phone_verified()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $fn$
BEGIN
  BEGIN
    PERFORM public.fn_club_invite_mark_verified(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    -- Crediting an invite must never be able to undo a phone verification.
    RAISE WARNING 'fn_club_invite_mark_verified(%) failed: %', NEW.id, SQLERRM;
  END;
  PERFORM smarter_private.referral_settle_if_waiting(NEW.id);
  RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_settle_friend(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v_id uuid;
BEGIN
  -- The Diamond reward waits on the same three facts, so the same events pay it.
  PERFORM smarter_private.referral_settle_if_waiting(p_user_id);
  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = p_user_id) THEN RETURN; END IF;
  -- One friend can carry one reward, so the first earned invite is the only try.
  SELECT a.id INTO v_id FROM public.club_invite_attributions a
    JOIN smarter_private.midway_referral_campaign c ON c.singleton AND a.claimed_at >= c.launched_at
    CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
   WHERE a.user_id = p_user_id AND a.fresh_signup AND x.state = 'earned'
   ORDER BY a.claimed_at, a.id LIMIT 1;
  IF v_id IS NOT NULL THEN PERFORM smarter_private.midway_referral_try(v_id); END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral reward check for % failed: %', p_user_id, SQLERRM;
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.referral_waiting_on(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.referral_settle_if_waiting(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_settle_signup_referral(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_settle_signup_referral(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_club_invite_mark_verified(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_club_invite_phone_verified() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_settle_friend(uuid) FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.referrals FROM anon, authenticated;

-- The referrals that say completed while nobody was credited, through the same door.
DO $settle$
DECLARE
  v_ids uuid[];
  v_id uuid;
  v_res jsonb;
  v_paid integer := 0;
  v_rows integer;
  v_chips numeric;
BEGIN
  WITH unpaid AS (
    UPDATE public.referrals r SET status = 'pending', completed_at = NULL
     WHERE r.status = 'completed'
       AND NOT COALESCE(r.reward_claimed_referrer, false) AND NOT COALESCE(r.reward_claimed_referee, false)
       AND NOT EXISTS (SELECT 1 FROM public.diamond_transactions t WHERE t.user_id = r.referrer_id AND t.amount > 0
             AND t.reference_id = 'referral_qualified_' || r.referrer_id || '_' || r.referee_id)
       AND NOT EXISTS (SELECT 1 FROM public.diamond_transactions t WHERE t.user_id = r.referee_id AND t.amount > 0
             AND t.transaction_type = 'referral_referee')
    RETURNING r.referee_id)
  SELECT COALESCE(array_agg(referee_id ORDER BY referee_id), '{}') INTO v_ids FROM unpaid;
  IF cardinality(v_ids) > 25 THEN
    RAISE EXCEPTION '% referrals read as unpaid; ten were read when this was written', cardinality(v_ids);
  END IF;
  SELECT COALESCE(sum(m.chip_balance + COALESCE(m.promo_balance, 0)), 0) INTO v_chips
    FROM public.club_members m WHERE m.user_id = ANY (v_ids);

  FOREACH v_id IN ARRAY v_ids LOOP
    v_res := public.fn_settle_signup_referral(v_id);
    IF v_res ->> 'reason' = 'paid' THEN
      v_paid := v_paid + 1;
      IF (v_res -> 'referrer' ->> 'awarded')::integer <> 500 OR (v_res -> 'referee' ->> 'awarded')::integer <> 100 THEN
        RAISE EXCEPTION 'referral of % paid an unexpected amount: %', v_id, v_res;
      END IF;
    ELSIF v_res ->> 'reason' NOT IN ('waiting_phone', 'waiting_email', 'waiting_join', 'email_not_verified') THEN
      RAISE EXCEPTION 'referral of % neither paid nor waits: %', v_id, v_res;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_rows FROM public.diamond_transactions t
   WHERE t.created_at = now() AND t.transaction_type IN ('referral_qualified', 'referral_referee')
     AND (t.metadata ->> 'referee_id' = ANY (v_ids::text[]) OR t.user_id = ANY (v_ids));
  IF v_rows <> 2 * v_paid THEN
    RAISE EXCEPTION '% referrals paid but % credits written', v_paid, v_rows;
  END IF;
  IF v_chips IS DISTINCT FROM (SELECT COALESCE(sum(m.chip_balance + COALESCE(m.promo_balance, 0)), 0)
                                 FROM public.club_members m WHERE m.user_id = ANY (v_ids)) THEN
    RAISE EXCEPTION 'a chip balance moved';
  END IF;
  RAISE NOTICE 'unpaid referrals: % found, % paid, % waiting', cardinality(v_ids), v_paid, cardinality(v_ids) - v_paid;
END $settle$;

-- @probe-for: smarter_private.referral_waiting_on
-- @probe-for: smarter_private.referral_settle_if_waiting
-- @probe-for: public.fn_settle_signup_referral
-- @probe-for: public.fn_club_invite_mark_verified
-- @probe-for: public.trg_club_invite_phone_verified
-- @probe-for: smarter_private.midway_referral_settle_friend
DO $probe$
DECLARE v_nobody uuid := gen_random_uuid(); v_before bigint;
BEGIN
  IF smarter_private.referral_waiting_on(v_nobody) IS DISTINCT FROM 'phone' THEN
    RAISE EXCEPTION 'an unknown player read as ready';
  END IF;
  IF public.fn_settle_signup_referral(v_nobody) ->> 'reason' IS DISTINCT FROM 'no_user' THEN
    RAISE EXCEPTION 'an unknown player was settled';
  END IF;
  IF public.fn_club_invite_mark_verified(v_nobody) <> 0 THEN
    RAISE EXCEPTION 'an unknown player was marked verified';
  END IF;
  SELECT count(*) INTO v_before FROM public.diamond_transactions t WHERE t.created_at = now();
  PERFORM smarter_private.referral_settle_if_waiting(r.referee_id), smarter_private.midway_referral_settle_friend(v_nobody)
     FROM public.referrals r WHERE r.status = 'completed' LIMIT 1;
  IF v_before <> (SELECT count(*) FROM public.diamond_transactions t WHERE t.created_at = now()) THEN
    RAISE EXCEPTION 'a settled referral was credited again';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
