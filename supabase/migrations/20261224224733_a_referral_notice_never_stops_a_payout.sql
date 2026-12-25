-- 20261224224733_a_referral_notice_never_stops_a_payout.sql
--
-- A REFERRAL NOTICE NEVER DECIDES WHETHER A PAYOUT HAPPENS.
--
-- 20261224161734 made referral notices arrive by writing them through
-- fn_raise_notification. That writes public.notifications, whose user_id has a
-- foreign key, and it does not swallow an error as fn_club_invite_notify did.
-- club_members.invited_by has no foreign key. So one notice that could not be
-- written undid the referral payment it was about, and one deleted upline undid
-- the whole batch of verification notices. Found in the review of #14264, whose
-- migration landed in #14313 without the correction. No payout has run since.
--
-- THE CHANGE: each notice is written in its own block. A failure undoes the
-- notice alone and is warned about; lock conflicts and timeouts still propagate.
-- The batch skips an upline whose account is gone. No amount, rate, recipient
-- or ledger row changes. This file pays nobody and notifies nobody.
--
-- Built on 20261224223152, which sends these notices to player referrers only;
-- it installs first and its rule is kept.
--
-- ROLLBACK (a new migration): restore the bodies from 20261224161734 and 20261224223152.
-- @replaces-md5: smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)=2f3be71cfa208709699ef42bcab65989
-- @replaces-md5: smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)=cee87633c058e77bcb6ceac0644151ae
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=49ced3e5a4297467a841011477da37a4
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch Sends notices; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @live-proof: position('THE_NOTICE_NEVER_DECIDES_THE_PAYMENT_20261224' in pg_get_functiondef('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)', '2f3be71cfa208709699ef42bcab65989'),
    ('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)', 'cee87633c058e77bcb6ceac0644151ae'),
    ('smarter_private.notify_unverified_referrals_batch(integer,uuid)', '49ced3e5a4297467a841011477da37a4')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'referral-notice-never-stops-a-payout: pre-image drift on %: got %',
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
        -- THE_NOTICE_NEVER_DECIDES_THE_PAYMENT_20261224
        BEGIN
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
        EXCEPTION WHEN OTHERS THEN
          IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
          RAISE WARNING 'referral rakeback notice for % failed: %', v_dl_uid, SQLERRM;
        END;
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
    -- THE_NOTICE_NEVER_DECIDES_THE_PAYMENT_20261224
    BEGIN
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
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
      RAISE WARNING 'referral rakeback notice for % failed: %', p_referrer_id, SQLERRM;
    END;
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

  -- REFERRAL_NOTICES_ARE_FOR_PLAYERS_20261224 (Dan): no owner, co-owner, admin
  -- or agent of any level is told about a referral bonus.
  IF NOT smarter_private.referral_notice_is_for_player(p_upline_id) THEN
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
EXCEPTION WHEN OTHERS THEN
  -- One notice that cannot be delivered (an upline whose account is gone) undoes
  -- its own ledger row and never stops the other notices or a payout.
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
  RAISE WARNING 'referral verification notice for % failed: %', p_upline_id, SQLERRM;
  RETURN false;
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
         AND smarter_private.referral_notice_is_for_player(cm.invited_by)
         AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
      UNION
      -- 10-chip Midway referral attributions
      SELECT ra.club_id, ra.inviter_id AS upline_id, ra.user_id AS downline_id, 'midway_10_chip_bonus'::text AS src
        FROM public.club_invite_attributions ra
       WHERE ra.club_id IS NOT NULL
         AND ra.inviter_id IS NOT NULL
         AND ra.inviter_id <> ra.user_id
         AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = ra.club_id AND c.owner_id = ra.inviter_id)
         AND smarter_private.referral_notice_is_for_player(ra.inviter_id)
         AND (p_club_filter IS NULL OR ra.club_id = p_club_filter)
    ),
    evaluated AS (
      SELECT c.club_id, c.upline_id, c.downline_id, c.src,
             v.phone_verified, v.email_verified, v.fully_verified
        FROM candidates c
        CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(c.downline_id) v
       -- invited_by has no foreign key: a deleted upline can be told nothing.
       WHERE EXISTS (SELECT 1 FROM public.profiles up WHERE up.id = c.upline_id)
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

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid)', 'dfef3b9c3bb0e2dca7878afd497b7ecd'),
    ('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)', 'e38879564259827776ccf066361dcd75'),
    ('smarter_private.notify_unverified_referrals_batch(integer,uuid)', 'a707d749311b511c9ba7879132d4fbfa')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'referral-notice-never-stops-a-payout: post-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: smarter_private.settle_one_club_referrer_rake
-- @probe-for: smarter_private.notify_upline_verification_status
DO $verify$
DECLARE n constant uuid := '00000000-0000-4000-8000-00000000dead';
BEGIN
  BEGIN
  IF (smarter_private.settle_one_club_referrer_rake(n, n, 'manual_claim', NULL) ->> 'code') IS DISTINCT FROM 'club_not_found'
     OR smarter_private.notify_upline_verification_status(n, n, n, 'phone_unverified', 'x') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'verify: an unknown club was given an answer';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $verify$;

COMMIT;
