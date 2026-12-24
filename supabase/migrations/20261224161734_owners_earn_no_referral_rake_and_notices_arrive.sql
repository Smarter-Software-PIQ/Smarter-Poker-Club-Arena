-- 20261224161734_owners_earn_no_referral_rake_and_notices_arrive.sql
--
-- OWNERS EARN NO REFERRAL RAKE, AND REFERRAL NOTICES ARRIVE.
--
-- OWNER ORDER (Dan, 2026-12-24 10:12 America/Chicago): "he is the owner of that
-- club, owners don't get referral rake."
--
-- ROOT CAUSES
--   1. The 20% referral share asked whether a referrer was an agent and never
--      whether they owned the club. KingFish, the owner of Deep Stack Society,
--      carried 832,681.58 chips of held share on 478 of that club's own players.
--      None was ever paid. Nothing is repaid or clawed back here.
--   2. Every referral notice called fn_club_invite_notify. Since
--      20261202221439 that function drops every type except 'club_invite_joined',
--      so none of these was ever delivered while the notice table recorded each
--      as sent. They now call fn_raise_notification, the estate's real door.
--      Notices already recorded are not sent again.
--   3. The Monday payout turned each failure into a WARNING nobody reads and
--      returned success. It now raises one alert, and closes it on a clean run.
--
-- LOCKS: none on a table. MONEY: this migration moves none.
-- ROLLBACK: restore the eight prior bodies.
--
-- @replaces-md5: smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)=46785bd6a5744ecb74bed10eb0c4c370
-- @replaces-md5: smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)=5bc2fd0b5d9e525d1dacaf5388e1f59a
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=18fc8aacf31321ce56482946e1a7b177
-- @replaces-md5: smarter_private.settle_club_referral_rake_monday(uuid)=ffd93371bda5229e95d2b631511f4255
-- @replaces-md5: public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric)=0f519532e57a70fdaf407948d127c0c1
-- @replaces-md5: public.fn_nudge_club_referral_verification(uuid,uuid)=465b0088b9ba5f4298eaea9e8687e2ae
-- @replaces-md5: public.fn_club_referral_rake_summary(uuid)=c81c61db88abe79ed45a0c552382db68
-- @replaces-md5: public.fn_club_referral_owner_overview(uuid)=42b11fb8e502a252334ee9cbd23204ab
-- @probe-exempt: smarter_private.settle_club_referral_rake_monday Pays chips; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch Sends notices; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @probe-exempt: public.fn_set_club_referral_downline_rakeback Needs a signed in session; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @probe-exempt: public.fn_nudge_club_referral_verification Needs a signed in session; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @live-proof: position('OWNERS_EARN_NO_REFERRAL_RAKE_20261224' in pg_get_functiondef('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)'::regprocedure)) > 0
-- @live-proof: position('fn_club_invite_notify' in pg_get_functiondef('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)'::regprocedure)) = 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)', '46785bd6a5744ecb74bed10eb0c4c370'),
    ('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)', '5bc2fd0b5d9e525d1dacaf5388e1f59a'),
    ('smarter_private.notify_unverified_referrals_batch(integer,uuid)', '18fc8aacf31321ce56482946e1a7b177'),
    ('smarter_private.settle_club_referral_rake_monday(uuid)', 'ffd93371bda5229e95d2b631511f4255'),
    ('public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric)', '0f519532e57a70fdaf407948d127c0c1'),
    ('public.fn_nudge_club_referral_verification(uuid,uuid)', '465b0088b9ba5f4298eaea9e8687e2ae'),
    ('public.fn_club_referral_rake_summary(uuid)', 'c81c61db88abe79ed45a0c552382db68'),
    ('public.fn_club_referral_owner_overview(uuid)', '42b11fb8e502a252334ee9cbd23204ab')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'owners-earn-no-referral-rake-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

