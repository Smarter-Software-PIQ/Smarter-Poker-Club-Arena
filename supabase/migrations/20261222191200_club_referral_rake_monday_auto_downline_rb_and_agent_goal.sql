-- 20261222191200_club_referral_rake_monday_auto_downline_rb_and_agent_goal.sql
--
-- Owner direction (2026-12-22):
--   1. Automate 20% club referral rake settlement every Monday morning as part
--      of the automatic Monday morning rakeback cycle, with referred players
--      permanently attached via club_members.invited_by.
--   2. Agent Goal Target: once a non-agent player has referred 4 or more
--      players in a club, they unlock a one-tap request to become a Club Agent
--      at 40% commission (0.4000), notifying the club owner.
--   3. Downline Rakeback Split: a non-agent referrer receiving the 20% share
--      may assign 0% to 50% of their 20% share (0% to 10% of gross rake) as
--      rakeback to each attached downline player, paid automatically every
--      Monday morning (or when claimed) from the same 20% pool.
--   4. Email & Phone Verification Gate + Upline Reminder: NO player receives
--      referral rakeback until BOTH their email AND phone number are verified.
--      If an attached downline player has not verified their phone number,
--      their upline receives a deduplicated notification
--      "<Player> Hasn't Verified Their Phone Number Yet" covering BOTH the
--      20% club referral rake share and the 10-chip Midway referral bonus.
--
-- periodic-work: owner explicitly ordered automated Monday morning referral
-- rakeback settlement (ca-club-referral-rake-monday-auto at 20 10 * * 1) and
-- deduplicated upline phone-verification reminders for unverified referrals
-- (ca-referral-unverified-phone-notice-hourly at 37 * * * *). Neither is a
-- compensation or repair loop; both are product-defined schedules outside the
-- :50-:03 top-of-hour break window.
--
-- LOCKS: creates 4 new tables (zero FKs onto hot tables), registers money
-- helpers in ca_money_rpc_registry, creates/replaces referral RPCs, and
-- schedules 2 pg_cron jobs. Zero DDL locks on hot game or money tables.
--
-- @live-proof: to_regclass('public.club_referral_rakeback_splits') IS NOT NULL
-- @live-proof: to_regclass('public.club_referral_agent_requests') IS NOT NULL
-- @live-proof: to_regclass('public.club_referral_rake_payouts') IS NOT NULL
-- @live-proof: to_regclass('public.club_referral_verification_notices') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_money_rpc_registry WHERE proname = 'settle_one_club_referrer_rake' AND status = 'approved')
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_money_rpc_registry WHERE proname = 'settle_club_referral_rake_monday' AND status = 'approved')
-- @live-proof: to_regprocedure('public.fn_set_club_referral_downline_rakeback(uuid,uuid,numeric)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_request_club_agent_from_referrals(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_club_referral_check_unverified(uuid)') IS NOT NULL
-- @live-proof: strpos(pg_get_functiondef('public.fn_claim_club_referral_rake(uuid)'::regprocedure), 'IF NOT public.fn_caller_session_is_live() THEN') > 0
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-club-referral-rake-monday-auto' AND schedule = '20 10 * * 1')
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-referral-unverified-phone-notice-hourly' AND schedule = '37 * * * *')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Tables (zero FKs onto hot tables; explicit REVOKE ALL + RLS)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.club_referral_rakeback_splits (
  club_id            uuid          NOT NULL,
  referrer_id        uuid          NOT NULL,
  referee_id         uuid          NOT NULL CHECK (referrer_id <> referee_id),
  rakeback_share_pct numeric(5,2)  NOT NULL DEFAULT 0
    CHECK (rakeback_share_pct >= 0 AND rakeback_share_pct <= 50 AND rakeback_share_pct = round(rakeback_share_pct, 2)),
  updated_at         timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, referrer_id, referee_id)
);

