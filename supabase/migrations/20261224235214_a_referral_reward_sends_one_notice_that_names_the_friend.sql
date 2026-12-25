-- 20261224235214_a_referral_reward_sends_one_notice_that_names_the_friend.sql
--
-- WHAT WAS WRONG (proved on the installed functions by section 7c of
-- tests/sql/promo-engine.sql): an inviter paid for a referral was told twice.
-- midway_referral_pay (20261222012853) wrote "10 Chips Added For Your Referral",
-- and the play-through grant the same transfer records wrote "Promo Chips
-- Received", which did not say what the chips were for. Two alerts, one payment.
--
-- NOW: one notice. The payer names the referral in app.promo_campaign_title
-- before its transfer, the way promo_campaign_pay does (20261224201802), so the
-- grant's own notice reads "You Got 10 Free Chips From Your Referral Of <friend>"
-- followed by the exact fees, from promo_rule_words. It reads
-- app.promo_campaign_told back and writes its own notice only when the grant
-- wrote none: play-through turned off, or an account the grant notice does not
-- write to (a horse), which is told exactly what it was told before.
--
-- MONEY: unchanged. The verdict, locks, limits, transfer and receipts are the
-- installed ones. A friend's name that cannot be read, or a notice that cannot
-- be written, never decides whether the chips move. Installing this pays nobody
-- and notifies nobody, and notices already sent are left as they are.
--
-- NEEDS 20261224201802 (it sets app.promo_campaign_told): refused without it.
-- LOCKS: none on a table. ROLLBACK (a new migration): the body in 20261222012853.
--
-- @replaces-md5: smarter_private.midway_referral_pay(uuid)=fc5df36883087428920d4cf5d2e46546
-- @live-proof: position('app.promo_campaign_told' IN pg_get_functiondef('smarter_private.midway_referral_pay(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated','smarter_private.midway_referral_pay(uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $needs$
BEGIN
  IF position('app.promo_campaign_told' IN pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'The Grant Notice Does Not Say It Was Sent: Install 20261224201802 First';
  END IF;
END
$needs$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_pay(p_attribution_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '1s'
AS $fn$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v record;
  v_amount numeric;
  v_closed text;
  v_op uuid := gen_random_uuid();
  v_payment jsonb;
  v_multiplier numeric;
  v_friend text;
  v_told boolean;
  v_role text := current_setting('request.jwt.claim.role', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  -- One referral payment at a time, on the wallet row every Midway promo
  -- payment already locks first (a separate lock deadlocked with the signup
  -- bonus paid by the same phone verification). The budget, limits and receipts
  -- are read after it. NOWAIT: this can run inside a friend's verification,
  -- which must never wait on a wallet; the caller retries within its deadline.
  PERFORM 1 FROM public.union_wallets w WHERE w.union_id = v_union FOR UPDATE NOWAIT;
  SELECT * INTO v FROM smarter_private.midway_referral_verdict(p_attribution_id);
  IF NOT FOUND THEN RETURN 'not_counted'; END IF;
  IF v.state = 'paid' THEN RETURN 'already_paid'; END IF;
  IF v.state <> 'earned' THEN RETURN v.state; END IF;
  -- Every row the disbursement would wait on, taken here without waiting: its
  -- own 5s lock_timeout replaces this function's, so it must find them held.
  PERFORM 1 FROM public.clubs c WHERE c.id = v.club_id FOR KEY SHARE NOWAIT;
  -- The settings cannot change between the limit check and the amount.
  PERFORM 1 FROM smarter_private.midway_referral_campaign c WHERE c.singleton FOR SHARE NOWAIT;
  PERFORM 1 FROM public.club_members cm
   WHERE cm.club_id = v.club_id AND cm.user_id = v.inviter_id FOR UPDATE NOWAIT;
  v_closed := smarter_private.midway_referral_closed(v.inviter_id);
  IF v_closed IS NOT NULL THEN RETURN v_closed; END IF;
  IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN
    RETURN 'frozen';
  END IF;
  SELECT c.amount INTO STRICT v_amount FROM smarter_private.midway_referral_campaign c WHERE c.singleton;

  -- Who the chips are for, in the words of the one notice below. A name that
  -- cannot be read never decides whether the chips move.
  BEGIN
    v_friend := NULLIF(public.fn_player_display_name(v.referee_id), '');
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'referral friend name for % failed: %', p_attribution_id, SQLERRM;
  END;

  -- Service context for this fixed internal transfer only. An exception rolls
  -- the settings back with everything else.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- The play-through grant this transfer writes sends the notice, naming this
  -- referral, and says here that it did (fn_ca_promo_emit_notice).
  PERFORM set_config('app.promo_campaign_title', 'Your Referral' || COALESCE(' Of ' || v_friend, ''), true);
  PERFORM set_config('app.promo_campaign_told', '', true);
  v_payment := public.fn_promo_disburse('union', v_union, 'player', v.inviter_id, v_amount,
    'Midway Verified Club Referral', v.club_id, v_op);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  v_told := COALESCE(current_setting('app.promo_campaign_told', true), '') <> '';
  PERFORM set_config('app.promo_campaign_title', '', true);
  PERFORM set_config('app.promo_campaign_told', '', true);
  IF NOT COALESCE((v_payment ->> 'success')::boolean, false)
     OR COALESCE((v_payment ->> 'replayed')::boolean, true)
     OR (v_payment ->> 'amount')::numeric IS DISTINCT FROM v_amount
     OR (v_payment ->> 'op_id')::uuid IS DISTINCT FROM v_op THEN
    RAISE EXCEPTION 'Referral Credit Unavailable' USING DETAIL = COALESCE(v_payment ->> 'error', 'unconfirmed');
  END IF;
  INSERT INTO smarter_private.midway_referral_receipts
    (referee_id, attribution_id, inviter_id, club_id, phone_hash, op_id, transaction_id, amount)
    VALUES (v.referee_id, p_attribution_id, v.inviter_id, v.club_id, v.phone_hash, v_op,
            (v_payment ->> 'transaction_id')::uuid, v_amount);
  INSERT INTO smarter_private.midway_referral_devices(device_hash, referee_id)
    SELECT unnest(v.devices), v.referee_id;

  -- ONE NOTICE PER REFERRAL. This one is only for a payment whose grant wrote
  -- none. The notice never decides whether the chips move.
  IF v_told THEN RETURN 'paid'; END IF;
  BEGIN
    SELECT s.multiplier INTO v_multiplier FROM public.ca_promo_play_through_settings s WHERE s.id;
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    VALUES (v.inviter_id, 'bonus',
      trim_scale(v_amount)::text || ' Chips Added For Your Referral',
      COALESCE(v_friend, 'Your Friend') || ' Signed Up And Verified. Your '
        || trim_scale(v_amount)::text || ' Promo Chips Are In Your Club Wallet'
        || CASE WHEN v_multiplier > 0 THEN ' With A ' || trim_scale(v_multiplier)::text || 'x Play Through.' ELSE '.' END,
      jsonb_build_object('source', 'midway_referral', 'club_id', v.club_id, 'referee_id', v.referee_id,
                         'amount', v_amount, 'op_id', v_op),
      '/hub/club-arena/clubs/' || v.club_id::text || '/promotions');
  EXCEPTION WHEN OTHERS THEN
    -- A passing conflict undoes the whole attempt, and the caller tries again.
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'referral reward notice for % failed: %', p_attribution_id, SQLERRM;
  END;
  RETURN 'paid';
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_pay(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.midway_referral_pay(uuid)'::regprocedure)) IS DISTINCT FROM '7a1b111539b28e35c1c07ae2552a3393' THEN
    RAISE EXCEPTION 'post-image mismatch: midway_referral_pay';
  END IF;
END
$postcheck$;

-- @probe-for: smarter_private.midway_referral_pay
DO $probe$
BEGIN
  IF smarter_private.midway_referral_pay(gen_random_uuid()) <> 'not_counted' THEN RAISE EXCEPTION 'An Unknown Referral Was Payable'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
