-- ═══════════════════════════════════════════════════════════════════════
-- 20261218143127_beating_a_horse_never_costs_a_paid_vip_reward.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (VIP paid rewards follow-up, 2026-12-18)
-- AFFECTS:      functions smarter_private.bankroll_challenge_has_chip_dumping(uuid),
--               public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz),
--               smarter_private.vip_signup_promo_note_chips(uuid,jsonb);
--               rows: two ca_bankroll_challenge_entries ended in error.
--               No table, column, index or trigger change. No chips move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-17): "fix this so it never happens to anyone ever
--   again" and "make sure all other accounts get the chips automatically in the
--   future". 2026-12-18: every open decision in this work is the agent's to make.
--
-- WHAT WAS WRONG: the chip-dumping check counted rows whose other player is a
--   horse. The scanner files a CHIP_DUMP row when a pair's pots run one way, and
--   promo integrity files a case when promo chips are lost to another seat; both
--   happen in ordinary play against horses. Measured 2026-12-18 14:15 UTC: 63 of
--   272 real players were disqualified. They would have paid for VIP and been
--   refused the 25 signup chips and the 20 renewal chips. Two players' Bankroll
--   Challenges were ended as chip dumping on horse evidence alone.
--   Separately a refused renewal payout raised no alert at all.
--
-- THE RULE NOW:
--   1. Only evidence between two people counts as chip dumping. Person-to-person
--      rows, anti_cheat_flags and an owner disqualification still refuse. The
--      scanner keeps filing every row for review; only the punishment changed.
--   2. A paid renewal whose 20 chips did not land raises one critical
--      financial_alerts row (source vip_renewal_promo_chips).
--   3. Both paid-reward alerts close themselves when the chips land.
--      The signup alert skips a payer who still has to verify a phone or join a club.
--   4. john745 (0.50 chips left, nothing moved since) is back in his challenge.
--      Y134 had since lost his last chips at a table, so his entry says 'busted'.
--
-- @live-proof: position('A_HORSE_IS_NO_ACCOMPLICE_20261218' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) > 0 AND position('PAID_RENEWAL_CHIPS_ALERT_20261218' IN pg_get_functiondef('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)'::regprocedure)) > 0 AND position('PAID_SIGNUP_CHIPS_ALERT_CLOSES_20261218' IN pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure)) > 0
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): restore the bodies pinned in the
--   pre-flight from 20261206184148, 20261214191500 and 20261218024339.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. PRE-FLIGHT: the installed bodies are exactly the ones this file edits.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM '15a6bac20b3d4069e19223cf043744b0' THEN
    RAISE EXCEPTION 'pre-flight failed: bankroll_challenge_has_chip_dumping changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)'::regprocedure))
     IS DISTINCT FROM 'b08d001eaa9f9dc1ca2c80993c465a0a' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_sp_vip_renewal_promo_award changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure))
     IS DISTINCT FROM '179165d2d2c90653b84a6ee2d5180f8e' THEN
    RAISE EXCEPTION 'pre-flight failed: 20261218024339 is not installed';
  END IF;
END
$precheck$;

-- 2. ONLY EVIDENCE BETWEEN TWO PEOPLE IS CHIP DUMPING.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $dumping$
  SELECT
    -- Previously disqualified for chip dumping in the Bankroll Challenge itself
    EXISTS (
      SELECT 1 FROM public.ca_bankroll_challenge_entries e
       WHERE e.user_id = p_user
         AND e.status = 'ended'
         AND e.ended_reason = 'chip_dumping'
    )
    -- Caught dumping or receiving dumped chips in collusion_tracking (player_a OR player_b)
    OR EXISTS (
      SELECT 1 FROM public.collusion_tracking ct
       WHERE (ct.player_a = p_user OR ct.player_b = p_user)
         AND ct.pattern_type = 'CHIP_DUMP'
         AND COALESCE(ct.status, 'open') IN ('open', 'reviewed', 'actioned')
         -- A_HORSE_IS_NO_ACCOMPLICE_20261218: a horse is a house player. Beating one,
         -- or losing to one, is poker, not chip dumping between two people.
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN ct.player_a = p_user THEN ct.player_b ELSE ct.player_a END
              AND o.is_horse
         )
    )
    -- Caught chip dumping via anti_cheat_flags (open, reviewed, or actioned; not dismissed)
    OR EXISTS (
      SELECT 1 FROM public.anti_cheat_flags f
       WHERE f.player_id = p_user
         AND lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')
         AND COALESCE(f.status, 'open') <> 'dismissed'
    )
    -- Caught dumping (source_user_id) or receiving dumped chips (recipient_id)
    -- in an unreleased promo integrity case
    OR EXISTS (
      SELECT 1 FROM public.ca_promo_integrity_cases c
       WHERE (c.source_user_id = p_user OR c.recipient_id = p_user)
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_integrity_releases r
            WHERE r.case_id = c.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN c.source_user_id = p_user THEN c.recipient_id ELSE c.source_user_id END
              AND o.is_horse
         )
    )
