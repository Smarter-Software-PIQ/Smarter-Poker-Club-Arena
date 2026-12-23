-- ============================================================================
-- Migration: 20261223045000_club_referral_rake_v3_owner_approval_protection_and_parity.sql
-- Purpose:
--   Hardened v3 Club Referral Rakeback, Agent Upgrade & Verification Parity:
--   1. Club Owner 1-Tap Approve/Decline for 4-Referral 40% Agent requests
--      (fn_review_club_referral_agent_request): runs pre-promotion 20%
--      settlement, creates 40% agent via fn_create_agent, attaches referred
--      players under the new agent, and notifies the player.
--   2. Club Owner Referral Overview & Monday Dry-Run Preview
--      (fn_club_referral_owner_overview): pending agent requests, club
--      treasury vs. upcoming Monday liability, treasury shortfall, total paid,
--      and dry-run payout preview.
--   3. Anti-Bait-and-Switch on Downline Split Reductions + Default Split Preset
--      (club_referral_default_splits + fn_set_club_referral_default_downline_rakeback):
--      lowering a downline split settles accrued verified rake at the prior
--      split first and notifies the downline of the change.
--   4. Verified-Only 4-Referral Agent Goal + Shared-Phone Anti-Self-Referral
--      Guardrail (via ca_signup_promo_verified_phones).
--   5. Email-Unverified Alert Parity + Rate-Limited 24h Upline Remind Nudge
--      (fn_nudge_club_referral_verification) + Verified-Unlock Notice.
--   6. Monday Auto-Payout Receipt Notifications (upline & downline) +
--      Club Owner Treasury Shortfall Alert on Monday settlement failure.
--   7. Downline Player Rakeback View (fn_club_referral_my_downline_rakeback)
--      + 24-Hour Grace Window for Missed Referral Code
--      (fn_attach_missed_club_referral_code).
--
-- @live-proof: to_regclass('public.club_referral_default_splits') IS NOT NULL
-- @live-proof: to_regprocedure('smarter_private.users_share_verified_phone(uuid,uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_set_club_referral_default_downline_rakeback(uuid,numeric)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_review_club_referral_agent_request(uuid,text,text)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_club_referral_owner_overview(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_club_referral_my_downline_rakeback(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_nudge_club_referral_verification(uuid,uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_attach_missed_club_referral_code(uuid,text)') IS NOT NULL
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Schema: Default Downline Split Preset + Widened Mode/Notice Checks
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.club_referral_default_splits (
  club_id           uuid          NOT NULL,
  referrer_id       uuid          NOT NULL,
  default_share_pct numeric(5,2)  NOT NULL CHECK (default_share_pct >= 0 AND default_share_pct <= 50),
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, referrer_id)
);

COMMENT ON TABLE public.club_referral_default_splits IS
  'Optional default downline rakeback split (0-50% of the referrer''s 20% share) applied to referred players who do not have a per-player override.';

ALTER TABLE public.club_referral_default_splits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_default_splits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_default_splits TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_default_splits_select_own ON public.club_referral_default_splits;
CREATE POLICY club_referral_default_splits_select_own
  ON public.club_referral_default_splits
  FOR SELECT
  TO authenticated
  USING (referrer_id = (SELECT auth.uid()));

ALTER TABLE public.club_referral_rake_payouts
  DROP CONSTRAINT IF EXISTS club_referral_rake_payouts_payout_mode_check;
ALTER TABLE public.club_referral_rake_payouts
  ADD CONSTRAINT club_referral_rake_payouts_payout_mode_check
  CHECK (payout_mode IN ('monday_auto', 'manual_claim', 'pre_promotion', 'split_reduction')) NOT VALID;
ALTER TABLE public.club_referral_rake_payouts
  VALIDATE CONSTRAINT club_referral_rake_payouts_payout_mode_check;

ALTER TABLE public.club_referral_verification_notices
  DROP CONSTRAINT IF EXISTS club_referral_verification_notices_notice_kind_check;
ALTER TABLE public.club_referral_verification_notices
  ADD CONSTRAINT club_referral_verification_notices_notice_kind_check
  CHECK (notice_kind IN ('phone_unverified', 'email_unverified', 'upline_nudge_24h', 'verified_unlock')) NOT VALID;
ALTER TABLE public.club_referral_verification_notices
  VALIDATE CONSTRAINT club_referral_verification_notices_notice_kind_check;

