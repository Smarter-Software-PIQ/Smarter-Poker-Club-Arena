-- Paid VIP and verified phone have independent, serialized 25-chip postings.
-- Extend signup eligibility through Feb 28 Central. Retain original signed-up-at
-- floor, ticket exclusions, fund, lock order, review, freeze and reversal rules.
-- @replaces-md5: public.fn_bankroll_challenge_my_status()=5b1d4603bb5e96daaa9fec8398e76e8f
-- @replaces-md5: public.fn_ca_kingfish_signup_bonus_on_event()=26207fc920ab8b55f106eda783ec4da5
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=bfd5697db6202561a1851c2fb42f1118
-- @replaces-md5: public.fn_ca_signup_bonus_on_member()=f38d8c4f8a65a7af7a38c4fd15ece06d
-- @replaces-md5: public.fn_club_growth_overview(uuid)=46457c3550698f489dad1b766a5bafba
-- @replaces-md5: public.fn_sp_vip_signup_promo_claim_chips(uuid)=ba2c1d74c35fd1f18a26ed81ab6ff2ef
-- @replaces-md5: public.fn_tell_owners_about_owed_signup_chips(timestamp with time zone)=eadb85161273c325142d79a143c58f62
-- @replaces-md5: smarter_private.december_signup_chips_unclaimed(uuid)=0228836b89890b5070f2457fd769dc42
-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=12044879d4b3182a7213268b4392aa8a
-- @replaces-md5: smarter_private.signup_promo_summary(uuid)=9fc7676e96fcfb333912453048d85004
-- @replaces-md5: smarter_private.is_december_free_signup(uuid)=0c59fe684dd51b3a9a377d8f78d822a8
-- @live-proof: position('VIP_INDEPENDENT_20261228' in pg_get_functiondef('public.fn_sp_vip_signup_promo_claim_chips(uuid)'::regprocedure)) > 0 AND position('2027-03-01 06:00:00+00' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
-- @probe-exempt: public.fn_ca_signup_bonus_on_member Trigger only. Checked by pin and ACL readback.
-- @probe-exempt: public.fn_ca_kingfish_signup_bonus_on_event Trigger only. Checked by pin and ACL readback.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';
DO $extend$
DECLARE r record; body text; prior_acl aclitem[];
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_bankroll_challenge_my_status()', '5b1d4603bb5e96daaa9fec8398e76e8f'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', '26207fc920ab8b55f106eda783ec4da5'),
    ('public.fn_ca_signup_bonus(uuid)', 'bfd5697db6202561a1851c2fb42f1118'),
    ('public.fn_ca_signup_bonus_on_member()', 'f38d8c4f8a65a7af7a38c4fd15ece06d'),
    ('public.fn_club_growth_overview(uuid)', '46457c3550698f489dad1b766a5bafba'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'ba2c1d74c35fd1f18a26ed81ab6ff2ef'),
    ('public.fn_tell_owners_about_owed_signup_chips(timestamp with time zone)', 'eadb85161273c325142d79a143c58f62'),
    ('smarter_private.december_signup_chips_unclaimed(uuid)', '0228836b89890b5070f2457fd769dc42'),
    ('smarter_private.owed_signup_chips(uuid)', '12044879d4b3182a7213268b4392aa8a'),
    ('smarter_private.signup_promo_summary(uuid)', '9fc7676e96fcfb333912453048d85004'),
    ('smarter_private.is_december_free_signup(uuid)', '0c59fe684dd51b3a9a377d8f78d822a8')
  ) AS reviewed(signature, pin) LOOP
    SELECT pg_get_functiondef(oid), proacl INTO STRICT body, prior_acl
      FROM pg_proc WHERE oid = r.signature::regprocedure;
    IF md5(body) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'welcome pre-image drift on %', r.signature;
    END IF;
    body := replace(body, '2027-01-01 06:00:00+00', '2027-03-01 06:00:00+00');
    IF r.signature = 'public.fn_ca_signup_bonus(uuid)' THEN
      -- A paid player can use the existing admission logic to establish the
      -- wallet. Retain the phone requirement for the free posting below.
      body := replace(body, 'IF v_profile.phone_verified IS DISTINCT FROM true THEN',
        $entry$IF v_profile.phone_verified IS DISTINCT FROM true AND NOT
          (smarter_private.vip_signup_promo_qualified(p_user_id)
           AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz) THEN$entry$);
      body := replace(body, '  -- DECEMBER_FREE_SIGNUP_CHIPS_20261223',
        $gate$  IF LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
     AND LEAST(v_profile.created_at, v_auth_created) < '2027-03-01 06:00:00+00'::timestamptz THEN
    IF v_profile.phone_verified IS DISTINCT FROM true THEN
      RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
    END IF;
    IF NOT smarter_private.is_december_free_signup(p_user_id) THEN
      RETURN jsonb_build_object('success', false, 'status', 'ticket_reserved', 'amount', 0);
    END IF;
  END IF;
  -- DECEMBER_FREE_SIGNUP_CHIPS_20261223$gate$);
      IF position('ticket_reserved' in body) = 0 THEN RAISE EXCEPTION 'free gate missing'; END IF;
    ELSIF r.signature = 'public.fn_sp_vip_signup_promo_claim_chips(uuid)' THEN
      body := replace(body, 'IF v_in_december AND NOT v_had_free_25 AND v_profile.phone_verified IS TRUE THEN',
        'IF v_in_december AND NOT v_had_free_25 AND smarter_private.is_december_free_signup(p_user_id) THEN');
      body := replace(body, $old$      IF v_profile.phone_verified IS DISTINCT FROM true THEN
        v_chips := jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
      ELSIF public.fn_platform_frozen()$old$,
      $new$      -- VIP_INDEPENDENT_20261228: phone is required only for the separate free bonus.
      IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
      ELSIF public.fn_platform_frozen()$new$);
      IF position('VIP_INDEPENDENT_20261228' in body) = 0 THEN RAISE EXCEPTION 'paid gate missing'; END IF;
    ELSIF r.signature = 'public.fn_ca_signup_bonus_on_member()' THEN
      -- When payment precedes club admission, use the same locked claim on join.
      body := replace(body, 'AND p.phone_verified IS TRUE', $cond$AND (p.phone_verified IS TRUE OR EXISTS (
                         SELECT 1 FROM public.vip_signup_promo_awards paid
                         WHERE paid.user_id = NEW.user_id AND paid.amount_paid_cents = 100
                         AND paid.reversed_at IS NULL AND paid.chips_status = 'waiting_for_club_join'))$cond$);
      body := replace(body, 'PERFORM public.fn_ca_signup_bonus(NEW.user_id);',
      $join$PERFORM public.fn_ca_signup_bonus(NEW.user_id);
    IF EXISTS (SELECT 1 FROM public.vip_signup_promo_awards paid
      WHERE paid.user_id = NEW.user_id AND paid.reversed_at IS NULL AND paid.amount_paid_cents = 100
      AND paid.chips_status = 'waiting_for_club_join') THEN
      PERFORM public.fn_sp_vip_signup_promo_claim_chips(NEW.user_id);
    END IF;$join$);
    END IF;
    EXECUTE body;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = r.signature::regprocedure
      AND proacl IS NOT DISTINCT FROM prior_acl AND pg_get_functiondef(oid) = body
      AND position('2027-03-01 06:00:00+00' in body) > 0) THEN
      RAISE EXCEPTION 'welcome body or ACL mismatch on %', r.signature;
    END IF;
  END LOOP;
