-- A SAVED SIGNUP REFERRAL IS RECORDED BY EVERY SETTLING EVENT (2026-12-22).
--
-- A Google or Facebook account is created before it has a referrer, so the
-- trigger that records an email signup's referral finds nothing. The website
-- saves the referrer a moment later and recorded the referral only when Step 2
-- was finished. Read from production, signups since 2026-11-15 that carry a
-- referrer: email 100 of 100 on record, Google 13 of 14, Facebook 27 of 32.
-- The six (ARCHIKNOCK and five unfinished Facebook accounts) have the referrer
-- saved on the account and no row in public.referrals.
--
-- Cause here. referral_settle_if_waiting, which the phone, the join and the
-- friend's next app open all call, acted only on a row that already existed. A
-- referrer known to the account but never recorded was ignored for good, so
-- his 500 and the friend's 100 would never have been paid. club_placement_referrer
-- has read the account since 20261222073807; this event path did not.
--
-- Fix. With no row on record, the same function records the referrer the
-- account names, through the insert whose own trigger places and settles it.
-- It accepts a referrer the server bound (app_metadata.signup_referral, which a
-- player cannot write) or an account younger than 30 days, the window club
-- placement uses, so an old account cannot name a referrer later. An inviter
-- whose invite was blocked as a self referral is never recorded again. The
-- settlement, its amounts and its phone, email and club rule are unchanged.
--
-- The six are recorded once below through that same door. All six still wait
-- for a phone, so nothing is paid to anybody by this file as read when written.
-- The website half (record at the moment the referrer is saved) is World Hub's
-- a-social-signup-records-its-referral-at-once.
--
-- @live-proof: SELECT pg_get_functiondef('smarter_private.referral_settle_if_waiting(uuid)'::regprocedure) LIKE '%signup_record_referrer(%'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'smarter_private.referral_settle_if_waiting(uuid)'::regprocedure)
     IS DISTINCT FROM '296f2ad3bdceda537d0b9141f73f064f' THEN
    RAISE EXCEPTION 'referral_settle_if_waiting changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION smarter_private.referral_settle_if_waiting(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  -- A referrer saved on the account and never recorded is recorded now. The
  -- insert's own trigger places and settles it.
  IF NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = p_user_id) THEN
    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    SELECT p.id, u.id, COALESCE(p.player_number, ''), 'pending'
      FROM auth.users u
      JOIN public.profiles me ON me.id = u.id
      JOIN public.profiles p ON p.id = smarter_private.signup_record_referrer(u.id)
     WHERE u.id = p_user_id AND p.id <> u.id
       AND (u.raw_app_meta_data ? 'signup_referral' OR u.created_at > now() - interval '30 days')
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                        WHERE a.user_id = u.id AND a.inviter_id = p.id AND a.status = 'blocked')
    ON CONFLICT (referee_id) DO NOTHING;
  END IF;
  IF EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = p_user_id AND r.status = 'pending')
     AND smarter_private.referral_waiting_on(p_user_id) IS NULL THEN
    PERFORM public.fn_settle_signup_referral(p_user_id);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral settlement for % failed: % (%)', p_user_id, SQLERRM, SQLSTATE;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.referral_settle_if_waiting(uuid) FROM PUBLIC, anon, authenticated;

-- The accounts already in that state, through the same door.
DO $record$
DECLARE
  v_ids uuid[];
  v_id uuid;
  v_done integer;
  v_credits integer;
BEGIN
  SELECT COALESCE(array_agg(u.id ORDER BY u.id), '{}') INTO v_ids
    FROM auth.users u
   WHERE u.raw_app_meta_data ? 'signup_referral'
     AND NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = u.id)
     AND smarter_private.signup_record_referrer(u.id) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                      WHERE a.user_id = u.id AND a.status = 'blocked'
                        AND a.inviter_id = smarter_private.signup_record_referrer(u.id));
  IF cardinality(v_ids) > 25 THEN
    RAISE EXCEPTION '% unrecorded referrals; six were read when this was written', cardinality(v_ids);
  END IF;
  FOREACH v_id IN ARRAY v_ids LOOP
    PERFORM smarter_private.referral_settle_if_waiting(v_id);
    IF NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = v_id
                      AND r.referrer_id = smarter_private.signup_record_referrer(v_id)) THEN
      RAISE EXCEPTION 'the referral of % was not recorded', v_id;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_done FROM public.referrals r WHERE r.referee_id = ANY (v_ids) AND r.status = 'completed';
  SELECT count(*) INTO v_credits FROM public.diamond_transactions t
   WHERE t.created_at = now() AND t.transaction_type IN ('referral_qualified', 'referral_referee')
     AND (t.metadata ->> 'referee_id' = ANY (v_ids::text[]) OR t.user_id = ANY (v_ids));
  IF v_credits <> 2 * v_done THEN
    RAISE EXCEPTION '% referrals completed but % credits written', v_done, v_credits;
  END IF;
  RAISE NOTICE 'unrecorded referrals: % recorded, % paid', cardinality(v_ids), v_done;
END $record$;

-- @probe-for: smarter_private.referral_settle_if_waiting
DO $probe$
DECLARE v_nobody uuid := gen_random_uuid(); v_rows bigint; v_credits bigint;
BEGIN
  SELECT count(*) INTO v_rows FROM public.referrals;
  SELECT count(*) INTO v_credits FROM public.diamond_transactions t WHERE t.created_at = now();
  PERFORM smarter_private.referral_settle_if_waiting(v_nobody);
  PERFORM smarter_private.referral_settle_if_waiting(r.referee_id)
     FROM (SELECT referee_id FROM public.referrals WHERE status = 'completed' LIMIT 1) r;
  IF v_rows <> (SELECT count(*) FROM public.referrals)
     OR v_credits <> (SELECT count(*) FROM public.diamond_transactions t WHERE t.created_at = now()) THEN
    RAISE EXCEPTION 'an unknown or settled player was recorded or credited';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