COMMENT ON TABLE public.club_referral_rakeback_splits IS
  'Per-referral downline rakeback share (0%..50% of the referrer''s 20% club referral share, i.e. 0%..10% of gross rake). Written only by fn_set_club_referral_downline_rakeback.';

ALTER TABLE public.club_referral_rakeback_splits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_rakeback_splits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_rakeback_splits TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_rakeback_splits_select_own ON public.club_referral_rakeback_splits;
CREATE POLICY club_referral_rakeback_splits_select_own
  ON public.club_referral_rakeback_splits
  FOR SELECT
  TO authenticated
  USING (referrer_id = (SELECT auth.uid()) OR referee_id = (SELECT auth.uid()));

CREATE TABLE IF NOT EXISTS public.club_referral_agent_requests (
  id                        uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id                   uuid         NOT NULL,
  user_id                   uuid         NOT NULL,
  referral_count_at_request integer      NOT NULL CHECK (referral_count_at_request >= 4),
  requested_commission_rate numeric(5,4) NOT NULL DEFAULT 0.4000 CHECK (requested_commission_rate = 0.4000),
  status                    text         NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  reviewed_by               uuid,
  reviewed_at               timestamptz,
  review_note               text,
  created_at                timestamptz  NOT NULL DEFAULT now(),
  updated_at                timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.club_referral_agent_requests IS
  'Agent upgrade requests unlocked once a non-agent player refers 4+ players in a club (40% commission target). Written only by fn_request_club_agent_from_referrals.';

CREATE UNIQUE INDEX IF NOT EXISTS idx_club_referral_agent_requests_one_pending
  ON public.club_referral_agent_requests (club_id, user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_club_referral_agent_requests_club_status
  ON public.club_referral_agent_requests (club_id, status, created_at DESC);

ALTER TABLE public.club_referral_agent_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_agent_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_agent_requests TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_agent_requests_select_own ON public.club_referral_agent_requests;
CREATE POLICY club_referral_agent_requests_select_own
  ON public.club_referral_agent_requests
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE TABLE IF NOT EXISTS public.club_referral_rake_payouts (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id            uuid,
  club_id             uuid          NOT NULL,
  referrer_id         uuid          NOT NULL,
  referee_id          uuid          NOT NULL CHECK (referrer_id <> referee_id),
  payout_mode         text          NOT NULL CHECK (payout_mode IN ('monday_auto', 'manual_claim')),
  settled_rake_amount numeric(18,2) NOT NULL CHECK (settled_rake_amount >= 0 AND settled_rake_amount = round(settled_rake_amount, 2)),
  gross_20pct_amount  numeric(15,2) NOT NULL CHECK (gross_20pct_amount > 0 AND gross_20pct_amount = round(gross_20pct_amount, 2)),
  downline_share_pct  numeric(5,2)  NOT NULL CHECK (downline_share_pct >= 0 AND downline_share_pct <= 50),
  referrer_amount     numeric(15,2) NOT NULL CHECK (referrer_amount >= 0 AND referrer_amount = round(referrer_amount, 2)),
  referee_amount      numeric(15,2) NOT NULL CHECK (referee_amount >= 0 AND referee_amount = round(referee_amount, 2)),
  referrer_ledger_id  uuid,
  referee_ledger_id   uuid,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT chk_club_referral_rake_payouts_conserved
    CHECK (round(referrer_amount + referee_amount, 2) = gross_20pct_amount)
);

COMMENT ON TABLE public.club_referral_rake_payouts IS
  'Per-referral immutable payout ledger for both Monday automatic settlement and manual 20% club referral rake claims, including downline rakeback splits.';

CREATE INDEX IF NOT EXISTS idx_club_referral_rake_payouts_club_ref
  ON public.club_referral_rake_payouts (club_id, referrer_id, referee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_club_referral_rake_payouts_referee
  ON public.club_referral_rake_payouts (club_id, referee_id, created_at DESC);

ALTER TABLE public.club_referral_rake_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_rake_payouts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_rake_payouts TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_rake_payouts_select_own ON public.club_referral_rake_payouts;
CREATE POLICY club_referral_rake_payouts_select_own
  ON public.club_referral_rake_payouts
  FOR SELECT
  TO authenticated
  USING (referrer_id = (SELECT auth.uid()) OR referee_id = (SELECT auth.uid()));

CREATE TABLE IF NOT EXISTS public.club_referral_verification_notices (
  club_id     uuid        NOT NULL,
  upline_id   uuid        NOT NULL,
  downline_id uuid        NOT NULL CHECK (upline_id <> downline_id),
  notice_kind text        NOT NULL CHECK (notice_kind IN ('phone_unverified')),
  source      text        NOT NULL,
  notified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, upline_id, downline_id, notice_kind)
);

COMMENT ON TABLE public.club_referral_verification_notices IS
  'Deduplication ledger ensuring each upline receives one "<Player> Hasn''t Verified Their Phone Number Yet" reminder per unverified referred player per club (covers both 10-chip Midway referral bonus and 20% club referral rake).';

ALTER TABLE public.club_referral_verification_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_verification_notices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_verification_notices TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_verification_notices_select_own ON public.club_referral_verification_notices;
CREATE POLICY club_referral_verification_notices_select_own
  ON public.club_referral_verification_notices
  FOR SELECT
  TO authenticated
  USING (upline_id = (SELECT auth.uid()));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Register new money-moving helpers BEFORE CREATE (DDL guard requirement)
-- ─────────────────────────────────────────────────────────────────────────────
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT v.proname, v.status, v.notes
FROM (VALUES
  ('settle_one_club_referrer_rake', 'approved',
   'Single atomic settlement engine for 20% club referral rake + up to 50% downline rakeback splits, gated on email+phone verification for both upline and downline.'),
  ('settle_club_referral_rake_monday', 'approved',
   'Automated Monday morning pg_cron settlement runner invoking settle_one_club_referrer_rake per chip club and notifying uplines of unverified downline phones.')
) AS v(proname, status, notes)
WHERE NOT EXISTS (
  SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = v.proname
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Verification & Upline Notification Helpers (smarter_private)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION smarter_private.user_email_and_phone_verified(p_user_id uuid)
RETURNS TABLE (phone_verified boolean, email_verified boolean, fully_verified boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_phone boolean := false;
  v_email boolean := false;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN QUERY SELECT false, false, false;
    RETURN;
  END IF;

  SELECT
    (p.phone_verified IS TRUE),
    (
      p.email_verified IS TRUE
      OR (
        u.email_confirmed_at IS NOT NULL
        AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple')
      )
    )
    INTO v_phone, v_email
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
   WHERE u.id = p_user_id;

  v_phone := COALESCE(v_phone, false);
  v_email := COALESCE(v_email, false);

  RETURN QUERY SELECT v_phone, v_email, (v_phone AND v_email);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.user_email_and_phone_verified(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.user_email_and_phone_verified(uuid) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.notify_upline_phone_unverified(
  p_club_id uuid,
  p_upline_id uuid,
  p_downline_id uuid,
  p_source text DEFAULT 'club_referral_rake'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_inserted integer := 0;
  v_name     text;
BEGIN
  IF p_club_id IS NULL OR p_upline_id IS NULL OR p_downline_id IS NULL OR p_upline_id = p_downline_id THEN
    RETURN false;
  END IF;

  INSERT INTO public.club_referral_verification_notices (club_id, upline_id, downline_id, notice_kind, source)
  VALUES (p_club_id, p_upline_id, p_downline_id, 'phone_unverified', COALESCE(NULLIF(btrim(p_source), ''), 'club_referral_rake'))
  ON CONFLICT (club_id, upline_id, downline_id, notice_kind) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN false;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Your Referred Player')
    INTO v_name
    FROM public.profiles p
   WHERE p.id = p_downline_id;

  v_name := COALESCE(v_name, 'Your Referred Player');

  PERFORM public.fn_club_invite_notify(
    p_upline_id,
    'referral_verification_needed',
    v_name || ' Hasn''t Verified Their Phone Number Yet',
    v_name || ' Hasn''t Verified Their Phone Number Yet. Remind Them To Verify Both Their Phone And Email So Your 10-Chip Referral Bonus And 20% Referral Rakeback Can Be Paid.',
    '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
    jsonb_build_object(
      'club_id', p_club_id,
      'downline_id', p_downline_id,
      'downline_username', v_name,
      'notice_kind', 'phone_unverified',
      'source', COALESCE(NULLIF(btrim(p_source), ''), 'club_referral_rake')
    )
  );

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.notify_upline_phone_unverified(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notify_upline_phone_unverified(uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.notify_unverified_referrals_batch(
  p_limit integer DEFAULT 100,
  p_club_filter uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_row  record;
  v_sent integer := 0;
  v_cap  integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
BEGIN
  FOR v_row IN
    WITH candidates AS (
      -- Attached club referrals (20% club referral rake)
      SELECT cm.club_id, cm.invited_by AS upline_id, cm.user_id AS downline_id, 'club_referral_rake'::text AS source
        FROM public.club_members cm
        JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.invited_by IS NOT NULL
         AND cm.invited_by <> cm.user_id
         AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
         AND COALESCE(cm.joined_at, cm.created_at) >= now() - interval '14 days'
         AND p.phone_verified IS NOT TRUE
      UNION
      -- Attributed invites (10-chip Midway referral bonus & club invite signups)
      SELECT a.club_id, a.inviter_id AS upline_id, a.user_id AS downline_id, 'midway_10chip_bonus'::text AS source
        FROM public.club_invite_attributions a
        JOIN public.profiles p ON p.id = a.user_id
       WHERE a.inviter_id IS NOT NULL
         AND a.user_id IS NOT NULL
         AND a.inviter_id <> a.user_id
         AND (p_club_filter IS NULL OR a.club_id = p_club_filter)
         AND a.status IN ('signed_up', 'verified', 'joined')
         AND a.block_reason IS NULL
         AND COALESCE(a.claimed_at, a.joined_at) >= now() - interval '14 days'
         AND p.phone_verified IS NOT TRUE
    )
    SELECT DISTINCT ON (c.club_id, c.upline_id, c.downline_id)
           c.club_id, c.upline_id, c.downline_id, c.source
      FROM candidates c
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.club_referral_verification_notices n
        WHERE n.club_id = c.club_id
          AND n.upline_id = c.upline_id
          AND n.downline_id = c.downline_id
          AND n.notice_kind = 'phone_unverified'
     )
     ORDER BY c.club_id, c.upline_id, c.downline_id, c.source
     LIMIT v_cap
  LOOP
    IF smarter_private.notify_upline_phone_unverified(v_row.club_id, v_row.upline_id, v_row.downline_id, v_row.source) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Single Atomic Settlement Engine (Monday Auto + Manual Claim)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION smarter_private.settle_one_club_referrer_rake(
  p_club_id uuid,
  p_referrer_id uuid,
  p_mode text,
  p_actor uuid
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
  v_is_active_agent    boolean := false;
  v_fee_start          date := public.fn_ca_fee_counting_start();
  v_total_rake_all     numeric(18,2) := 0;
  v_total_earned_all   numeric(18,2) := 0;
  v_prev_claimed_all   numeric(18,2) := 0;
  v_remaining_cap      numeric(15,2) := 0;
  v_gross_to_settle    numeric(15,2) := 0;
  v_referrer_total     numeric(15,2) := 0;
  v_downline_total     numeric(15,2) := 0;
  v_pending_unverified numeric(15,2) := 0;
  v_claim_id           uuid := gen_random_uuid();
  v_treasury_before    numeric(18,2);
  v_treasury_after     numeric(18,2);
  v_member_before      numeric(20,2);
  v_member_after       numeric(20,2);
  v_ref_ledger_id      uuid;
  v_ref_wallet_tx_id   uuid;
  v_dl_ledger_id       uuid;
  v_row                record;
  v_lock_uid           uuid;
  v_member_ids         uuid[];
  v_alloc              numeric(15,2);
  v_dl_amt             numeric(15,2);
  v_up_amt             numeric(15,2);
  v_plan               jsonb := '[]'::jsonb;
  v_item               jsonb;
  v_perf_by            uuid;
  v_desc               text;
BEGIN
  IF p_club_id IS NULL OR p_referrer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_args', 'error', 'Club and referrer IDs are required.');
  END IF;

  IF p_mode NOT IN ('monday_auto', 'manual_claim') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_mode', 'error', 'Invalid settlement mode.');
  END IF;

  -- Serialize concurrent settlement for this (club, referrer) pair.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('club-referral-rake-claim:' || p_club_id::text || ':' || p_referrer_id::text, 0)
  );

  -- Verify referrer's own email + phone before paying anything.
  SELECT * INTO v_ref_ver FROM smarter_private.user_email_and_phone_verified(p_referrer_id);
  IF NOT COALESCE(v_ref_ver.fully_verified, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'referrer_unverified',
      'error', 'Verify both your email and phone number to receive referral rakeback.',
      'phone_verified', COALESCE(v_ref_ver.phone_verified, false),
      'email_verified', COALESCE(v_ref_ver.email_verified, false)
    );
  END IF;

  -- Lock club row first (canonical lock order: clubs -> club_members by user_id).
  SELECT id, name, owner_id, union_id, COALESCE(asset, 'chips') AS asset, round(COALESCE(chip_treasury, 0), 2) AS chip_treasury
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF v_club.asset = 'diamonds' THEN
    RETURN jsonb_build_object('success', false, 'code', 'diamond_club_ineligible', 'error', 'Referral chip payouts are only available in chip clubs.');
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.agents a
     WHERE a.club_id = p_club_id
       AND a.user_id = p_referrer_id
       AND a.status = 'active'
  ) INTO v_is_active_agent;

  IF v_is_active_agent THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'agent_earns_commission',
      'error', 'Active club agents earn their agent commission rate instead of the 20% player referral share.'
    );
  END IF;

  -- Build per-referee unsettled 20% plan (ONLY for fully email+phone verified referees).
  SELECT round(COALESCE(SUM(c.amount), 0), 2)
    INTO v_prev_claimed_all
    FROM public.club_referral_rake_claims c
   WHERE c.club_id = p_club_id
     AND c.referrer_id = p_referrer_id;

  FOR v_row IN
    WITH referred AS (
      SELECT cm.user_id,
             cm.status AS member_status
        FROM public.club_members cm
       WHERE cm.club_id = p_club_id
         AND cm.invited_by = p_referrer_id
         AND cm.user_id <> p_referrer_id
    ),
    cash_by_user AS (
      SELECT d.user_id, round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
        FROM public.ca_club_rake_daily_user d
        JOIN referred r ON r.user_id = d.user_id
       WHERE d.club_id = p_club_id
         AND d.day >= v_fee_start
       GROUP BY d.user_id
    ),
    tourn_by_user AS (
      SELECT s.player_id AS user_id, round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tourn_fees
        FROM public.accounting_tournament_fee_sources s
        JOIN referred r ON r.user_id = s.player_id
       WHERE s.club_id = p_club_id
       GROUP BY s.player_id
    ),
    paid_by_user AS (
      SELECT p.referee_id AS user_id, round(COALESCE(SUM(p.gross_20pct_amount), 0), 2) AS gross_paid
        FROM public.club_referral_rake_payouts p
       WHERE p.club_id = p_club_id
         AND p.referrer_id = p_referrer_id
       GROUP BY p.referee_id
    )
    SELECT
      r.user_id,
      r.member_status,
      round(COALESCE(c.cash_rake, 0) + COALESCE(t.tourn_fees, 0), 2) AS total_rake,
      round((COALESCE(c.cash_rake, 0) + COALESCE(t.tourn_fees, 0)) * 0.20, 2) AS earned_20pct,
      COALESCE(pb.gross_paid, 0) AS already_paid,
      COALESCE(sp.rakeback_share_pct, 0) AS share_pct,
      v.phone_verified,
      v.email_verified,
      v.fully_verified
    FROM referred r
    LEFT JOIN cash_by_user c ON c.user_id = r.user_id
    LEFT JOIN tourn_by_user t ON t.user_id = r.user_id
    LEFT JOIN paid_by_user pb ON pb.user_id = r.user_id
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = p_referrer_id AND sp.referee_id = r.user_id
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(r.user_id) v
    ORDER BY r.user_id
  LOOP
    v_total_rake_all := round(v_total_rake_all + v_row.total_rake, 2);

    IF NOT v_row.phone_verified THEN
      PERFORM smarter_private.notify_upline_phone_unverified(p_club_id, p_referrer_id, v_row.user_id, 'club_referral_rake');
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
  -- Respect any pre-migration claims recorded in club_referral_rake_claims.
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

  -- Cap each item to v_remaining_cap and compute exact referrer + downline splits.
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
      'claimable_amount', v_gross_to_settle
    );
  END IF;

  -- Lock every affected club_members row in deterministic user_id order.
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
  v_desc := CASE WHEN p_mode = 'monday_auto' THEN 'Monday Auto 20% Club Referral Rake' ELSE '20% Club Referral Rake Claim' END;

  -- Ledger-atomic chip movement: clubs.chip_treasury -> referrer & verified downline wallets.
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

  -- Track running treasury balance across legs so each ledger row has exact pre/post balances.
  DECLARE
    v_running_treasury numeric(18,2) := v_treasury_before;
    v_leg_after        numeric(18,2);
    v_dl_uid           uuid;
    v_dl_before        numeric(20,2);
    v_dl_after         numeric(20,2);
    v_dl_tx_id         uuid;
  BEGIN
    -- Credit referrer net share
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
          'kind', CASE WHEN p_mode = 'monday_auto' THEN 'club_referral_rake_monday_auto' ELSE 'club_referral_rake_claim' END,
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

    -- Credit each verified downline player's assigned rakeback share + insert per-referee payout rows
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Automated Monday Morning Settlement Runner (pg_cron)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION smarter_private.settle_club_referral_rake_monday(p_club_filter uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pair         record;
  v_res          jsonb;
  v_settled      integer := 0;
  v_skipped      integer := 0;
  v_failed       integer := 0;
  v_notices_sent integer := 0;
BEGIN
  -- Notify uplines of any unverified downline phones first.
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
    'notices_sent', v_notices_sent
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.settle_club_referral_rake_monday(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.settle_club_referral_rake_monday(uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Browser RPCs: Summary, Downline Rakeback Split, 4-Referral Agent Request,
--    Unverified Check, and Claim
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
  v_club_asset            text;
  v_is_diamond_club       boolean := false;
  v_is_member             boolean := false;
  v_is_active_agent       boolean := false;
  v_ref_ver               record;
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
  v_agent_request         jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT COALESCE(c.asset, 'chips') INTO v_club_asset FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;
  v_is_diamond_club := (v_club_asset = 'diamonds');

  SELECT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.user_id = v_uid AND cm.status IN ('active', 'approved', 'automatic')
  ) INTO v_is_member;

  IF NOT v_is_member THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = v_uid AND a.status = 'active'
  ) INTO v_is_active_agent;

  SELECT * INTO v_ref_ver FROM smarter_private.user_email_and_phone_verified(v_uid);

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
      COALESCE(sp.rakeback_share_pct, 0)::numeric(5,2) AS downline_share_pct,
      v.phone_verified,
      v.email_verified,
      v.fully_verified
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
    COUNT(*) FILTER (WHERE pr.fully_verified)::integer,
    round(COALESCE(SUM(pr.cash_rake), 0), 2),
    round(COALESCE(SUM(pr.tournament_fees), 0), 2),
    round(COALESCE(SUM(pr.total_rake), 0), 2),
    round(COALESCE(SUM(pr.unsettled_20pct) FILTER (WHERE pr.fully_verified), 0), 2),
    round(COALESCE(SUM(pr.unsettled_20pct) FILTER (WHERE NOT pr.fully_verified), 0), 2),
    round(COALESCE(SUM(round(pr.unsettled_20pct * (pr.downline_share_pct / 100.0), 2)) FILTER (WHERE pr.fully_verified), 0), 2),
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
          'fully_verified', pr.fully_verified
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
    'is_diamond_club', v_is_diamond_club,
    'eligible', (NOT v_is_active_agent AND NOT v_is_diamond_club AND COALESCE(v_ref_ver.fully_verified, false)),
    'referrer_phone_verified', COALESCE(v_ref_ver.phone_verified, false),
    'referrer_email_verified', COALESCE(v_ref_ver.email_verified, false),
    'referrer_fully_verified', COALESCE(v_ref_ver.fully_verified, false),
    'total_referrals', v_total_referrals,
    'verified_referrals', v_verified_referrals,
    'agent_goal_target', 4,
    'agent_goal_rate_pct', 40,
    'agent_goal_progress', LEAST(v_total_referrals, 4),
    'agent_goal_reached', (v_total_referrals >= 4),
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
    'recent_claims', v_recent_claims
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_rake_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_rake_summary(uuid) TO authenticated;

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
  v_uid   uuid := (SELECT auth.uid());
  v_share numeric(5,2);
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

  INSERT INTO public.club_referral_rakeback_splits (club_id, referrer_id, referee_id, rakeback_share_pct, updated_at)
  VALUES (p_club_id, v_uid, p_referee_id, v_share, now())
  ON CONFLICT (club_id, referrer_id, referee_id)
  DO UPDATE SET rakeback_share_pct = EXCLUDED.rakeback_share_pct, updated_at = now();

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'referee_id', p_referee_id,
    'downline_share_pct', v_share,
    'downline_effective_pct', round(20.0 * (v_share / 100.0), 2)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_referral_downline_rakeback(uuid, uuid, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_request_club_agent_from_referrals(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_club           record;
  v_ref_count      integer := 0;
  v_req_id         uuid;
  v_caller_name    text;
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

  SELECT COUNT(*)::integer
    INTO v_ref_count
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.invited_by = v_uid AND cm.user_id <> v_uid;

  IF v_ref_count < 4 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'goal_not_reached',
      'error', 'Refer at least 4 players to unlock the 40% Agent request.',
      'referral_count', v_ref_count,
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
    p_club_id, v_uid, v_ref_count, 0.4000, 'pending'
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
      COALESCE(v_caller_name, 'A Club Member') || ' Referred ' || v_ref_count::text
        || ' Players To ' || COALESCE(v_club.name, 'Your Club')
        || ' And Requested Agent Status At 40% Commission.',
      '/hub/club-arena/clubs/' || p_club_id::text || '/agents',
      jsonb_build_object(
        'request_id', v_req_id,
        'club_id', p_club_id,
        'requester_id', v_uid,
        'referral_count', v_ref_count,
        'requested_commission_rate', 0.4000
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'already_pending', false,
    'request_id', v_req_id,
    'status', 'pending',
    'referral_count', v_ref_count,
    'requested_commission_rate', 0.4000
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_request_club_agent_from_referrals(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_request_club_agent_from_referrals(uuid) TO authenticated;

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
    SELECT DISTINCT downline_id, source FROM (
      SELECT cm.user_id AS downline_id, 'club_referral_rake'::text AS source
        FROM public.club_members cm
        JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND cm.invited_by = v_uid
         AND cm.user_id <> v_uid
         AND p.phone_verified IS NOT TRUE
      UNION
      SELECT a.user_id AS downline_id, 'midway_10chip_bonus'::text AS source
        FROM public.club_invite_attributions a
        JOIN public.profiles p ON p.id = a.user_id
       WHERE a.club_id = p_club_id
         AND a.inviter_id = v_uid
         AND a.user_id <> v_uid
         AND a.status IN ('signed_up', 'verified', 'joined')
         AND a.block_reason IS NULL
         AND p.phone_verified IS NOT TRUE
    ) q
    LIMIT 50
  LOOP
    IF smarter_private.notify_upline_phone_unverified(p_club_id, v_uid, v_row.downline_id, v_row.source) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'sent', v_sent);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_check_unverified(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_check_unverified(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_claim_club_referral_rake(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before claiming referral rake.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  RETURN smarter_private.settle_one_club_referrer_rake(p_club_id, v_uid, 'manual_claim', v_uid);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_claim_club_referral_rake(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_claim_club_referral_rake(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Schedule Automated Monday Morning Settlement & Hourly Unverified Reminders
-- ─────────────────────────────────────────────────────────────────────────────
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-club-referral-rake-monday-auto') THEN
    PERFORM cron.unschedule('ca-club-referral-rake-monday-auto');
  END IF;
  PERFORM cron.schedule(
    'ca-club-referral-rake-monday-auto',
    '20 10 * * 1',
    'SELECT smarter_private.settle_club_referral_rake_monday();'
  );

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-referral-unverified-phone-notice-hourly') THEN
    PERFORM cron.unschedule('ca-referral-unverified-phone-notice-hourly');
  END IF;
  PERFORM cron.schedule(
    'ca-referral-unverified-phone-notice-hourly',
    '37 * * * *',
    'SELECT smarter_private.notify_unverified_referrals_batch(100);'
  );
END $cron$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Pre-commit Function Probes (required for every SECURITY DEFINER PL/pgSQL fn)
-- ─────────────────────────────────────────────────────────────────────────────
-- @probe-for: smarter_private.user_email_and_phone_verified
DO $probe$
DECLARE v_r record;
BEGIN
  SELECT * INTO v_r FROM smarter_private.user_email_and_phone_verified(NULL::uuid);
  IF COALESCE(v_r.fully_verified, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected verification probe';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.notify_upline_phone_unverified
DO $probe$
DECLARE v_ok boolean;
BEGIN
  v_ok := smarter_private.notify_upline_phone_unverified(NULL::uuid, NULL::uuid, NULL::uuid, 'probe');
  IF v_ok IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected notify probe';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.notify_unverified_referrals_batch
DO $probe$
DECLARE v_n integer;
BEGIN
  v_n := smarter_private.notify_unverified_referrals_batch(1, '00000000-0000-0000-0000-000000000000'::uuid);
  IF v_n IS NULL OR v_n < 0 THEN
    RAISE EXCEPTION 'unexpected batch probe';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.settle_one_club_referrer_rake
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := smarter_private.settle_one_club_referrer_rake(NULL::uuid, NULL::uuid, 'monday_auto', NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected settle_one probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.settle_club_referral_rake_monday
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := smarter_private.settle_club_referral_rake_monday('00000000-0000-0000-0000-000000000000'::uuid);
  IF v_res IS NULL OR NOT (v_res ? 'settled') THEN
    RAISE EXCEPTION 'unexpected monday runner probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_referral_rake_summary
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_rake_summary(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected summary probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_club_referral_downline_rakeback
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_set_club_referral_downline_rakeback(NULL::uuid, NULL::uuid, NULL::numeric);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected split probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_request_club_agent_from_referrals
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_request_club_agent_from_referrals(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected agent request probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_referral_check_unverified
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_check_unverified(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected check unverified probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_claim_club_referral_rake
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_claim_club_referral_rake(NULL::uuid);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected claim probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