-- Register money-touching browser RPCs before CREATE.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT v.proname, v.status, v.notes
FROM (VALUES
  ('fn_review_club_referral_agent_request', 'approved',
   'Runs pre-promotion 20% referral settlement and creates 40% club agent on owner approval'),
  ('fn_set_club_referral_downline_rakeback', 'approved',
   'Settles accrued verified rake at prior split before lowering a downline rakeback share')
) AS v(proname, status, notes)
WHERE NOT EXISTS (
  SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = v.proname
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Anti-Self-Referral Shared-Phone Check + Verification Notification Helper
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION smarter_private.users_share_verified_phone(
  p_user_a uuid,
  p_user_b uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_user_a IS NULL OR p_user_b IS NULL THEN false
    WHEN p_user_a = p_user_b THEN true
    ELSE EXISTS (
      SELECT 1
        FROM public.ca_signup_promo_verified_phones pa
        JOIN public.ca_signup_promo_verified_phones pb
          ON pb.phone_hash = pa.phone_hash
       WHERE pa.user_id = p_user_a
         AND pb.user_id = p_user_b
    )
  END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.users_share_verified_phone(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.users_share_verified_phone(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.notify_upline_verification_status(
  p_club_id     uuid,
  p_upline_id   uuid,
  p_downline_id uuid,
  p_notice_kind text,
  p_source      text DEFAULT 'club_referral_rake'
)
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

  PERFORM public.fn_club_invite_notify(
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

REVOKE ALL ON FUNCTION smarter_private.notify_upline_verification_status(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notify_upline_verification_status(uuid, uuid, uuid, text, text) TO service_role;

-- Update hourly batch notifier to cover phone_unverified, email_unverified, and verified_unlock.
CREATE OR REPLACE FUNCTION smarter_private.notify_unverified_referrals_batch(
  p_limit       integer DEFAULT 250,
  p_club_filter uuid    DEFAULT NULL
)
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
         AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
      UNION
      -- 10-chip Midway referral attributions
      SELECT ra.club_id, ra.inviter_id AS upline_id, ra.user_id AS downline_id, 'midway_10_chip_bonus'::text AS src
        FROM public.club_invite_attributions ra
       WHERE ra.club_id IS NOT NULL
         AND ra.inviter_id IS NOT NULL
         AND ra.inviter_id <> ra.user_id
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

REVOKE ALL ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Hardened Atomic Settlement Engine (Default Split, Shared-Phone Guard,
--    Pre-Promotion / Split-Reduction Modes, & Monday Receipt Notifications)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION smarter_private.settle_one_club_referrer_rake(
  p_club_id     uuid,
  p_referrer_id uuid,
  p_mode        text DEFAULT 'manual_claim',
  p_actor       uuid DEFAULT NULL
)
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
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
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
        PERFORM public.fn_club_invite_notify(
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
    PERFORM public.fn_club_invite_notify(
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

REVOKE ALL ON FUNCTION smarter_private.settle_one_club_referrer_rake(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.settle_one_club_referrer_rake(uuid, uuid, text, uuid) TO service_role;

-- Update Monday settlement runner to alert club owners on treasury shortfall.
CREATE OR REPLACE FUNCTION smarter_private.settle_club_referral_rake_monday(p_club_filter uuid DEFAULT NULL)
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
BEGIN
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
        IF (v_res ->> 'code') = 'insufficient_club_treasury'
           AND NOT (v_pair.club_id = ANY (v_alerted_clubs))
           AND (v_res ->> 'club_owner_id') IS NOT NULL THEN
          v_alerted_clubs := array_append(v_alerted_clubs, v_pair.club_id);
          v_shortfall_alerts := v_shortfall_alerts + 1;
          PERFORM public.fn_club_invite_notify(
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
      RAISE WARNING 'settle_club_referral_rake_monday(%, %) failed: %', v_pair.club_id, v_pair.referrer_id, SQLERRM;
    END;
  END LOOP;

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
GRANT EXECUTE ON FUNCTION smarter_private.settle_club_referral_rake_monday(uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Updated Browser Summary RPC (Verified-Only 4-Referral Goal, Default Split,
--    Club Owner Flag, Detailed Payout History, Shared-Phone & Nudge Metadata)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_club_referral_rake_summary(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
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
      round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * 0.20, 2)::numeric(18,2) AS earned_20pct,
      GREATEST(0, round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * 0.20 - COALESCE(pb.gross_paid, 0), 2))::numeric(18,2) AS unsettled_20pct,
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

  v_total_earned := round(v_total_rake * 0.20, 2);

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
    'rate_pct', 20,
    'is_agent', v_is_active_agent,
    'is_owner_or_admin', v_is_owner_or_admin,
    'is_diamond_club', v_is_diamond_club,
    'eligible', (NOT v_is_active_agent AND NOT v_is_diamond_club AND COALESCE(v_ref_ver.fully_verified, false)),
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Anti-Bait-and-Switch Downline Split Update + Default Split Preset
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_set_club_referral_downline_rakeback(
  p_club_id uuid,
  p_referee_id uuid,
  p_share_pct numeric
)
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
    PERFORM public.fn_club_invite_notify(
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

REVOKE ALL ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid, uuid, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_set_club_referral_default_downline_rakeback(
  p_club_id uuid,
  p_share_pct numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   uuid := (SELECT auth.uid());
  v_share numeric(5,2);
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before saving your default split.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL OR p_share_pct IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_args', 'error', 'Club ID and share percentage are required.');
  END IF;

  IF p_share_pct < 0 OR p_share_pct > 50 THEN
    RETURN jsonb_build_object('success', false, 'code', 'out_of_range', 'error', 'Default downline rakeback must be between 0% and 50% of your 20% share.');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = v_uid AND cm.status IN ('active', 'approved', 'automatic')
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  v_share := round(p_share_pct, 2);

  INSERT INTO public.club_referral_default_splits (club_id, referrer_id, default_share_pct, updated_at)
  VALUES (p_club_id, v_uid, v_share, now())
  ON CONFLICT (club_id, referrer_id)
  DO UPDATE SET default_share_pct = EXCLUDED.default_share_pct, updated_at = now();

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'default_downline_share_pct', v_share,
    'default_downline_effective_pct', round(20.0 * (v_share / 100.0), 2)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_referral_default_downline_rakeback(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_referral_default_downline_rakeback(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Verified-Only 4-Referral Agent Request + Club Owner 1-Tap Approve/Decline
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_request_club_agent_from_referrals(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid              uuid := (SELECT auth.uid());
  v_club             record;
  v_verified_count   integer := 0;
  v_req_id           uuid;
  v_caller_name      text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before requesting Agent status.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT id, name, owner_id INTO v_club FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = v_uid AND cm.status IN ('active', 'approved', 'automatic')
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = v_uid AND a.status = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_agent', 'error', 'You are already an active agent in this club.');
  END IF;

  -- Require 4+ email-and-phone-verified, non-shared-phone referrals.
  SELECT COUNT(*)::integer
    INTO v_verified_count
    FROM public.club_members cm
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(cm.user_id) v
   WHERE cm.club_id = p_club_id
     AND cm.invited_by = v_uid
     AND cm.user_id <> v_uid
     AND v.fully_verified IS TRUE
     AND NOT smarter_private.users_share_verified_phone(v_uid, cm.user_id);

  IF v_verified_count < 4 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'goal_not_reached',
      'error', 'Refer at least 4 email- and phone-verified players to unlock the 40% Agent request.',
      'verified_referral_count', v_verified_count,
      'target', 4
    );
  END IF;

  SELECT id INTO v_req_id
    FROM public.club_referral_agent_requests
   WHERE club_id = p_club_id AND user_id = v_uid AND status = 'pending';

  IF v_req_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_pending', true,
      'request_id', v_req_id,
      'status', 'pending',
      'requested_commission_rate', 0.4000
    );
  END IF;

  INSERT INTO public.club_referral_agent_requests (
    club_id, user_id, referral_count_at_request, requested_commission_rate, status
  ) VALUES (
    p_club_id, v_uid, v_verified_count, 0.4000, 'pending'
  ) RETURNING id INTO v_req_id;

  SELECT COALESCE(NULLIF(btrim(username), ''), 'A Club Member')
    INTO v_caller_name
    FROM public.profiles
   WHERE id = v_uid;

  IF v_club.owner_id IS NOT NULL AND v_club.owner_id <> v_uid THEN
    PERFORM public.fn_club_invite_notify(
      v_club.owner_id,
      'agent_upgrade_request',
      'Agent Request (40%): ' || COALESCE(v_caller_name, 'Club Member'),
      COALESCE(v_caller_name, 'A Club Member') || ' Referred ' || v_verified_count::text
        || ' Verified Players To ' || COALESCE(v_club.name, 'Your Club')
        || ' And Requested Agent Status At 40% Commission.',
      '/hub/club-arena/clubs/' || p_club_id::text || '/agents',
      jsonb_build_object(
        'request_id', v_req_id,
        'club_id', p_club_id,
        'requester_id', v_uid,
        'referral_count', v_verified_count,
        'requested_commission_rate', 0.4000
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'already_pending', false,
    'request_id', v_req_id,
    'status', 'pending',
    'referral_count', v_verified_count,
    'requested_commission_rate', 0.4000
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_request_club_agent_from_referrals(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_request_club_agent_from_referrals(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_review_club_referral_agent_request(
  p_request_id  uuid,
  p_decision    text,
  p_review_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_req               record;
  v_club              record;
  v_settle_res        jsonb := NULL;
  v_create_res        jsonb := NULL;
  v_agent_id          uuid := NULL;
  v_attached_count    integer := 0;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before reviewing agent requests.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_request_id IS NULL OR p_decision NOT IN ('approved', 'declined') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Valid request ID and decision (approved or declined) are required.');
  END IF;

  SELECT * INTO v_req
    FROM public.club_referral_agent_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'request_not_found', 'error', 'Agent request not found.');
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_reviewed', 'error', 'This agent request has already been reviewed.', 'status', v_req.status);
  END IF;

  SELECT id, name, owner_id INTO v_club FROM public.clubs WHERE id = v_req.club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT (
    v_club.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_req.club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only club owners and admins can review agent requests.');
  END IF;

  IF p_decision = 'declined' THEN
    UPDATE public.club_referral_agent_requests
       SET status = 'declined',
           reviewed_by = v_uid,
           reviewed_at = now(),
           review_note = NULLIF(btrim(p_review_note), '')
     WHERE id = p_request_id;

    PERFORM public.fn_club_invite_notify(
      v_req.user_id,
      'agent_upgrade_declined',
      '40% Agent Request Update',
      'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club') || ' Was Declined.'
        || CASE WHEN NULLIF(btrim(p_review_note), '') IS NOT NULL THEN ' Note: ' || btrim(p_review_note) ELSE '' END,
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
      jsonb_build_object('request_id', p_request_id, 'club_id', v_req.club_id, 'status', 'declined')
    );

    RETURN jsonb_build_object(
      'success', true,
      'request_id', p_request_id,
      'status', 'declined'
    );
  END IF;

  -- Approved path:
  -- 1) Pre-promotion settlement so zero accrued 20% referral chips are stranded.
  v_settle_res := smarter_private.settle_one_club_referrer_rake(
    v_req.club_id, v_req.user_id, 'pre_promotion', v_uid
  );

  -- 2) Promote member to 40% Agent via canonical fn_create_agent (prepaid, 0 credit line).
  SELECT id INTO v_agent_id
    FROM public.agents
   WHERE club_id = v_req.club_id AND user_id = v_req.user_id;

  IF v_agent_id IS NULL THEN
    v_create_res := public.fn_create_agent(
      v_req.user_id,
      v_req.club_id,
      'agent',
      NULL,
      v_req.requested_commission_rate,
      0.0000,
      0,
      true
    );
    IF NOT COALESCE((v_create_res ->> 'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'agent_create_failed',
        'error', COALESCE(v_create_res ->> 'error', 'Could not promote player to agent.')
      );
    END IF;
    SELECT id INTO v_agent_id
      FROM public.agents
     WHERE club_id = v_req.club_id AND user_id = v_req.user_id;
  ELSE
    UPDATE public.agents
       SET status = 'active',
           commission_rate = GREATEST(commission_rate, v_req.requested_commission_rate),
           updated_at = now()
     WHERE id = v_agent_id;
  END IF;

  -- 3) Automatically attach all referred players under this newly promoted Agent.
  IF v_agent_id IS NOT NULL THEN
    UPDATE public.club_members
       SET agent_id = v_agent_id,
           updated_at = now()
     WHERE club_id = v_req.club_id
       AND invited_by = v_req.user_id
       AND user_id <> v_req.user_id
       AND agent_id IS NULL;
    GET DIAGNOSTICS v_attached_count = ROW_COUNT;
  END IF;

  UPDATE public.club_referral_agent_requests
     SET status = 'approved',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_note = NULLIF(btrim(p_review_note), '')
   WHERE id = p_request_id;

  PERFORM public.fn_club_invite_notify(
    v_req.user_id,
    'agent_upgrade_approved',
    'Welcome To 40% Agent Status!',
    'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club')
      || ' Was Approved! ' || v_attached_count::text || ' Referred Players Were Attached Under You.',
    '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
    jsonb_build_object(
      'request_id', p_request_id,
      'club_id', v_req.club_id,
      'agent_id', v_agent_id,
      'attached_players', v_attached_count,
      'commission_rate', v_req.requested_commission_rate
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'status', 'approved',
    'agent_id', v_agent_id,
    'attached_players', v_attached_count,
    'pre_promotion_settled', COALESCE((v_settle_res ->> 'success')::boolean, false),
    'pre_promotion_amount', COALESCE((v_settle_res ->> 'amount')::numeric, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_review_club_referral_agent_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_review_club_referral_agent_request(uuid, text, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Club Owner Overview & Monday Dry-Run Preview RPC
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_club_referral_owner_overview(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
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
    'upcoming_payouts', v_upcoming_payouts
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_owner_overview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_owner_overview(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Downline Player Rakeback View + 24h Nudge + 24h Missed Referral Code
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_club_referral_my_downline_rakeback(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid                uuid := (SELECT auth.uid());
  v_member             record;
  v_ver                record;
  v_referrer_name      text := NULL;
  v_share_pct          numeric(5,2) := 0;
  v_fee_start          date := public.fn_ca_fee_counting_start();
  v_my_rake            numeric(18,2) := 0;
  v_gross_paid         numeric(18,2) := 0;
  v_total_received     numeric(18,2) := 0;
  v_unsettled_20pct    numeric(18,2) := 0;
  v_pending_my_share   numeric(18,2) := 0;
  v_recent_payouts     jsonb := '[]'::jsonb;
  v_can_attach_code    boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT cm.invited_by, COALESCE(cm.joined_at, cm.created_at) AS joined_at, cm.status
    INTO v_member
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Club membership required.');
  END IF;

  SELECT * INTO v_ver FROM smarter_private.user_email_and_phone_verified(v_uid);

  IF v_member.invited_by IS NULL THEN
    v_can_attach_code := (
      v_member.joined_at >= now() - interval '24 hours'
      AND NOT EXISTS (
        SELECT 1 FROM public.ca_club_rake_daily_user d
         WHERE d.club_id = p_club_id AND d.user_id = v_uid AND COALESCE(d.rake_cents, 0) > 0
      )
    );
    RETURN jsonb_build_object(
      'success', true,
      'has_referrer', false,
      'can_attach_missed_code', v_can_attach_code,
      'phone_verified', COALESCE(v_ver.phone_verified, false),
      'email_verified', COALESCE(v_ver.email_verified, false),
      'fully_verified', COALESCE(v_ver.fully_verified, false)
    );
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Your Referrer')
    INTO v_referrer_name
    FROM public.profiles p
   WHERE p.id = v_member.invited_by;

  SELECT COALESCE(sp.rakeback_share_pct, ds.default_share_pct, 0)
    INTO v_share_pct
    FROM (SELECT 1) one
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = v_member.invited_by AND sp.referee_id = v_uid
    LEFT JOIN public.club_referral_default_splits ds
      ON ds.club_id = p_club_id AND ds.referrer_id = v_member.invited_by;
  v_share_pct := COALESCE(v_share_pct, 0);

  SELECT round(
    COALESCE((SELECT SUM(d.rake_cents)::numeric / 100.0 FROM public.ca_club_rake_daily_user d
               WHERE d.club_id = p_club_id AND d.user_id = v_uid AND d.day >= v_fee_start), 0)
    + COALESCE((SELECT SUM(s.rake_credit)::numeric FROM public.accounting_tournament_fee_sources s
                 WHERE s.club_id = p_club_id AND s.player_id = v_uid), 0),
    2
  ) INTO v_my_rake;

  SELECT round(COALESCE(SUM(gross_20pct_amount), 0), 2),
         round(COALESCE(SUM(referee_amount), 0), 2)
    INTO v_gross_paid, v_total_received
    FROM public.club_referral_rake_payouts
   WHERE club_id = p_club_id AND referrer_id = v_member.invited_by AND referee_id = v_uid;

  v_unsettled_20pct := GREATEST(0, round(v_my_rake * 0.20 - v_gross_paid, 2));
  v_pending_my_share := round(v_unsettled_20pct * (v_share_pct / 100.0), 2);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'payout_mode', p.payout_mode,
        'amount', p.referee_amount,
        'downline_share_pct', p.downline_share_pct,
        'created_at', p.created_at
      )
      ORDER BY p.created_at DESC
    ),
    '[]'::jsonb
  )
    INTO v_recent_payouts
    FROM (
      SELECT id, payout_mode, referee_amount, downline_share_pct, created_at
        FROM public.club_referral_rake_payouts
       WHERE club_id = p_club_id AND referee_id = v_uid AND referee_amount > 0
       ORDER BY created_at DESC
       LIMIT 10
    ) p;

  RETURN jsonb_build_object(
    'success', true,
    'has_referrer', true,
    'can_attach_missed_code', false,
    'referrer_username', v_referrer_name,
    'downline_share_pct', v_share_pct,
    'downline_effective_pct', round(20.0 * (v_share_pct / 100.0), 2),
    'phone_verified', COALESCE(v_ver.phone_verified, false),
    'email_verified', COALESCE(v_ver.email_verified, false),
    'fully_verified', COALESCE(v_ver.fully_verified, false),
    'pending_amount', v_pending_my_share,
    'total_received', v_total_received,
    'recent_payouts', v_recent_payouts
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_my_downline_rakeback(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_my_downline_rakeback(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_nudge_club_referral_verification(
  p_club_id    uuid,
  p_referee_id uuid
)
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

  PERFORM public.fn_club_invite_notify(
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

REVOKE ALL ON FUNCTION public.fn_nudge_club_referral_verification(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_nudge_club_referral_verification(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_attach_missed_club_referral_code(
  p_club_id       uuid,
  p_referral_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid         uuid := (SELECT auth.uid());
  v_code        text := NULLIF(btrim(p_referral_code), '');
  v_member      record;
  v_referrer_id uuid;
  v_ref_name    text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before attaching a referral code.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL OR v_code IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_args', 'error', 'Club ID and referral code are required.');
  END IF;

  SELECT cm.invited_by, COALESCE(cm.joined_at, cm.created_at) AS joined_at
    INTO v_member
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  IF v_member.invited_by IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_attached', 'error', 'You already have a referrer attached in this club.');
  END IF;

  IF v_member.joined_at < now() - interval '24 hours' THEN
    RETURN jsonb_build_object('success', false, 'code', 'grace_window_expired', 'error', 'Missed referral codes can only be added within 24 hours of joining.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ca_club_rake_daily_user d
     WHERE d.club_id = p_club_id AND d.user_id = v_uid AND COALESCE(d.rake_cents, 0) > 0
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_played_rake', 'error', 'Missed referral codes can only be added before playing raked hands.');
  END IF;

  SELECT p.id, p.username
    INTO v_referrer_id, v_ref_name
    FROM public.profiles p
    JOIN public.club_members rm
      ON rm.club_id = p_club_id AND rm.user_id = p.id
     AND rm.status IN ('active', 'approved', 'automatic')
   WHERE lower(btrim(p.username)) = lower(v_code)
   LIMIT 1;

  IF v_referrer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'referrer_not_found', 'error', 'No active member in this club matched that referral code.');
  END IF;

  IF v_referrer_id = v_uid OR smarter_private.users_share_verified_phone(v_referrer_id, v_uid) THEN
    RETURN jsonb_build_object('success', false, 'code', 'self_referral_blocked', 'error', 'You cannot attach yourself or a shared phone account as your referrer.');
  END IF;

  UPDATE public.club_members
     SET invited_by = v_referrer_id,
         updated_at = now()
   WHERE club_id = p_club_id AND user_id = v_uid AND invited_by IS NULL;

  RETURN jsonb_build_object(
    'success', true,
    'referrer_id', v_referrer_id,
    'referrer_username', COALESCE(NULLIF(btrim(v_ref_name), ''), 'Player')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_attach_missed_club_referral_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_attach_missed_club_referral_code(uuid, text) TO authenticated;

-- Update on-open unverified check to cover both phone_unverified and email_unverified.
CREATE OR REPLACE FUNCTION public.fn_club_referral_check_unverified(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  uuid := (SELECT auth.uid());
  v_row  record;
  v_sent integer := 0;
BEGIN
  IF v_uid IS NULL OR p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'sent', 0);
  END IF;

  FOR v_row IN
    WITH my_refs AS (
      SELECT cm.user_id AS downline_id, 'club_referral_rake'::text AS src
        FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.invited_by = v_uid AND cm.user_id <> v_uid
      UNION
      SELECT ra.user_id AS downline_id, 'midway_10_chip_bonus'::text AS src
        FROM public.club_invite_attributions ra
       WHERE ra.club_id = p_club_id AND ra.inviter_id = v_uid AND ra.user_id <> v_uid
    )
    SELECT r.downline_id, r.src,
           CASE WHEN NOT v.phone_verified THEN 'phone_unverified' ELSE 'email_unverified' END AS notice_kind
      FROM my_refs r
      CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(r.downline_id) v
     WHERE NOT v.fully_verified
  LOOP
    IF smarter_private.notify_upline_verification_status(
      p_club_id, v_uid, v_row.downline_id, v_row.notice_kind, v_row.src
    ) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'sent', v_sent);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_check_unverified(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_check_unverified(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Self-Probes for Every SECURITY DEFINER Function Before COMMIT
-- ─────────────────────────────────────────────────────────────────────────────

-- @probe-for: smarter_private.users_share_verified_phone
DO $$
DECLARE v_b boolean;
BEGIN
  v_b := smarter_private.users_share_verified_phone(NULL::uuid, NULL::uuid);
  IF v_b IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe failed for users_share_verified_phone';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: smarter_private.notify_upline_verification_status
DO $$
DECLARE v_b boolean;
BEGIN
  v_b := smarter_private.notify_upline_verification_status(NULL::uuid, NULL::uuid, NULL::uuid, 'phone_unverified', 'probe');
  IF v_b IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe failed for notify_upline_verification_status';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: smarter_private.notify_unverified_referrals_batch
DO $$
DECLARE v_n integer;
BEGIN
  v_n := smarter_private.notify_unverified_referrals_batch(1, '00000000-0000-0000-0000-000000000000'::uuid);
  IF v_n IS NULL OR v_n < 0 THEN
    RAISE EXCEPTION 'probe failed for notify_unverified_referrals_batch';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: smarter_private.settle_one_club_referrer_rake
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := smarter_private.settle_one_club_referrer_rake(NULL::uuid, NULL::uuid, 'manual_claim', NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for settle_one_club_referrer_rake';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: smarter_private.settle_club_referral_rake_monday
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := smarter_private.settle_club_referral_rake_monday('00000000-0000-0000-0000-000000000000'::uuid);
  IF v_res IS NULL OR NOT (v_res ? 'settled') THEN
    RAISE EXCEPTION 'probe failed for settle_club_referral_rake_monday';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_club_referral_rake_summary
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_rake_summary(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_club_referral_rake_summary';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_set_club_referral_downline_rakeback
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_set_club_referral_downline_rakeback(NULL::uuid, NULL::uuid, 0);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_set_club_referral_downline_rakeback';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_set_club_referral_default_downline_rakeback
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_set_club_referral_default_downline_rakeback(NULL::uuid, 0);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_set_club_referral_default_downline_rakeback';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_request_club_agent_from_referrals
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_request_club_agent_from_referrals(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_request_club_agent_from_referrals';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_review_club_referral_agent_request
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_review_club_referral_agent_request(NULL::uuid, 'approved', NULL);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_review_club_referral_agent_request';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_club_referral_owner_overview
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_owner_overview(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_club_referral_owner_overview';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_club_referral_my_downline_rakeback
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_my_downline_rakeback(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_club_referral_my_downline_rakeback';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_nudge_club_referral_verification
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_nudge_club_referral_verification(NULL::uuid, NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_nudge_club_referral_verification';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_attach_missed_club_referral_code
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_attach_missed_club_referral_code(NULL::uuid, NULL::text);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_attach_missed_club_referral_code';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

-- @probe-for: public.fn_club_referral_check_unverified
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_check_unverified(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) <> false THEN
    RAISE EXCEPTION 'probe failed for fn_club_referral_check_unverified';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $$;

COMMIT;