END $extend$;

-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
-- Reconcile paid receipts affected since the new terms took effect. Never
-- manufacture a posting, reset a receipt or replay a previously granted award.
DO $settle$
DECLARE a record; result jsonb;
BEGIN
  IF public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid)->>'status' IS DISTINCT FROM 'vip_signup_required' THEN
    RAISE EXCEPTION 'missing paid signup guard';
  END IF;
  FOR a IN SELECT v.user_id FROM public.vip_signup_promo_awards v
    WHERE v.amount_paid_cents = 100 AND v.reversed_at IS NULL AND v.diamonds_status = 'granted'
      AND v.chips_status = 'phone_not_verified' AND v.paid_at >= '2026-12-28 06:00:00+00'
      AND smarter_private.is_december_free_signup(v.user_id)
      AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l WHERE l.to_entity_id = v.user_id
        AND l.to_type = 'player_wallet' AND l.amount = 25 AND l.status = 'posted')
    ORDER BY v.user_id
  LOOP
    result := public.fn_sp_vip_signup_promo_claim_chips(a.user_id);
    IF coalesce(result->>'status','unknown') NOT IN ('granted','already_granted','waiting_for_club_join','review_denied','chip_dumping_disqualified','ineligible_account') THEN
      RAISE EXCEPTION 'paid VIP settlement unresolved: %', result->>'status';
    END IF;
  END LOOP;
END $settle$;
COMMIT;