CREATE OR REPLACE FUNCTION smarter_private.settle_one_club_referrer_rake(p_club_id uuid, p_referrer_id uuid, p_mode text DEFAULT 'manual_claim'::text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club               record;
  v_referrer_member    record;
  v_ref_ver            record;
  v_fee_start          date := public.fn_ca_fee_counting_start();
  v_default_share_pct  numeric(5,2) := 0;
  v_referrer_name      text;
  v_row                record;
  v_plan               jsonb := '[]'::jsonb;
  v_item               jsonb;
  v_total_rake_all     numeric(18,2) := 0;
  v_total_earned_all   numeric(18,2) := 0;
  v_prev_claimed_all   numeric(18,2) := 0;
  v_remaining_cap      numeric(18,2) := 0;
  v_pending_unverified numeric(18,2) := 0;
  v_gross_to_settle    numeric(15,2) := 0;
  v_referrer_total     numeric(15,2) := 0;
  v_downline_total     numeric(15,2) := 0;
  v_alloc              numeric(15,2);
  v_dl_amt             numeric(15,2);
  v_up_amt             numeric(15,2);
  v_claim_id           uuid := gen_random_uuid();
  v_treasury_before    numeric(18,2);
  v_treasury_after     numeric(18,2);
  v_member_before      numeric(20,2);
  v_member_after       numeric(20,2);
  v_ref_ledger_id      uuid := NULL;
  v_ref_wallet_tx_id   uuid := NULL;
  v_dl_ledger_id       uuid := NULL;
  v_perf_by            uuid;
  v_desc               text;
  v_member_ids         uuid[];
  v_lock_uid           uuid;
BEGIN
  IF p_club_id IS NULL OR p_referrer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_args', 'error', 'Club ID and referrer ID are required.');
  END IF;

  IF p_mode NOT IN ('monday_auto', 'manual_claim', 'pre_promotion', 'split_reduction') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_mode', 'error', 'Invalid settlement mode.');
  END IF;

  -- Serialize per-(club, referrer) settlement.
  PERFORM pg_advisory_xact_lock(hashtext('club_referral_rake:' || p_club_id::text || ':' || p_referrer_id::text));

  -- Canonical lock order: clubs FIRST, then club_members sorted by user_id.
  SELECT id, name, owner_id, union_id, COALESCE(asset, 'chips') AS asset,
         round(COALESCE(chip_treasury, 0), 2) AS chip_treasury
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id
   FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224 (Dan): the owner of a club is the
  -- house. The house never pays itself a referral share of its own rake.
  IF v_club.owner_id = p_referrer_id THEN
    RETURN jsonb_build_object('success', false, 'code', 'owner_earns_no_referral_rake', 'error', 'Club owners do not earn referral rake in their own club.');
  END IF;

  IF v_club.asset = 'diamonds' THEN
    RETURN jsonb_build_object('success', false, 'code', 'diamond_club_not_eligible', 'error', 'Club referral rake claims apply to chip clubs only.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = p_referrer_id AND a.status = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'agent_earns_commission', 'error', 'Active club agents earn their agent commission rate instead of the 20% player referral share.');
  END IF;

  -- Verification gate: referrer must have BOTH email and phone verified.
  SELECT * INTO v_ref_ver FROM smarter_private.user_email_and_phone_verified(p_referrer_id);
  IF NOT COALESCE(v_ref_ver.fully_verified, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'referrer_unverified',
      'error', 'Verify both your email and phone number before receiving referral rakeback.',
      'phone_verified', COALESCE(v_ref_ver.phone_verified, false),
      'email_verified', COALESCE(v_ref_ver.email_verified, false)
    );
  END IF;

  SELECT COALESCE(default_share_pct, 0)
    INTO v_default_share_pct
    FROM public.club_referral_default_splits
   WHERE club_id = p_club_id AND referrer_id = p_referrer_id;

  v_default_share_pct := COALESCE(v_default_share_pct, 0);

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Your Referrer')
    INTO v_referrer_name
    FROM public.profiles p
   WHERE p.id = p_referrer_id;

  SELECT round(COALESCE(SUM(c.amount), 0), 2)
    INTO v_prev_claimed_all
    FROM public.club_referral_rake_claims c
   WHERE c.club_id = p_club_id AND c.referrer_id = p_referrer_id;

  -- Gather per-referee rake, prior payouts, effective split (per-player override or default preset),
  -- verification state, and anti-self-referral shared-phone check.
  FOR v_row IN
    WITH referred AS (
      SELECT cm.user_id, cm.status AS member_status
        FROM public.club_members cm
       WHERE cm.club_id = p_club_id
         AND cm.invited_by = p_referrer_id
         AND cm.user_id <> p_referrer_id
    ),
    cash_by_user AS (
      SELECT d.user_id, round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
        FROM public.ca_club_rake_daily_user d
        JOIN referred r ON r.user_id = d.user_id
       WHERE d.club_id = p_club_id AND d.day >= v_fee_start
       GROUP BY d.user_id
    ),
    tourn_by_user AS (
      SELECT s.player_id AS user_id, round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tournament_fees
        FROM public.accounting_tournament_fee_sources s
        JOIN referred r ON r.user_id = s.player_id
       WHERE s.club_id = p_club_id
       GROUP BY s.player_id
    ),
    paid_by_user AS (
      SELECT p.referee_id AS user_id, round(COALESCE(SUM(p.gross_20pct_amount), 0), 2) AS gross_paid
        FROM public.club_referral_rake_payouts p
       WHERE p.club_id = p_club_id AND p.referrer_id = p_referrer_id
       GROUP BY p.referee_id
    )
    SELECT
      r.user_id,
      r.member_status,
      round(COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0), 2) AS total_rake,
      round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * 0.20, 2) AS earned_20pct,
      COALESCE(pb.gross_paid, 0) AS already_paid,
      COALESCE(sp.rakeback_share_pct, v_default_share_pct) AS share_pct,
      v.phone_verified,
      v.email_verified,
      v.fully_verified,
      smarter_private.users_share_verified_phone(p_referrer_id, r.user_id) AS shared_phone
    FROM referred r
    LEFT JOIN cash_by_user c ON c.user_id = r.user_id
    LEFT JOIN tourn_by_user t ON t.user_id = r.user_id
    LEFT JOIN paid_by_user pb ON pb.user_id = r.user_id
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = p_referrer_id AND sp.referee_id = r.user_id
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(r.user_id) v
    ORDER BY r.user_id
  LOOP
    -- Anti-self-referral: never credit rakeback when upline and downline share a verified phone.
    IF v_row.shared_phone THEN
      CONTINUE;
    END IF;

    v_total_rake_all := round(v_total_rake_all + v_row.total_rake, 2);

    IF NOT v_row.phone_verified THEN
      PERFORM smarter_private.notify_upline_verification_status(
        p_club_id, p_referrer_id, v_row.user_id, 'phone_unverified', 'club_referral_rake'
      );
    ELSIF NOT v_row.email_verified THEN
      PERFORM smarter_private.notify_upline_verification_status(
        p_club_id, p_referrer_id, v_row.user_id, 'email_unverified', 'club_referral_rake'
      );
    END IF;

    v_alloc := GREATEST(0, round(v_row.earned_20pct - v_row.already_paid, 2));
    IF v_alloc <= 0 THEN
      CONTINUE;
    END IF;

    IF NOT v_row.fully_verified THEN
      v_pending_unverified := round(v_pending_unverified + v_alloc, 2);
      CONTINUE;
    END IF;

    v_plan := v_plan || jsonb_build_array(jsonb_build_object(
      'referee_id', v_row.user_id,
      'total_rake', v_row.total_rake,
      'gross_unsettled', v_alloc,
      'share_pct', CASE WHEN v_row.member_status IN ('active', 'approved', 'automatic') THEN v_row.share_pct ELSE 0 END
    ));
  END LOOP;

  v_total_earned_all := round(v_total_rake_all * 0.20, 2);
  v_remaining_cap := GREATEST(0, round(v_total_earned_all - v_prev_claimed_all, 2));

  IF v_remaining_cap <= 0 OR jsonb_array_length(v_plan) = 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', CASE WHEN v_pending_unverified > 0 THEN 'pending_downline_verification' ELSE 'nothing_to_claim' END,
      'error', CASE
        WHEN v_pending_unverified > 0 THEN 'Referred players must verify both email and phone before referral rakeback can be paid.'
        ELSE 'No verified referral rake available to settle yet.'
      END,
      'total_earned', v_total_earned_all,
      'total_claimed', v_prev_claimed_all,
      'pending_unverified_amount', v_pending_unverified,
      'claimable_amount', 0
    );
  END IF;

  DECLARE
    v_final_plan jsonb := '[]'::jsonb;
    v_budget     numeric(15,2) := v_remaining_cap;
  BEGIN
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
      EXIT WHEN v_budget <= 0;
      v_alloc := LEAST(v_budget, (v_item ->> 'gross_unsettled')::numeric(15,2));
      IF v_alloc <= 0 THEN CONTINUE; END IF;
      v_dl_amt := round(v_alloc * ((v_item ->> 'share_pct')::numeric / 100.0), 2);
      v_up_amt := round(v_alloc - v_dl_amt, 2);
      v_budget := round(v_budget - v_alloc, 2);
      v_gross_to_settle := round(v_gross_to_settle + v_alloc, 2);
      v_referrer_total := round(v_referrer_total + v_up_amt, 2);
      v_downline_total := round(v_downline_total + v_dl_amt, 2);
      v_final_plan := v_final_plan || jsonb_build_array(
        v_item || jsonb_build_object('gross', v_alloc, 'referrer_amt', v_up_amt, 'downline_amt', v_dl_amt)
      );
    END LOOP;
    v_plan := v_final_plan;
  END;

  IF v_gross_to_settle <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'nothing_to_claim', 'error', 'No verified referral rake available to settle yet.');
  END IF;

  v_treasury_before := v_club.chip_treasury;
  IF v_treasury_before < v_gross_to_settle THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'insufficient_club_treasury',
      'error', 'Club treasury does not have enough chips to fund this payout right now. Please try again later.',
      'claimable_amount', v_gross_to_settle,
      'treasury_before', v_treasury_before,
      'shortfall', round(v_gross_to_settle - v_treasury_before, 2),
      'club_owner_id', v_club.owner_id,
      'club_name', v_club.name
    );
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT uid FROM (
      SELECT p_referrer_id AS uid
      UNION ALL
      SELECT (x ->> 'referee_id')::uuid AS uid
        FROM jsonb_array_elements(v_plan) x
       WHERE (x ->> 'downline_amt')::numeric > 0
    ) q
    ORDER BY uid
  ) INTO v_member_ids;

  FOREACH v_lock_uid IN ARRAY v_member_ids LOOP
    PERFORM 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = v_lock_uid
     FOR UPDATE;
  END LOOP;

  SELECT club_id, user_id, status, round(COALESCE(chip_balance, 0), 2) AS chip_balance
    INTO v_referrer_member
    FROM public.club_members
   WHERE club_id = p_club_id AND user_id = p_referrer_id;

  IF NOT FOUND OR v_referrer_member.status NOT IN ('active', 'approved', 'automatic') THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  v_perf_by := COALESCE(p_actor, v_club.owner_id, p_referrer_id);
  v_desc := CASE p_mode
    WHEN 'monday_auto' THEN 'Monday Auto 20% Club Referral Rake'
    WHEN 'pre_promotion' THEN 'Pre-Agent Promotion 20% Referral Rake Settlement'
    WHEN 'split_reduction' THEN 'Accrued 20% Referral Rake Settlement (Prior Split)'
    ELSE '20% Club Referral Rake Claim'
  END;

  PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '1', true);

  UPDATE public.clubs
     SET chip_treasury = round(COALESCE(chip_treasury, 0) - v_gross_to_settle, 2),
         updated_at = now()
   WHERE id = p_club_id
     AND COALESCE(chip_treasury, 0) >= v_gross_to_settle
  RETURNING round(chip_treasury, 2) INTO v_treasury_after;

  IF v_treasury_after IS NULL OR round(v_treasury_before - v_treasury_after, 2) <> v_gross_to_settle THEN
    RAISE EXCEPTION 'club_referral_rake_treasury_not_conserved' USING ERRCODE = '23514';
  END IF;

  DECLARE
    v_running_treasury numeric(18,2) := v_treasury_before;
    v_leg_after        numeric(18,2);
    v_dl_uid           uuid;
    v_dl_before        numeric(20,2);
    v_dl_after         numeric(20,2);
    v_dl_tx_id         uuid;
  BEGIN
    v_member_before := v_referrer_member.chip_balance;
    v_member_after := v_member_before;
    IF v_referrer_total > 0 THEN
      UPDATE public.club_members
         SET chip_balance = round(COALESCE(chip_balance, 0) + v_referrer_total, 2),
             updated_at = now()
       WHERE club_id = p_club_id AND user_id = p_referrer_id
      RETURNING round(chip_balance, 2) INTO v_member_after;

      IF v_member_after IS NULL OR round(v_member_after - v_member_before, 2) <> v_referrer_total THEN
        RAISE EXCEPTION 'club_referral_rake_referrer_not_conserved' USING ERRCODE = '23514';
      END IF;

      v_leg_after := round(v_running_treasury - v_referrer_total, 2);

      INSERT INTO public.chip_ledger (
        performed_by, from_type, from_entity_id, to_type, to_entity_id,
        amount, category, club_id, union_id, description, idempotency_key, metadata,
        pre_from_balance, post_from_balance, pre_to_balance, post_to_balance
      ) VALUES (
        v_perf_by, 'club_treasury', p_club_id, 'player_wallet', p_referrer_id,
        v_referrer_total, 'treasury_transfer', p_club_id, v_club.union_id, v_desc,
        'club_referral_rake_claim:' || v_claim_id::text || ':referrer',
        jsonb_build_object(
          'kind', 'club_referral_rake_' || p_mode,
          'claim_id', v_claim_id,
          'club_id', p_club_id,
          'referrer_id', p_referrer_id,
          'rate_pct', 20,
          'gross_20pct', v_gross_to_settle,
          'downline_rakeback_total', v_downline_total
        ),
        v_running_treasury, v_leg_after, v_member_before, v_member_after
      ) RETURNING id INTO v_ref_ledger_id;

      v_running_treasury := v_leg_after;

      INSERT INTO public.wallet_transactions (
        user_id, wallet_type, type, amount, category, description, related_entity_id, balance_after
      ) VALUES (
        p_referrer_id, 'PLAYER', 'credit', v_referrer_total, 'bonus', v_desc, v_claim_id, v_member_after
      ) RETURNING id INTO v_ref_wallet_tx_id;
    END IF;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
      v_dl_uid := (v_item ->> 'referee_id')::uuid;
      v_alloc := (v_item ->> 'gross')::numeric(15,2);
      v_up_amt := (v_item ->> 'referrer_amt')::numeric(15,2);
      v_dl_amt := (v_item ->> 'downline_amt')::numeric(15,2);
      v_dl_ledger_id := NULL;

      IF v_dl_amt > 0 THEN
        SELECT round(COALESCE(chip_balance, 0), 2)
          INTO v_dl_before
          FROM public.club_members
         WHERE club_id = p_club_id AND user_id = v_dl_uid;

        UPDATE public.club_members
           SET chip_balance = round(COALESCE(chip_balance, 0) + v_dl_amt, 2),
               updated_at = now()
         WHERE club_id = p_club_id AND user_id = v_dl_uid
        RETURNING round(chip_balance, 2) INTO v_dl_after;

        IF v_dl_after IS NULL OR round(v_dl_after - v_dl_before, 2) <> v_dl_amt THEN
          RAISE EXCEPTION 'club_referral_rake_downline_not_conserved' USING ERRCODE = '23514';
        END IF;

        v_leg_after := round(v_running_treasury - v_dl_amt, 2);

        INSERT INTO public.chip_ledger (
          performed_by, from_type, from_entity_id, to_type, to_entity_id,
          amount, category, club_id, union_id, description, idempotency_key, metadata,
          pre_from_balance, post_from_balance, pre_to_balance, post_to_balance
        ) VALUES (
          v_perf_by, 'club_treasury', p_club_id, 'player_wallet', v_dl_uid,
          v_dl_amt, 'treasury_transfer', p_club_id, v_club.union_id,
          CASE WHEN p_mode = 'monday_auto' THEN 'Monday Auto Referral Downline Rakeback' ELSE 'Club Referral Downline Rakeback' END,
          'club_referral_rake_claim:' || v_claim_id::text || ':downline:' || v_dl_uid::text,
          jsonb_build_object(
            'kind', 'club_referral_downline_rakeback',
            'claim_id', v_claim_id,
            'club_id', p_club_id,
            'referrer_id', p_referrer_id,
            'referee_id', v_dl_uid,
            'downline_share_pct', (v_item ->> 'share_pct')::numeric
          ),
          v_running_treasury, v_leg_after, v_dl_before, v_dl_after
        ) RETURNING id INTO v_dl_ledger_id;

        v_running_treasury := v_leg_after;

        INSERT INTO public.wallet_transactions (
          user_id, wallet_type, type, amount, category, description, related_entity_id, balance_after
        ) VALUES (
          v_dl_uid, 'PLAYER', 'credit', v_dl_amt, 'bonus',
          CASE WHEN p_mode = 'monday_auto' THEN 'Monday Auto Referral Rakeback' ELSE 'Referral Rakeback Share' END,
          v_claim_id, v_dl_after
        ) RETURNING id INTO v_dl_tx_id;

        -- Notify downline player of received rakeback payout.
        PERFORM public.fn_raise_notification(
          v_dl_uid,
          'referral_rakeback_paid',
          'Referral Rakeback Paid: +' || to_char(v_dl_amt, 'FM999,999,990.##') || ' Chips',
          'You Received ' || to_char(v_dl_amt, 'FM999,999,990.##') || ' Chips In Referral Rakeback From '
            || COALESCE(v_referrer_name, 'Your Referrer') || ' In ' || COALESCE(v_club.name, 'Your Club') || '.',
          '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
          jsonb_build_object(
            'claim_id', v_claim_id,
            'club_id', p_club_id,
            'mode', p_mode,
            'amount', v_dl_amt
          )
        );
      END IF;

      INSERT INTO public.club_referral_rake_payouts (
        claim_id, club_id, referrer_id, referee_id, payout_mode,
        settled_rake_amount, gross_20pct_amount, downline_share_pct,
        referrer_amount, referee_amount, referrer_ledger_id, referee_ledger_id
      ) VALUES (
        v_claim_id, p_club_id, p_referrer_id, v_dl_uid, p_mode,
        round(v_alloc * 5.0, 2), v_alloc, (v_item ->> 'share_pct')::numeric(5,2),
        v_up_amt, v_dl_amt, v_ref_ledger_id, v_dl_ledger_id
      );
    END LOOP;

    IF v_running_treasury <> v_treasury_after THEN
      RAISE EXCEPTION 'club_referral_rake_legs_sum_mismatch' USING ERRCODE = '23514';
    END IF;
  END;

  INSERT INTO public.club_referral_rake_claims (
    id, club_id, referrer_id, rate_bps,
    total_referral_rake_at_claim, total_earned_at_claim,
    previously_claimed, amount, ledger_id, wallet_transaction_id
  ) VALUES (
    v_claim_id, p_club_id, p_referrer_id, 2000,
    v_total_rake_all, v_total_earned_all,
    v_prev_claimed_all, v_gross_to_settle, v_ref_ledger_id, v_ref_wallet_tx_id
  );

  -- Notify upline on Monday automatic settlement.
  IF p_mode = 'monday_auto' AND v_referrer_total > 0 THEN
    PERFORM public.fn_raise_notification(
      p_referrer_id,
      'referral_rakeback_paid',
      'Monday Referral Rakeback Paid: +' || to_char(v_referrer_total, 'FM999,999,990.##') || ' Chips',
      'Your Weekly 20% Club Referral Rakeback (' || to_char(v_referrer_total, 'FM999,999,990.##')
        || ' Chips) Was Automatically Added To Your Balance In ' || COALESCE(v_club.name, 'Your Club') || '.',
      '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
      jsonb_build_object(
        'claim_id', v_claim_id,
        'club_id', p_club_id,
        'mode', p_mode,
        'amount', v_referrer_total,
        'downline_paid', v_downline_total
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'mode', p_mode,
    'claim_id', v_claim_id,
    'amount', v_referrer_total,
    'gross_settled', v_gross_to_settle,
    'downline_paid', v_downline_total,
    'new_balance', v_member_after,
    'total_earned', v_total_earned_all,
    'total_claimed', round(v_prev_claimed_all + v_gross_to_settle, 2),
    'claimable_amount', 0,
    'ledger_id', v_ref_ledger_id
  );
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.notify_upline_verification_status(p_club_id uuid, p_upline_id uuid, p_downline_id uuid, p_notice_kind text, p_source text DEFAULT 'club_referral_rake'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inserted    integer := 0;
  v_player_name text;
  v_title       text;
  v_body        text;
  v_type        text;
BEGIN
  IF p_club_id IS NULL OR p_upline_id IS NULL OR p_downline_id IS NULL OR p_upline_id = p_downline_id THEN
    RETURN false;
  END IF;

  IF p_notice_kind NOT IN ('phone_unverified', 'email_unverified', 'verified_unlock') THEN
    RETURN false;
  END IF;

  -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224 (Dan): the owner of a club is the
  -- house. The house never pays itself a referral share of its own rake.
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_upline_id) THEN
    RETURN false;
  END IF;

  INSERT INTO public.club_referral_verification_notices (
    club_id, upline_id, downline_id, notice_kind, source, notified_at
  ) VALUES (
    p_club_id, p_upline_id, p_downline_id, p_notice_kind, COALESCE(NULLIF(btrim(p_source), ''), 'club_referral_rake'), now()
  )
  ON CONFLICT (club_id, upline_id, downline_id, notice_kind) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN false;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Your Referred Player')
    INTO v_player_name
    FROM public.profiles p
   WHERE p.id = p_downline_id;

  IF p_notice_kind = 'phone_unverified' THEN
    v_type  := 'referral_phone_unverified';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Hasn''t Verified Their Phone Number Yet';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Hasn''t Verified Their Phone Number Yet. Have Them Verify Their Email And Phone Number To Unlock Referral Rakeback And The 10-Chip Bonus.';
  ELSIF p_notice_kind = 'email_unverified' THEN
    v_type  := 'referral_email_unverified';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Hasn''t Verified Their Email Yet';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Has Verified Their Phone Number, But Still Needs To Verify Their Email To Unlock Referral Rakeback And The 10-Chip Bonus.';
  ELSE
    v_type  := 'referral_verified_unlocked';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Is Fully Verified';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Verified Both Email And Phone! Any Held Referral Rakeback Is Now Unlocked For Claim Or Monday Auto-Payout.';
  END IF;

  PERFORM public.fn_raise_notification(
    p_upline_id,
    v_type,
    v_title,
    v_body,
    '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
    jsonb_build_object(
      'club_id', p_club_id,
      'downline_id', p_downline_id,
      'notice_kind', p_notice_kind,
      'source', p_source
    )
  );

  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.notify_unverified_referrals_batch(p_limit integer DEFAULT 250, p_club_filter uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row   record;
  v_sent  integer := 0;
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 250), 1000));
BEGIN
  FOR v_row IN
    WITH candidates AS (
      -- Club referral attachments (20% rakeback)
      SELECT cm.club_id, cm.invited_by AS upline_id, cm.user_id AS downline_id, 'club_referral_rake'::text AS src
        FROM public.club_members cm
       WHERE cm.invited_by IS NOT NULL
         AND cm.invited_by <> cm.user_id
         -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224: nothing of theirs waits on a referral.
         AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = cm.club_id AND c.owner_id = cm.invited_by)
         AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
      UNION
      -- 10-chip Midway referral attributions
      SELECT ra.club_id, ra.inviter_id AS upline_id, ra.user_id AS downline_id, 'midway_10_chip_bonus'::text AS src
        FROM public.club_invite_attributions ra
       WHERE ra.club_id IS NOT NULL
         AND ra.inviter_id IS NOT NULL
         AND ra.inviter_id <> ra.user_id
         AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = ra.club_id AND c.owner_id = ra.inviter_id)
         AND (p_club_filter IS NULL OR ra.club_id = p_club_filter)
    ),
    evaluated AS (
      SELECT c.club_id, c.upline_id, c.downline_id, c.src,
             v.phone_verified, v.email_verified, v.fully_verified
        FROM candidates c
        CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(c.downline_id) v
    )
    SELECT e.club_id, e.upline_id, e.downline_id, e.src,
           CASE
             WHEN NOT e.phone_verified THEN 'phone_unverified'
             WHEN NOT e.email_verified THEN 'email_unverified'
             ELSE 'verified_unlock'
           END AS notice_kind
      FROM evaluated e
     WHERE (
       -- Send phone_unverified or email_unverified if not yet sent
       (NOT e.fully_verified AND NOT EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n
          WHERE n.club_id = e.club_id AND n.upline_id = e.upline_id
            AND n.downline_id = e.downline_id
            AND n.notice_kind = CASE WHEN NOT e.phone_verified THEN 'phone_unverified' ELSE 'email_unverified' END
       ))
       OR
       -- Send verified_unlock ONLY if we previously warned the upline about unverified phone/email
       (e.fully_verified AND EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n
          WHERE n.club_id = e.club_id AND n.upline_id = e.upline_id
            AND n.downline_id = e.downline_id
            AND n.notice_kind IN ('phone_unverified', 'email_unverified')
       ) AND NOT EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n2
          WHERE n2.club_id = e.club_id AND n2.upline_id = e.upline_id
            AND n2.downline_id = e.downline_id
            AND n2.notice_kind = 'verified_unlock'
       ))
     )
     LIMIT v_limit
  LOOP
    IF smarter_private.notify_upline_verification_status(
      v_row.club_id, v_row.upline_id, v_row.downline_id, v_row.notice_kind, v_row.src
    ) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.settle_club_referral_rake_monday(p_club_filter uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pair              record;
  v_res               jsonb;
  v_settled           integer := 0;
  v_skipped           integer := 0;
  v_failed            integer := 0;
  v_shortfall_alerts  integer := 0;
  v_notices_sent      integer := 0;
  v_alerted_clubs     uuid[] := ARRAY[]::uuid[];
  v_failures          jsonb := '[]'::jsonb;
BEGIN
  -- MONDAY_PAYOUT_IS_NEVER_SILENT_20261224: a frozen platform refuses every
  -- balance write. Say so once, in one place, instead of failing one by one.
  -- What is owed is cumulative: the next run, or a player's own claim, pays it.
  IF public.fn_platform_frozen() THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'club_referral_rake_monday',
           'Monday Referral Rakeback Did Not Run: The Platform Was Frozen. Nothing Was Paid Or Lost.',
           jsonb_build_object('reason', 'platform_frozen', 'run_date', current_date::text, 'club_filter', p_club_filter)
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source = 'club_referral_rake_monday' AND NOT fa.resolved
                          AND fa.context ->> 'run_date' = current_date::text);
    RETURN jsonb_build_object('settled', 0, 'skipped', 0, 'failed', 0, 'code', 'platform_frozen');
  END IF;

  v_notices_sent := smarter_private.notify_unverified_referrals_batch(250, p_club_filter);

  FOR v_pair IN
    SELECT DISTINCT cm.club_id, cm.invited_by AS referrer_id
      FROM public.club_members cm
      JOIN public.clubs cl ON cl.id = cm.club_id
      JOIN public.club_members refm
        ON refm.club_id = cm.club_id
       AND refm.user_id = cm.invited_by
       AND refm.status IN ('active', 'approved', 'automatic')
     WHERE cm.invited_by IS NOT NULL
       AND cm.invited_by <> cm.user_id
       -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224
       AND cl.owner_id IS DISTINCT FROM cm.invited_by
       AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
       AND COALESCE(cl.asset, 'chips') <> 'diamonds'
       AND NOT EXISTS (
         SELECT 1 FROM public.agents a
          WHERE a.club_id = cm.club_id AND a.user_id = cm.invited_by AND a.status = 'active'
       )
     ORDER BY cm.club_id, cm.invited_by
  LOOP
    BEGIN
      v_res := smarter_private.settle_one_club_referrer_rake(
        v_pair.club_id, v_pair.referrer_id, 'monday_auto', NULL
      );
      IF COALESCE((v_res ->> 'success')::boolean, false) THEN
        v_settled := v_settled + 1;
      ELSE
        v_skipped := v_skipped + 1;
        -- A referrer whose own phone or email is unverified hears it once.
        IF (v_res ->> 'code') = 'referrer_unverified'
           AND EXISTS (SELECT 1 FROM public.club_members rm
                         JOIN public.ca_club_rake_daily_user d ON d.club_id = rm.club_id AND d.user_id = rm.user_id
                        WHERE rm.club_id = v_pair.club_id AND rm.invited_by = v_pair.referrer_id AND d.rake_cents > 0)
           AND NOT EXISTS (SELECT 1 FROM public.notifications n
                            WHERE n.user_id = v_pair.referrer_id AND n.type = 'referral_verify_to_be_paid'
                              AND n.data ->> 'club_id' = v_pair.club_id::text) THEN
          PERFORM public.fn_raise_notification(
            v_pair.referrer_id,
            'referral_verify_to_be_paid',
            'Your Referral Rakeback Is Waiting',
            'Your Friends Are Earning You Referral Rakeback. Verify Your '
              || CASE WHEN COALESCE((v_res ->> 'phone_verified')::boolean, false) THEN 'Email'
                      WHEN COALESCE((v_res ->> 'email_verified')::boolean, false) THEN 'Phone Number'
                      ELSE 'Phone Number And Email' END || ' To Receive It.',
            '/hub/verify-phone',
            jsonb_build_object('club_id', v_pair.club_id)
          );
        END IF;
        IF (v_res ->> 'code') = 'insufficient_club_treasury'
           AND NOT (v_pair.club_id = ANY (v_alerted_clubs))
           AND (v_res ->> 'club_owner_id') IS NOT NULL THEN
          v_alerted_clubs := array_append(v_alerted_clubs, v_pair.club_id);
          v_shortfall_alerts := v_shortfall_alerts + 1;
          PERFORM public.fn_raise_notification(
            (v_res ->> 'club_owner_id')::uuid,
            'referral_treasury_shortfall',
            'Club Treasury Low For Monday Referral Rakeback',
            COALESCE(v_res ->> 'club_name', 'Your Club') || ' Needs At Least '
              || COALESCE(v_res ->> 'shortfall', '0') || ' More Treasury Chips To Complete Monday 20% Referral Rakeback Payouts.',
            '/hub/club-arena/clubs/' || v_pair.club_id::text || '/agents',
            jsonb_build_object(
              'club_id', v_pair.club_id,
              'shortfall', (v_res ->> 'shortfall')::numeric,
              'needed', (v_res ->> 'claimable_amount')::numeric
            )
          );
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_failures := v_failures || jsonb_build_array(jsonb_build_object(
        'club_id', v_pair.club_id, 'referrer_id', v_pair.referrer_id, 'error', SQLERRM));
      RAISE WARNING 'settle_club_referral_rake_monday(%, %) failed: %', v_pair.club_id, v_pair.referrer_id, SQLERRM;
    END;
  END LOOP;

  IF v_failed > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'club_referral_rake_monday',
            'Monday Referral Rakeback Failed For ' || v_failed || ' Referrer(s). Nothing Was Taken Or Lost; They Are Still Owed.',
            jsonb_build_object('reason', 'payout_failed', 'run_date', current_date::text, 'failures', v_failures));
  ELSIF p_club_filter IS NULL THEN
    UPDATE public.financial_alerts
       SET resolved = true, resolved_at = now(), resolution = 'A Later Monday Run Paid Everyone Owed.'
     WHERE source = 'club_referral_rake_monday' AND NOT resolved;
  END IF;

  RETURN jsonb_build_object(
    'settled', v_settled,
    'skipped', v_skipped,
    'failed', v_failed,
    'shortfall_alerts', v_shortfall_alerts,
    'notices_sent', v_notices_sent
  );
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.settle_club_referral_rake_monday(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_set_club_referral_downline_rakeback(p_club_id uuid, p_referee_id uuid, p_share_pct numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid           uuid := (SELECT auth.uid());
  v_share         numeric(5,2);
  v_old_share     numeric(5,2);
  v_default_share numeric(5,2) := 0;
  v_settled_prior boolean := false;
  v_settle_res    jsonb;
  v_club_name     text;
  v_ref_name      text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before updating referral rakeback.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL OR p_referee_id IS NULL OR p_share_pct IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_args', 'error', 'Club, player, and share percentage are required.');
  END IF;

  IF p_share_pct < 0 OR p_share_pct > 50 THEN
    RETURN jsonb_build_object('success', false, 'code', 'out_of_range', 'error', 'Downline rakeback share must be between 0% and 50% of your 20% share.');
  END IF;

  v_share := round(p_share_pct, 2);

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = p_referee_id
       AND cm.invited_by = v_uid AND cm.user_id <> v_uid
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_your_referral', 'error', 'Player is not attached as your referral in this club.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = v_uid AND a.status = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'agent_earns_commission', 'error', 'Active club agents manage player rakeback in the Agent Dashboard.');
  END IF;

  -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224 (Dan): the owner of a club is the
  -- house. The house never pays itself a referral share of its own rake.
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_uid) THEN
    RETURN jsonb_build_object('success', false, 'code', 'owner_earns_no_referral_rake', 'error', 'Club Owners Do Not Earn Referral Rake, So There Is No Share To Split.');
  END IF;

  SELECT COALESCE(default_share_pct, 0)
    INTO v_default_share
    FROM public.club_referral_default_splits
   WHERE club_id = p_club_id AND referrer_id = v_uid;

  SELECT COALESCE(sp.rakeback_share_pct, COALESCE(v_default_share, 0))
    INTO v_old_share
    FROM (SELECT 1) one
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = v_uid AND sp.referee_id = p_referee_id;

  v_old_share := COALESCE(v_old_share, 0);

  -- Anti-bait-and-switch: if lowering the downline's split, settle accrued verified rake
  -- at the prior split first so the downline keeps 100% of what they were promised.
  IF v_share < v_old_share THEN
    v_settle_res := smarter_private.settle_one_club_referrer_rake(
      p_club_id, v_uid, 'split_reduction', v_uid
    );
    v_settled_prior := COALESCE((v_settle_res ->> 'success')::boolean, false);
  END IF;

  INSERT INTO public.club_referral_rakeback_splits (club_id, referrer_id, referee_id, rakeback_share_pct, updated_at)
  VALUES (p_club_id, v_uid, p_referee_id, v_share, now())
  ON CONFLICT (club_id, referrer_id, referee_id)
  DO UPDATE SET rakeback_share_pct = EXCLUDED.rakeback_share_pct, updated_at = now();

  IF v_share IS DISTINCT FROM v_old_share THEN
    SELECT name INTO v_club_name FROM public.clubs WHERE id = p_club_id;
    SELECT COALESCE(NULLIF(btrim(username), ''), 'Your Referrer') INTO v_ref_name FROM public.profiles WHERE id = v_uid;
    PERFORM public.fn_raise_notification(
      p_referee_id,
      'referral_rakeback_split_updated',
      'Your Referral Rakeback Split Updated',
      COALESCE(v_ref_name, 'Your Referrer') || ' Set Your Referral Rakeback To '
        || round(20.0 * (v_share / 100.0), 1)::text || '% Gross Rake (' || round(v_share, 0)::text
        || '% Of Their 20% Share) In ' || COALESCE(v_club_name, 'Your Club') || '.',
      '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
      jsonb_build_object(
        'club_id', p_club_id,
        'referrer_id', v_uid,
        'old_share_pct', v_old_share,
        'new_share_pct', v_share,
        'settled_prior', v_settled_prior
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'referee_id', p_referee_id,
    'downline_share_pct', v_share,
    'downline_effective_pct', round(20.0 * (v_share / 100.0), 2),
    'settled_prior', v_settled_prior
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_nudge_club_referral_verification(p_club_id uuid, p_referee_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid        uuid := (SELECT auth.uid());
  v_ver        record;
  v_last_nudge timestamptz;
  v_ref_name   text;
  v_club_name  text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before sending reminders.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL OR p_referee_id IS NULL OR p_referee_id = v_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Valid club and referred player are required.');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = p_referee_id AND cm.invited_by = v_uid
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_your_referral', 'error', 'Player is not attached as your referral in this club.');
  END IF;

  SELECT * INTO v_ver FROM smarter_private.user_email_and_phone_verified(p_referee_id);
  IF COALESCE(v_ver.fully_verified, false) THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_verified', 'error', 'This player has already verified both email and phone.');
  END IF;

  SELECT notified_at INTO v_last_nudge
    FROM public.club_referral_verification_notices
   WHERE club_id = p_club_id AND upline_id = v_uid
     AND downline_id = p_referee_id AND notice_kind = 'upline_nudge_24h';

  IF v_last_nudge IS NOT NULL AND v_last_nudge > now() - interval '24 hours' THEN
    RETURN jsonb_build_object('success', false, 'code', 'rate_limited', 'error', 'Reminder already sent within the last 24 hours.');
  END IF;

  INSERT INTO public.club_referral_verification_notices (
    club_id, upline_id, downline_id, notice_kind, source, notified_at
  ) VALUES (
    p_club_id, v_uid, p_referee_id, 'upline_nudge_24h', 'upline_manual_nudge', now()
  )
  ON CONFLICT (club_id, upline_id, downline_id, notice_kind)
  DO UPDATE SET notified_at = now(), source = 'upline_manual_nudge';

  SELECT COALESCE(NULLIF(btrim(username), ''), 'Your Referrer') INTO v_ref_name FROM public.profiles WHERE id = v_uid;
  SELECT name INTO v_club_name FROM public.clubs WHERE id = p_club_id;

  PERFORM public.fn_raise_notification(
    p_referee_id,
    'referral_verify_reminder',
    'Verify Your Email & Phone To Unlock Rakeback',
    COALESCE(v_ref_name, 'Your Referrer') || ' Reminded You To Verify Your '
      || CASE WHEN NOT COALESCE(v_ver.phone_verified, false) THEN 'Phone Number And Email' ELSE 'Email' END
      || ' To Unlock Referral Rakeback And The 10-Chip Bonus In ' || COALESCE(v_club_name, 'Your Club') || '.',
    '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
    jsonb_build_object('club_id', p_club_id, 'upline_id', v_uid)
  );

  RETURN jsonb_build_object('success', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_nudge_club_referral_verification(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_nudge_club_referral_verification(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_club_referral_rake_summary(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid                   uuid := (SELECT auth.uid());
  v_club                  record;
  v_is_diamond_club       boolean := false;
  v_is_member             boolean := false;
  v_is_owner_or_admin     boolean := false;
  v_is_active_agent       boolean := false;
  v_ref_ver               record;
  v_default_share_pct     numeric(5,2) := 0;
  v_fee_start             date := public.fn_ca_fee_counting_start();
  v_total_referrals       integer := 0;
  v_verified_referrals    integer := 0;
  v_total_cash_rake       numeric(18,2) := 0;
  v_total_tourn_fees      numeric(18,2) := 0;
  v_total_rake            numeric(18,2) := 0;
  v_total_earned          numeric(18,2) := 0;
  v_total_claimed         numeric(18,2) := 0;
  v_verified_unsettled    numeric(18,2) := 0;
  v_unverified_pending    numeric(18,2) := 0;
  v_claimable_gross       numeric(18,2) := 0;
  v_claimable_referrer    numeric(18,2) := 0;
  v_claimable_downline    numeric(18,2) := 0;
  v_referrals             jsonb := '[]'::jsonb;
  v_recent_claims         jsonb := '[]'::jsonb;
  v_recent_payouts        jsonb := '[]'::jsonb;
  v_agent_request         jsonb := NULL;
  -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224
  v_rate                  numeric := 0.20;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT id, owner_id, COALESCE(asset, 'chips') AS asset
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;
  v_is_diamond_club := (v_club.asset = 'diamonds');
  IF v_club.owner_id = v_uid THEN
    v_rate := 0;
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = v_uid AND cm.status IN ('active', 'approved', 'automatic')
    ),
    (v_club.owner_id = v_uid OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    ))
    INTO v_is_member, v_is_owner_or_admin;

  IF NOT v_is_member AND NOT v_is_owner_or_admin THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = v_uid AND a.status = 'active'
  ) INTO v_is_active_agent;

  SELECT * INTO v_ref_ver FROM smarter_private.user_email_and_phone_verified(v_uid);

  SELECT COALESCE(default_share_pct, 0)
    INTO v_default_share_pct
    FROM public.club_referral_default_splits
   WHERE club_id = p_club_id AND referrer_id = v_uid;
  v_default_share_pct := COALESCE(v_default_share_pct, 0);

  SELECT jsonb_build_object(
    'id', ar.id,
    'status', ar.status,
    'requested_commission_rate', ar.requested_commission_rate,
    'referral_count_at_request', ar.referral_count_at_request,
    'created_at', ar.created_at,
    'reviewed_at', ar.reviewed_at,
    'review_note', ar.review_note
  )
    INTO v_agent_request
    FROM public.club_referral_agent_requests ar
   WHERE ar.club_id = p_club_id AND ar.user_id = v_uid
   ORDER BY ar.created_at DESC
   LIMIT 1;

  WITH referred AS (
    SELECT cm.user_id,
           COALESCE(cm.joined_at, cm.created_at) AS joined_at,
           COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS username
      FROM public.club_members cm
      LEFT JOIN public.profiles p ON p.id = cm.user_id
     WHERE cm.club_id = p_club_id
       AND cm.invited_by = v_uid
       AND cm.user_id <> v_uid
  ),
  cash_by_user AS (
    SELECT d.user_id, round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
      FROM public.ca_club_rake_daily_user d
      JOIN referred r ON r.user_id = d.user_id
     WHERE d.club_id = p_club_id AND d.day >= v_fee_start
     GROUP BY d.user_id
  ),
  tourn_by_user AS (
    SELECT s.player_id AS user_id, round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tournament_fees
      FROM public.accounting_tournament_fee_sources s
      JOIN referred r ON r.user_id = s.player_id
     WHERE s.club_id = p_club_id
     GROUP BY s.player_id
  ),
  paid_by_user AS (
    SELECT p.referee_id AS user_id, round(COALESCE(SUM(p.gross_20pct_amount), 0), 2) AS gross_paid
      FROM public.club_referral_rake_payouts p
     WHERE p.club_id = p_club_id AND p.referrer_id = v_uid
     GROUP BY p.referee_id
  ),
  per_referral AS (
    SELECT
      r.user_id,
      r.username,
      r.joined_at,
      COALESCE(c.cash_rake, 0)::numeric(18,2) AS cash_rake,
      COALESCE(t.tournament_fees, 0)::numeric(18,2) AS tournament_fees,
      round(COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0), 2)::numeric(18,2) AS total_rake,
      round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * v_rate, 2)::numeric(18,2) AS earned_20pct,
      GREATEST(0, round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * v_rate - COALESCE(pb.gross_paid, 0), 2))::numeric(18,2) AS unsettled_20pct,
      COALESCE(sp.rakeback_share_pct, v_default_share_pct)::numeric(5,2) AS downline_share_pct,
      v.phone_verified,
      v.email_verified,
      v.fully_verified,
      smarter_private.users_share_verified_phone(v_uid, r.user_id) AS shared_phone_blocked,
      NOT EXISTS (
        SELECT 1 FROM public.club_referral_verification_notices n
         WHERE n.club_id = p_club_id AND n.upline_id = v_uid
           AND n.downline_id = r.user_id AND n.notice_kind = 'upline_nudge_24h'
           AND n.notified_at > now() - interval '24 hours'
      ) AS can_nudge
    FROM referred r
    LEFT JOIN cash_by_user c ON c.user_id = r.user_id
    LEFT JOIN tourn_by_user t ON t.user_id = r.user_id
    LEFT JOIN paid_by_user pb ON pb.user_id = r.user_id
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = v_uid AND sp.referee_id = r.user_id
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(r.user_id) v
  )
  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE pr.fully_verified AND NOT pr.shared_phone_blocked)::integer,
    round(COALESCE(SUM(pr.cash_rake) FILTER (WHERE NOT pr.shared_phone_blocked), 0), 2),
    round(COALESCE(SUM(pr.tournament_fees) FILTER (WHERE NOT pr.shared_phone_blocked), 0), 2),
    round(COALESCE(SUM(pr.total_rake) FILTER (WHERE NOT pr.shared_phone_blocked), 0), 2),
    round(COALESCE(SUM(pr.unsettled_20pct) FILTER (WHERE pr.fully_verified AND NOT pr.shared_phone_blocked), 0), 2),
    round(COALESCE(SUM(pr.unsettled_20pct) FILTER (WHERE NOT pr.fully_verified AND NOT pr.shared_phone_blocked), 0), 2),
    round(COALESCE(SUM(round(pr.unsettled_20pct * (pr.downline_share_pct / 100.0), 2)) FILTER (WHERE pr.fully_verified AND NOT pr.shared_phone_blocked), 0), 2),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'user_id', pr.user_id,
          'username', pr.username,
          'joined_at', pr.joined_at,
          'cash_rake', pr.cash_rake,
          'tournament_fees', pr.tournament_fees,
          'total_rake', pr.total_rake,
          'earned_20pct', pr.earned_20pct,
          'unsettled_20pct', pr.unsettled_20pct,
          'downline_share_pct', pr.downline_share_pct,
          'downline_effective_pct', round(20.0 * (pr.downline_share_pct / 100.0), 2),
          'phone_verified', pr.phone_verified,
          'email_verified', pr.email_verified,
          'fully_verified', pr.fully_verified,
          'shared_phone_blocked', pr.shared_phone_blocked,
          'can_nudge', (NOT pr.fully_verified AND pr.can_nudge)
        )
        ORDER BY pr.total_rake DESC, pr.joined_at DESC
      ),
      '[]'::jsonb
    )
    INTO v_total_referrals, v_verified_referrals, v_total_cash_rake, v_total_tourn_fees,
         v_total_rake, v_verified_unsettled, v_unverified_pending, v_claimable_downline, v_referrals
    FROM per_referral pr;

  v_total_earned := round(v_total_rake * v_rate, 2);

  SELECT round(COALESCE(SUM(c.amount), 0), 2)
    INTO v_total_claimed
    FROM public.club_referral_rake_claims c
   WHERE c.club_id = p_club_id AND c.referrer_id = v_uid;

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object('id', rc.id, 'amount', rc.amount, 'created_at', rc.created_at) ORDER BY rc.created_at DESC),
    '[]'::jsonb
  )
    INTO v_recent_claims
    FROM (
      SELECT id, amount, created_at
        FROM public.club_referral_rake_claims
       WHERE club_id = p_club_id AND referrer_id = v_uid
       ORDER BY created_at DESC
       LIMIT 10
    ) rc;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', rp.id,
        'payout_mode', rp.payout_mode,
        'referee_username', rp.referee_username,
        'gross_20pct_amount', rp.gross_20pct_amount,
        'referrer_amount', rp.referrer_amount,
        'referee_amount', rp.referee_amount,
        'downline_share_pct', rp.downline_share_pct,
        'created_at', rp.created_at
      )
      ORDER BY rp.created_at DESC
    ),
    '[]'::jsonb
  )
    INTO v_recent_payouts
    FROM (
      SELECT p.id, p.payout_mode,
             COALESCE(NULLIF(btrim(pr.username), ''), 'Player') AS referee_username,
             p.gross_20pct_amount, p.referrer_amount, p.referee_amount,
             p.downline_share_pct, p.created_at
        FROM public.club_referral_rake_payouts p
        LEFT JOIN public.profiles pr ON pr.id = p.referee_id
       WHERE p.club_id = p_club_id AND p.referrer_id = v_uid
       ORDER BY p.created_at DESC
       LIMIT 20
    ) rp;

  IF v_is_active_agent OR v_is_diamond_club OR NOT COALESCE(v_ref_ver.fully_verified, false) THEN
    v_claimable_gross := 0;
    v_claimable_downline := 0;
    v_claimable_referrer := 0;
  ELSE
    v_claimable_gross := LEAST(v_verified_unsettled, GREATEST(0, round(v_total_earned - v_total_claimed, 2)));
    v_claimable_downline := LEAST(v_claimable_downline, v_claimable_gross);
    v_claimable_referrer := GREATEST(0, round(v_claimable_gross - v_claimable_downline, 2));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'rate_pct', round(v_rate * 100),
    'is_agent', v_is_active_agent,
    'is_owner_or_admin', v_is_owner_or_admin,
    'is_diamond_club', v_is_diamond_club,
    'is_club_owner', (v_rate = 0),
    'eligible', (v_rate > 0 AND NOT v_is_active_agent AND NOT v_is_diamond_club AND COALESCE(v_ref_ver.fully_verified, false)),
    'referrer_phone_verified', COALESCE(v_ref_ver.phone_verified, false),
    'referrer_email_verified', COALESCE(v_ref_ver.email_verified, false),
    'referrer_fully_verified', COALESCE(v_ref_ver.fully_verified, false),
    'default_downline_share_pct', v_default_share_pct,
    'total_referrals', v_total_referrals,
    'verified_referrals', v_verified_referrals,
    'agent_goal_target', 4,
    'agent_goal_rate_pct', 40,
    'agent_goal_progress', LEAST(v_verified_referrals, 4),
    'agent_goal_reached', (v_verified_referrals >= 4),
    'agent_request', v_agent_request,
    'auto_payout_schedule', 'Every Monday Morning',
    'total_cash_rake', v_total_cash_rake,
    'total_tournament_fees', v_total_tourn_fees,
    'total_rake', v_total_rake,
    'total_earned', v_total_earned,
    'total_claimed', v_total_claimed,
    'pending_unverified_amount', v_unverified_pending,
    'claimable_amount', v_claimable_gross,
    'referrer_claimable_amount', v_claimable_referrer,
    'downline_claimable_amount', v_claimable_downline,
    'referrals', v_referrals,
    'recent_claims', v_recent_claims,
    'recent_payouts', v_recent_payouts
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_referral_rake_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_rake_summary(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_club_referral_owner_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_club              record;
  v_fee_start         date := public.fn_ca_fee_counting_start();
  v_pending_requests  jsonb := '[]'::jsonb;
  v_upcoming_payouts  jsonb := '[]'::jsonb;
  v_upcoming_total    numeric(18,2) := 0;
  v_unverified_held   numeric(18,2) := 0;
  v_total_paid        numeric(18,2) := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT id, name, owner_id, round(COALESCE(chip_treasury, 0), 2) AS chip_treasury
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT (
    v_club.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Club owner or admin access required.');
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', ar.id,
        'user_id', ar.user_id,
        'username', COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
        'referral_count_at_request', ar.referral_count_at_request,
        'requested_commission_rate', ar.requested_commission_rate,
        'status', ar.status,
        'created_at', ar.created_at
      )
      ORDER BY ar.created_at ASC
    ),
    '[]'::jsonb
  )
    INTO v_pending_requests
    FROM public.club_referral_agent_requests ar
    LEFT JOIN public.profiles p ON p.id = ar.user_id
   WHERE ar.club_id = p_club_id AND ar.status = 'pending';

  SELECT round(COALESCE(SUM(amount), 0), 2)
    INTO v_total_paid
    FROM public.club_referral_rake_claims
   WHERE club_id = p_club_id;

  -- Dry-run preview of upcoming Monday auto-payout batch.
  WITH pairs AS (
    SELECT cm.invited_by AS referrer_id, cm.user_id AS referee_id
      FROM public.club_members cm
      JOIN public.club_members refm
        ON refm.club_id = cm.club_id AND refm.user_id = cm.invited_by
       AND refm.status IN ('active', 'approved', 'automatic')
     WHERE cm.club_id = p_club_id
       AND cm.invited_by IS NOT NULL
       AND cm.invited_by <> cm.user_id
       -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224
       AND cm.invited_by <> v_club.owner_id
       AND NOT EXISTS (
         SELECT 1 FROM public.agents a
          WHERE a.club_id = p_club_id AND a.user_id = cm.invited_by AND a.status = 'active'
       )
       AND NOT smarter_private.users_share_verified_phone(cm.invited_by, cm.user_id)
  ),
  cash_by_user AS (
    SELECT d.user_id, round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
      FROM public.ca_club_rake_daily_user d
     WHERE d.club_id = p_club_id AND d.day >= v_fee_start
     GROUP BY d.user_id
  ),
  tourn_by_user AS (
    SELECT s.player_id AS user_id, round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tourn_fees
      FROM public.accounting_tournament_fee_sources s
     WHERE s.club_id = p_club_id
     GROUP BY s.player_id
  ),
  paid_by_pair AS (
    SELECT p.referrer_id, p.referee_id, round(COALESCE(SUM(p.gross_20pct_amount), 0), 2) AS gross_paid
      FROM public.club_referral_rake_payouts p
     WHERE p.club_id = p_club_id
     GROUP BY p.referrer_id, p.referee_id
  ),
  per_pair AS (
    SELECT
      pr.referrer_id,
      pr.referee_id,
      GREATEST(0, round((COALESCE(c.cash_rake, 0) + COALESCE(t.tourn_fees, 0)) * 0.20 - COALESCE(pb.gross_paid, 0), 2)) AS unsettled_20pct,
      COALESCE(sp.rakeback_share_pct, ds.default_share_pct, 0) AS share_pct,
      vr.fully_verified AS referrer_verified,
      vd.fully_verified AS referee_verified
    FROM pairs pr
    LEFT JOIN cash_by_user c ON c.user_id = pr.referee_id
    LEFT JOIN tourn_by_user t ON t.user_id = pr.referee_id
    LEFT JOIN paid_by_pair pb ON pb.referrer_id = pr.referrer_id AND pb.referee_id = pr.referee_id
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = pr.referrer_id AND sp.referee_id = pr.referee_id
    LEFT JOIN public.club_referral_default_splits ds
      ON ds.club_id = p_club_id AND ds.referrer_id = pr.referrer_id
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(pr.referrer_id) vr
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(pr.referee_id) vd
  ),
  by_referrer AS (
    SELECT
      pp.referrer_id,
      COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS referrer_username,
      round(COALESCE(SUM(pp.unsettled_20pct) FILTER (WHERE pp.referrer_verified AND pp.referee_verified), 0), 2) AS gross_ready,
      round(COALESCE(SUM(round(pp.unsettled_20pct * (pp.share_pct / 100.0), 2)) FILTER (WHERE pp.referrer_verified AND pp.referee_verified), 0), 2) AS downline_ready,
      round(COALESCE(SUM(pp.unsettled_20pct) FILTER (WHERE NOT pp.referrer_verified OR NOT pp.referee_verified), 0), 2) AS held_unverified
    FROM per_pair pp
    LEFT JOIN public.profiles p ON p.id = pp.referrer_id
    GROUP BY pp.referrer_id, p.username
    HAVING COALESCE(SUM(pp.unsettled_20pct), 0) > 0
  )
  SELECT
    round(COALESCE(SUM(br.gross_ready), 0), 2),
    round(COALESCE(SUM(br.held_unverified), 0), 2),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'referrer_id', br.referrer_id,
          'referrer_username', br.referrer_username,
          'gross_ready', br.gross_ready,
          'referrer_net', GREATEST(0, round(br.gross_ready - br.downline_ready, 2)),
          'downline_total', br.downline_ready,
          'held_unverified', br.held_unverified
        )
        ORDER BY br.gross_ready DESC
      ),
      '[]'::jsonb
    )
    INTO v_upcoming_total, v_unverified_held, v_upcoming_payouts
    FROM by_referrer br;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'club_treasury', v_club.chip_treasury,
    'upcoming_monday_liability', v_upcoming_total,
    'treasury_shortfall', GREATEST(0, round(v_upcoming_total - v_club.chip_treasury, 2)),
    'unverified_held_total', v_unverified_held,
    'total_paid_to_date', v_total_paid,
    'pending_requests', v_pending_requests,
    'pending_request_count', jsonb_array_length(v_pending_requests),
    'four_plus_players', smarter_private.referral_four_plus_players(p_club_id),
    'promo_summary', smarter_private.signup_promo_summary(p_club_id),
    'upcoming_payouts', v_upcoming_payouts
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_referral_owner_overview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_owner_overview(uuid) TO authenticated;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)', '2f3be71cfa208709699ef42bcab65989'),
    ('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)', '209fd4a5f41ea3b432354e4f4a9c3e8a'),
    ('smarter_private.notify_unverified_referrals_batch(integer,uuid)', '95d2b28a54785bee385b84e55397aff4'),
    ('smarter_private.settle_club_referral_rake_monday(uuid)', '95df0d52bb1a7d487c2e96457787b7ea'),
    ('public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric)', '687258ee61deabad9f57678b63a10323'),
    ('public.fn_nudge_club_referral_verification(uuid,uuid)', '0eb7643943391612783f7b6a9539e691'),
    ('public.fn_club_referral_rake_summary(uuid)', '224c627fc2bae9766b9de209b6adac02'),
    ('public.fn_club_referral_owner_overview(uuid)', '2b9da3d9da43cfe8b20e53bafc91dec8')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'owners-earn-no-referral-rake-20261224: post-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: smarter_private.settle_one_club_referrer_rake
-- @probe-for: smarter_private.notify_upline_verification_status
-- @probe-for: public.fn_club_referral_rake_summary
-- @probe-for: public.fn_club_referral_owner_overview
DO $verify$
DECLARE n constant uuid := '00000000-0000-4000-8000-00000000dead';
BEGIN
  BEGIN
  IF (smarter_private.settle_one_club_referrer_rake(n, n, 'manual_claim', NULL) ->> 'code') IS DISTINCT FROM 'club_not_found'
     OR smarter_private.notify_upline_verification_status(n, n, n, 'phone_unverified', 'x') IS DISTINCT FROM false
     OR COALESCE((public.fn_club_referral_rake_summary(NULL) ->> 'success')::boolean, true)
     OR COALESCE((public.fn_club_referral_owner_overview(NULL) ->> 'success')::boolean, true) THEN
    RAISE EXCEPTION 'verify: an unknown club was given an answer';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $verify$;

COMMIT;
