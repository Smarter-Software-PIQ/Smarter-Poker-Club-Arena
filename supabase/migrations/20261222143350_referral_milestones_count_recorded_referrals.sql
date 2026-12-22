-- REFERRAL MILESTONES COUNT THE REFERRALS ON RECORD (2026-12-22).
--
-- The profile Referral panel promises 250, 500, 1,500 and 5,000 diamonds at 5,
-- 10, 25 and 50 referrals. fn_claim_referral_milestone counted
-- public.referral_redemptions, which only the retired random-code path writes
-- and which has never held a row. So the claim answered "milestone not reached"
-- to everybody. Read from production: 230 completed referrals, eight players
-- past a milestone, zero claims ever paid.
--
-- The count now reads completed rows in public.referrals whose referred
-- account exists with a confirmed email. Amounts, the live
-- session check, one claim per player per milestone, and the idempotent diamond
-- credit are unchanged. This file pays nobody: each player's own panel makes
-- the claim, through the same door, the next time it opens.
--
-- @live-proof: SELECT pg_get_functiondef('public.fn_claim_referral_milestone(integer)'::regprocedure) LIKE '%public.referrals%'
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_claim_referral_milestone(integer)'::regprocedure)
     IS DISTINCT FROM '8015f6cb788e809977451e5e7326c1da' THEN
    RAISE EXCEPTION 'fn_claim_referral_milestone changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_claim_referral_milestone(p_milestone integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller    uuid := (SELECT auth.uid());
  v_reward    integer;
  v_referrals integer;
  v_credit    jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication required');
  END IF;

  -- THE PRICING LINE. Diamonds, not chips. These four numbers are Dan's to
  -- set; everything around them is the mechanism.
  v_reward := CASE p_milestone
    WHEN 5  THEN 250
    WHEN 10 THEN 500
    WHEN 25 THEN 1500
    WHEN 50 THEN 5000
    ELSE NULL END;

  IF v_reward IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'unknown milestone');
  END IF;

  -- public.referrals is where every referral is recorded. completed means both
  -- sides' rewards were paid; one row per new player (referee_id is unique).
  -- A signed-in account may insert its own referral row, so a row counts only
  -- when the referred account exists with a confirmed email.
  SELECT count(*) INTO v_referrals
    FROM public.referrals r
   WHERE r.referrer_id = v_caller
     AND r.status = 'completed'
     AND EXISTS (SELECT 1 FROM auth.users u
                  WHERE u.id = r.referee_id AND u.email_confirmed_at IS NOT NULL);

  IF v_referrals < p_milestone THEN
    RETURN jsonb_build_object('success', false, 'error', 'milestone not reached',
                              'referrals', v_referrals);
  END IF;

  BEGIN
    INSERT INTO public.referral_milestone_claims (user_id, milestone, diamonds_awarded)
    VALUES (v_caller, p_milestone, v_reward);
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'milestone already claimed');
  END;

  v_credit := public.add_diamonds_to_balance(
    v_caller,
    v_reward,
    'referral_milestone',
    'Referral milestone: ' || p_milestone || ' referrals',
    'referral_milestone:' || v_caller::text || ':' || p_milestone::text
  );

  IF COALESCE((v_credit->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'referral milestone % could not be credited: %',
      p_milestone, COALESCE(v_credit->>'error', 'unknown');
  END IF;

  RETURN jsonb_build_object('success', true, 'awarded', v_reward, 'currency', 'diamonds');
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_claim_referral_milestone(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_claim_referral_milestone(integer) TO authenticated, service_role;

-- Runs the changed count for an account that does not exist: it must answer
-- zero referrals and pay nothing. Always undone.
-- @probe-for: public.fn_claim_referral_milestone
DO $probe$
DECLARE v_answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'service_role')::text, true);
  v_answer := public.fn_claim_referral_milestone(5);
  IF v_answer ->> 'error' IS DISTINCT FROM 'milestone not reached'
     OR (v_answer ->> 'referrals')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'an unknown account was answered: %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