$dumping$;

-- 3. A PAID RENEWAL THAT GETS NO CHIPS RAISES A CRITICAL FINANCIAL ALERT.
CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_amount constant numeric := 20;
  v_row public.vip_renewal_promo_awards%ROWTYPE;
  v_club uuid;
  v_club_name text;
  v_payment jsonb;
  v_err text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_renewal_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_amount_paid_cents, 0) <= 0
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-renewal-chips:' || p_stripe_invoice_id, 0));

  INSERT INTO public.vip_renewal_promo_awards
    (stripe_invoice_id, user_id, stripe_subscription_id, amount_paid_cents, paid_at, op_id)
  VALUES (p_stripe_invoice_id, p_user_id, p_stripe_subscription_id, p_amount_paid_cents, p_paid_at,
          md5('vip-renewal-chips:' || p_stripe_invoice_id)::uuid)
  ON CONFLICT (stripe_invoice_id) DO NOTHING;

  SELECT * INTO v_row FROM public.vip_renewal_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id FOR UPDATE;
  IF v_row.user_id <> p_user_id OR v_row.stripe_subscription_id <> p_stripe_subscription_id THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_owner_mismatch');
  END IF;
  IF v_row.status = 'awarded' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_awarded', 'amount', v_row.chips,
                              'transaction_id', v_row.transaction_id);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    v_err := 'frozen';
  ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    v_err := 'chip_dumping_disqualified';
  END IF;

  IF v_err IS NULL THEN
    -- The player's own Midway Union club, most recent active membership first.
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
    IF v_club IS NULL THEN
      v_err := 'no_union_club';
    END IF;
  END IF;

  IF v_err IS NULL THEN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('VIP Renewal - 20 promo chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_row.op_id);
      IF NOT COALESCE((v_payment ->> 'success')::boolean, false) THEN
        v_err := 'disburse_refused: ' || COALESCE(v_payment ->> 'error', 'unknown');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      v_err := 'disburse_error: ' || v_err;
    END;
  END IF;

  IF v_err IS NOT NULL THEN
    UPDATE public.vip_renewal_promo_awards
       SET status = CASE WHEN v_err IN ('frozen', 'chip_dumping_disqualified', 'no_union_club')
                         THEN v_err ELSE 'failed' END,
           club_id = v_club, last_error = v_err, updated_at = clock_timestamp()
     WHERE stripe_invoice_id = p_stripe_invoice_id;
    -- PAID_RENEWAL_CHIPS_ALERT_20261218: a paid renewal whose chips did not land is a
    -- critical alert (one open per invoice), never a silent row. 'frozen' is an engine
    -- break: the webhook answers Stripe with an error and Stripe sends it again.
    IF v_err <> 'frozen' AND NOT EXISTS (
      SELECT 1 FROM public.financial_alerts f
       WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES ('critical', 'vip_renewal_promo_chips',
              'A player paid a VIP renewal and their 20 promo chips were not paid.',
              jsonb_build_object('user_id', p_user_id, 'stripe_invoice_id', p_stripe_invoice_id, 'status', v_err));
    END IF;
    RETURN jsonb_build_object('success', false, 'status', v_err, 'amount', 0);
  END IF;

  UPDATE public.vip_renewal_promo_awards
     SET status = 'awarded', club_id = v_club,
         transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
         awarded_at = clock_timestamp(), last_error = NULL, updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id;
  UPDATE public.financial_alerts f
     SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 20 promo chips were paid.'
   WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
     AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'vip_renewal_chips',
      format('20 VIP Promo Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Thanks For Renewing VIP. 20 Promo Chips From The Midway Union Are Ready In %s.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name,
                         'op_id', v_row.op_id, 'stripe_invoice_id', p_stripe_invoice_id));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_awarded' ELSE 'awarded' END,
    'amount', v_amount, 'club_id', v_club, 'club', v_club_name,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid, 'op_id', v_row.op_id);
END;
$$;

