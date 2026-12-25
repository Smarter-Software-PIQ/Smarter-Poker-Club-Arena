-- Read from production 2026-12-22, prosrc md5 8015f6cb788e809977451e5e7326c1da.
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

  SELECT count(*) INTO v_referrals
    FROM public.referral_redemptions
   WHERE referrer_id = v_caller;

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