-- 4. THE SIGNUP ALERT CLOSES ITSELF WHEN THE CHIPS LAND.
CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  UPDATE public.vip_signup_promo_awards a
     SET chips_status = CASE WHEN COALESCE((p_result ->> 'success')::boolean, false)
                             THEN 'granted'
                             ELSE COALESCE(NULLIF(p_result ->> 'status', ''), 'refused') END,
         chips_detail = p_result,
         updated_at = clock_timestamp()
   WHERE a.user_id = p_user_id
     AND a.chips_status <> 'granted';
  -- PAID_SIGNUP_CHIPS_ALERT_CLOSES_20261218: the alert closes itself once the chips land.
  IF COALESCE((p_result ->> 'success')::boolean, false) THEN
    UPDATE public.financial_alerts f
       SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 25 promo chips were paid.'
     WHERE f.source = 'vip_signup_promo_chips' AND NOT f.resolved
       AND f.context ->> 'user_id' = p_user_id::text;
  END IF;
  -- PAID_SIGNUP_CHIPS_ALERT_20261217: a paid signup whose chips did not land is a
  -- critical financial alert (one open alert per player), never a silent row.
  IF NOT COALESCE((p_result ->> 'success')::boolean, false)
     -- Not failures: an engine break (Stripe sends the event again), a step the player
     -- is already asked to take, and the owner's own denial.
     AND COALESCE(p_result ->> 'status', '') NOT IN
         ('frozen', 'phone_not_verified', 'waiting_for_club_join', 'review_denied')
     AND EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
                  WHERE a.user_id = p_user_id AND a.chips_status <> 'granted')
     AND NOT EXISTS (SELECT 1 FROM public.financial_alerts f
                      WHERE f.source = 'vip_signup_promo_chips' AND NOT f.resolved
                        AND f.context ->> 'user_id' = p_user_id::text) THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'vip_signup_promo_chips',
            'A player paid the 1 USD VIP signup and their 25 promo chips were not paid.',
            jsonb_build_object('user_id', p_user_id, 'result', p_result));
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.vip_signup_promo_note_chips(uuid,jsonb) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.bankroll_challenge_has_chip_dumping
-- @probe-for: public.fn_sp_vip_renewal_promo_award
-- @probe-for: smarter_private.vip_signup_promo_note_chips
DO $probe$
BEGIN
  PERFORM smarter_private.bankroll_challenge_has_chip_dumping(gen_random_uuid());
  PERFORM public.fn_sp_vip_renewal_promo_award(gen_random_uuid(), 'bad', 'bad', 0, now());
  PERFORM smarter_private.vip_signup_promo_note_chips(gen_random_uuid(), '{"success": true, "status": "probe"}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. THE TWO CHALLENGES ENDED ON HORSE EVIDENCE ALONE. Each entry must still be in
--    the state that was read, and no other evidence may stand against the player.
--    A schema-only copy has neither row.
UPDATE public.ca_bankroll_challenge_entries e
   SET status = 'active', ended_reason = NULL, ended_detail = NULL, ended_at = NULL
 WHERE e.user_id = '9fa9b0f1-74b9-4267-bf84-83dabe2fcb2f'
   AND e.status = 'ended' AND e.ended_reason = 'chip_dumping' AND e.ended_detail = 'chip_dumping_detected'
   AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                    WHERE l.to_entity_id = e.user_id AND l.to_type IN ('player_wallet', 'promo_wallet')
                      AND l.created_at > e.ended_at);
UPDATE public.ca_bankroll_challenge_entries e
   SET ended_reason = 'busted', ended_detail = 'corrected 2026-12-18: was chip_dumping on horse evidence'
 WHERE e.user_id = '076c313d-10bb-46e3-a58c-7dec4d0f947a'
   AND e.status = 'ended' AND e.ended_reason = 'chip_dumping' AND e.ended_detail = 'chip_dumping_detected_on_status';

-- 6. POST-APPLY.
DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM '6f3eeaa1874a4ceb98c8db0b0d156e58' THEN
    RAISE EXCEPTION 'post-image mismatch: bankroll_challenge_has_chip_dumping';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)'::regprocedure))
     IS DISTINCT FROM 'd7be97f7db91926a158c5d641621b2ce' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_sp_vip_renewal_promo_award';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure))
     IS DISTINCT FROM '41bd681dd4b54eca8d589d048cbb2dcf' THEN
    RAISE EXCEPTION 'post-image mismatch: vip_signup_promo_note_chips';
  END IF;
  IF position('A_HORSE_IS_NO_ACCOMPLICE_20261218' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) = 0
     OR position('PAID_RENEWAL_CHIPS_ALERT_20261218' IN pg_get_functiondef('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)'::regprocedure)) = 0
     OR position('PAID_SIGNUP_CHIPS_ALERT_CLOSES_20261218' IN pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: a paid-reward body is not installed';
  END IF;
END
$postcheck$;

COMMIT;
