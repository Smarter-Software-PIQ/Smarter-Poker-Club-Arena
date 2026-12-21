-- 20261221200800_club_referral_rake_20pct_tracking_and_claim.sql
--
-- Owner direction (2026-12-21): upgrade Club Referrals ("Invite & Earn") from
-- static "5% Of Their Rake Forever!" copy to a 100% hard-coded, fully trackable
-- and claimable ("addable") 20% club referral rake program:
--   - Rate: 20% (2000 bps) of referred club members' combined cash-game rake
--     (public.ca_club_rake_daily_user since fn_ca_fee_counting_start()) and
--     tournament fees (public.accounting_tournament_fee_sources).
--   - Eligibility: non-agent club members only. Active club agents already earn
--     their own agent commission rate on downline players (no double-dipping),
--     though they can still view their tracked referral list.
--   - Funding & settlement: paid in club chips from clubs.chip_treasury into
--     the referrer's club_members.chip_balance via fn_claim_club_referral_rake,
--     with atomic chip_ledger + wallet_transactions + club_referral_rake_claims
--     rows and per-(club, referrer) advisory locking.
--   - Diamond clubs (clubs.asset = 'diamonds') are excluded from chip claims.
--
-- LOCKS: creates one new table (no FKs onto hot tables), registers one new
-- money RPC in ca_money_rpc_registry, and creates two new functions. Zero locks
-- on hot game/money tables.
--
-- @live-proof: to_regclass('public.club_referral_rake_claims') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_money_rpc_registry WHERE proname = 'fn_claim_club_referral_rake' AND status = 'approved')
-- @live-proof: to_regprocedure('public.fn_club_referral_rake_summary(uuid)') IS NOT NULL
-- @live-proof: strpos(pg_get_functiondef('public.fn_claim_club_referral_rake(uuid)'::regprocedure), 'IF NOT public.fn_caller_session_is_live() THEN') > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Claims audit table (no FKs onto hot tables; referential integrity enforced
--    atomically by fn_claim_club_referral_rake).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.club_referral_rake_claims (
  id                          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id                     uuid          NOT NULL,
  referrer_id                 uuid          NOT NULL,
  rate_bps                    integer       NOT NULL DEFAULT 2000 CHECK (rate_bps = 2000),
  total_referral_rake_at_claim numeric(18,2) NOT NULL CHECK (total_referral_rake_at_claim >= 0 AND total_referral_rake_at_claim = round(total_referral_rake_at_claim, 2)),
  total_earned_at_claim       numeric(18,2) NOT NULL CHECK (total_earned_at_claim >= 0 AND total_earned_at_claim = round(total_earned_at_claim, 2)),
  previously_claimed          numeric(18,2) NOT NULL CHECK (previously_claimed >= 0 AND previously_claimed = round(previously_claimed, 2)),
  amount                      numeric(15,2) NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
  ledger_id                   uuid,
  wallet_transaction_id       uuid,
  created_at                  timestamptz   NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.club_referral_rake_claims IS
  'Immutable audit log of 20% club referral rake claims paid from clubs.chip_treasury into club_members.chip_balance. Written exclusively by fn_claim_club_referral_rake.';

CREATE INDEX IF NOT EXISTS idx_club_referral_rake_claims_club_referrer
  ON public.club_referral_rake_claims (club_id, referrer_id, created_at DESC);

ALTER TABLE public.club_referral_rake_claims ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.club_referral_rake_claims FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.club_referral_rake_claims TO authenticated, service_role;

DROP POLICY IF EXISTS club_referral_rake_claims_select_own ON public.club_referral_rake_claims;
CREATE POLICY club_referral_rake_claims_select_own
  ON public.club_referral_rake_claims
  FOR SELECT
  TO authenticated
  USING (referrer_id = (SELECT auth.uid()));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Register fn_claim_club_referral_rake in ca_money_rpc_registry BEFORE
--    creating it (required by event trigger ab_ca_money_rpc_registered).
-- ─────────────────────────────────────────────────────────────────────────────
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT
  'fn_claim_club_referral_rake',
  'approved',
  'Non-agent player claims accumulated 20% club referral rake (cash + tournament fees) from clubs.chip_treasury into own club_members.chip_balance with atomic chip_ledger, wallet_transactions, and club_referral_rake_claims rows.'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = 'fn_claim_club_referral_rake'
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Read RPC: fn_club_referral_rake_summary(p_club_id uuid)
--    Returns per-referral cash rake, tournament fees, 20% earned total,
--    previously claimed total, claimable balance, and recent claims for the
--    authenticated caller in p_club_id.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_club_referral_rake_summary(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid              uuid := (SELECT auth.uid());
  v_club_asset       text;
  v_is_diamond_club  boolean := false;
  v_is_member        boolean := false;
  v_is_active_agent  boolean := false;
  v_fee_start        date := public.fn_ca_fee_counting_start();
  v_total_referrals  integer := 0;
  v_total_cash_rake  numeric(18,2) := 0;
  v_total_tourn_fees numeric(18,2) := 0;
  v_total_rake       numeric(18,2) := 0;
  v_total_earned     numeric(18,2) := 0;
  v_total_claimed    numeric(18,2) := 0;
  v_claimable        numeric(18,2) := 0;
  v_referrals        jsonb := '[]'::jsonb;
  v_recent_claims    jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT COALESCE(c.asset, 'chips')
    INTO v_club_asset
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  v_is_diamond_club := (v_club_asset = 'diamonds');

  SELECT EXISTS (
    SELECT 1
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.user_id = v_uid
       AND cm.status IN ('active', 'approved', 'automatic')
  ) INTO v_is_member;

  IF NOT v_is_member THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.agents a
     WHERE a.club_id = p_club_id
       AND a.user_id = v_uid
       AND a.status = 'active'
  ) INTO v_is_active_agent;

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
    SELECT d.user_id,
           round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
      FROM public.ca_club_rake_daily_user d
      JOIN referred r ON r.user_id = d.user_id
     WHERE d.club_id = p_club_id
       AND d.day >= v_fee_start
     GROUP BY d.user_id
  ),
  tourn_by_user AS (
    SELECT s.player_id AS user_id,
           round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tournament_fees
      FROM public.accounting_tournament_fee_sources s
      JOIN referred r ON r.user_id = s.player_id
     WHERE s.club_id = p_club_id
     GROUP BY s.player_id
  ),
  per_referral AS (
    SELECT r.user_id,
           r.username,
           r.joined_at,
           COALESCE(c.cash_rake, 0)::numeric(18,2) AS cash_rake,
           COALESCE(t.tournament_fees, 0)::numeric(18,2) AS tournament_fees,
           round(COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0), 2)::numeric(18,2) AS total_rake,
           round((COALESCE(c.cash_rake, 0) + COALESCE(t.tournament_fees, 0)) * 0.20, 2)::numeric(18,2) AS earned_20pct
      FROM referred r
      LEFT JOIN cash_by_user c ON c.user_id = r.user_id
      LEFT JOIN tourn_by_user t ON t.user_id = r.user_id
  )
  SELECT
    COUNT(*)::integer,
    round(COALESCE(SUM(pr.cash_rake), 0), 2),
    round(COALESCE(SUM(pr.tournament_fees), 0), 2),
    round(COALESCE(SUM(pr.total_rake), 0), 2),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'user_id', pr.user_id,
          'username', pr.username,
          'joined_at', pr.joined_at,
          'cash_rake', pr.cash_rake,
          'tournament_fees', pr.tournament_fees,
          'total_rake', pr.total_rake,
          'earned_20pct', pr.earned_20pct
        )
        ORDER BY pr.total_rake DESC, pr.joined_at DESC
      ),
      '[]'::jsonb
    )
    INTO v_total_referrals, v_total_cash_rake, v_total_tourn_fees, v_total_rake, v_referrals
    FROM per_referral pr;

  v_total_earned := round(v_total_rake * 0.20, 2);

  SELECT round(COALESCE(SUM(c.amount), 0), 2)
    INTO v_total_claimed
    FROM public.club_referral_rake_claims c
   WHERE c.club_id = p_club_id
     AND c.referrer_id = v_uid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', rc.id,
        'amount', rc.amount,
        'created_at', rc.created_at
      )
      ORDER BY rc.created_at DESC
    ),
    '[]'::jsonb
  )
    INTO v_recent_claims
    FROM (
      SELECT id, amount, created_at
        FROM public.club_referral_rake_claims
       WHERE club_id = p_club_id
         AND referrer_id = v_uid
       ORDER BY created_at DESC
       LIMIT 10
    ) rc;

  IF v_is_active_agent OR v_is_diamond_club THEN
    v_claimable := 0;
  ELSE
    v_claimable := GREATEST(0, round(v_total_earned - v_total_claimed, 2));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'rate_pct', 20,
    'is_agent', v_is_active_agent,
    'is_diamond_club', v_is_diamond_club,
    'eligible', (NOT v_is_active_agent AND NOT v_is_diamond_club),
    'total_referrals', v_total_referrals,
    'total_cash_rake', v_total_cash_rake,
    'total_tournament_fees', v_total_tourn_fees,
    'total_rake', v_total_rake,
    'total_earned', v_total_earned,
    'total_claimed', v_total_claimed,
    'claimable_amount', v_claimable,
    'referrals', v_referrals,
    'recent_claims', v_recent_claims
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_referral_rake_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_referral_rake_summary(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Money RPC: fn_claim_club_referral_rake(p_club_id uuid)
--    Atomically transfers the caller's unclaimed 20% club referral rake from
--    clubs.chip_treasury into club_members.chip_balance, writing matching
--    chip_ledger, wallet_transactions, and club_referral_rake_claims rows.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_claim_club_referral_rake(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid              uuid := (SELECT auth.uid());
  v_club             record;
  v_member           record;
  v_is_active_agent  boolean := false;
  v_fee_start        date := public.fn_ca_fee_counting_start();
  v_total_cash_rake  numeric(18,2) := 0;
  v_total_tourn_fees numeric(18,2) := 0;
  v_total_rake       numeric(18,2) := 0;
  v_total_earned     numeric(18,2) := 0;
  v_total_claimed    numeric(18,2) := 0;
  v_claimable        numeric(15,2) := 0;
  v_claim_id         uuid := gen_random_uuid();
  v_treasury_before  numeric(18,2);
  v_treasury_after   numeric(18,2);
  v_member_before    numeric(20,2);
  v_member_after     numeric(20,2);
  v_ledger_id        uuid;
  v_wallet_tx_id     uuid;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before claiming referral rake.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  -- Serialize concurrent claim attempts for this (club, referrer) pair.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('club-referral-rake-claim:' || p_club_id::text || ':' || v_uid::text, 0)
  );

  -- Lock club row first (consistent lock order: clubs -> club_members).
  SELECT id, name, union_id, COALESCE(asset, 'chips') AS asset, round(COALESCE(chip_treasury, 0), 2) AS chip_treasury
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF v_club.asset = 'diamonds' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'diamond_club_ineligible',
      'error', 'Referral chip claims are only available in chip clubs.'
    );
  END IF;

  SELECT club_id, user_id, status, round(COALESCE(chip_balance, 0), 2) AS chip_balance
    INTO v_member
    FROM public.club_members
   WHERE club_id = p_club_id
     AND user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND OR v_member.status NOT IN ('active', 'approved', 'automatic') THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Active club membership required.');
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.agents a
     WHERE a.club_id = p_club_id
       AND a.user_id = v_uid
       AND a.status = 'active'
  ) INTO v_is_active_agent;

  IF v_is_active_agent THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'agent_earns_commission',
      'error', 'Active club agents earn their agent commission rate instead of the 20% player referral share.'
    );
  END IF;

  -- Compute authoritative referred-player rake (cash + tournament fees).
  WITH referred AS (
    SELECT cm.user_id
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.invited_by = v_uid
       AND cm.user_id <> v_uid
  )
  SELECT
    round(COALESCE((
      SELECT SUM(d.rake_cents)::numeric / 100.0
        FROM public.ca_club_rake_daily_user d
        JOIN referred r ON r.user_id = d.user_id
       WHERE d.club_id = p_club_id
         AND d.day >= v_fee_start
    ), 0), 2),
    round(COALESCE((
      SELECT SUM(s.rake_credit)::numeric
        FROM public.accounting_tournament_fee_sources s
        JOIN referred r ON r.user_id = s.player_id
       WHERE s.club_id = p_club_id
    ), 0), 2)
    INTO v_total_cash_rake, v_total_tourn_fees;

  v_total_rake := round(v_total_cash_rake + v_total_tourn_fees, 2);
  v_total_earned := round(v_total_rake * 0.20, 2);

  SELECT round(COALESCE(SUM(c.amount), 0), 2)
    INTO v_total_claimed
    FROM public.club_referral_rake_claims c
   WHERE c.club_id = p_club_id
     AND c.referrer_id = v_uid;

  v_claimable := round(v_total_earned - v_total_claimed, 2);

  IF v_claimable <= 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'nothing_to_claim',
      'error', 'No referral rake available to claim yet.',
      'total_earned', v_total_earned,
      'total_claimed', v_total_claimed,
      'claimable_amount', 0
    );
  END IF;

  v_treasury_before := v_club.chip_treasury;
  v_member_before := v_member.chip_balance;

  IF v_treasury_before < v_claimable THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'insufficient_club_treasury',
      'error', 'Club treasury does not have enough chips to fund this claim right now. Please try again later.',
      'claimable_amount', v_claimable
    );
  END IF;

  -- Ledger-atomic chip transfer: clubs.chip_treasury -> club_members.chip_balance.
  PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '1', true);

  UPDATE public.clubs
     SET chip_treasury = round(COALESCE(chip_treasury, 0) - v_claimable, 2),
         updated_at = now()
   WHERE id = p_club_id
     AND COALESCE(chip_treasury, 0) >= v_claimable
  RETURNING round(chip_treasury, 2) INTO v_treasury_after;

  UPDATE public.club_members
     SET chip_balance = round(COALESCE(chip_balance, 0) + v_claimable, 2),
         updated_at = now()
   WHERE club_id = p_club_id
     AND user_id = v_uid
  RETURNING round(chip_balance, 2) INTO v_member_after;

  IF v_treasury_after IS NULL
     OR v_member_after IS NULL
     OR round(v_treasury_before - v_treasury_after, 2) <> v_claimable
     OR round(v_member_after - v_member_before, 2) <> v_claimable THEN
    RAISE EXCEPTION 'club_referral_rake_claim_not_conserved' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.chip_ledger (
    performed_by,
    from_type,
    from_entity_id,
    to_type,
    to_entity_id,
    amount,
    category,
    club_id,
    union_id,
    description,
    idempotency_key,
    metadata,
    pre_from_balance,
    post_from_balance,
    pre_to_balance,
    post_to_balance
  ) VALUES (
    v_uid,
    'club_treasury',
    p_club_id,
    'player_wallet',
    v_uid,
    v_claimable,
    'treasury_transfer',
    p_club_id,
    v_club.union_id,
    '20% Club Referral Rake Claim',
    'club_referral_rake_claim:' || v_claim_id::text,
    jsonb_build_object(
      'kind', 'club_referral_rake_claim',
      'claim_id', v_claim_id,
      'club_id', p_club_id,
      'referrer_id', v_uid,
      'rate_pct', 20,
      'total_cash_rake', v_total_cash_rake,
      'total_tournament_fees', v_total_tourn_fees,
      'total_referral_rake', v_total_rake,
      'total_earned', v_total_earned,
      'previously_claimed', v_total_claimed
    ),
    v_treasury_before,
    v_treasury_after,
    v_member_before,
    v_member_after
  ) RETURNING id INTO v_ledger_id;

  INSERT INTO public.wallet_transactions (
    user_id,
    wallet_type,
    type,
    amount,
    category,
    description,
    related_entity_id,
    balance_after
  ) VALUES (
    v_uid,
    'PLAYER',
    'credit',
    v_claimable,
    'bonus',
    '20% Club Referral Rake Claim',
    v_claim_id,
    v_member_after
  ) RETURNING id INTO v_wallet_tx_id;

  INSERT INTO public.club_referral_rake_claims (
    id,
    club_id,
    referrer_id,
    rate_bps,
    total_referral_rake_at_claim,
    total_earned_at_claim,
    previously_claimed,
    amount,
    ledger_id,
    wallet_transaction_id
  ) VALUES (
    v_claim_id,
    p_club_id,
    v_uid,
    2000,
    v_total_rake,
    v_total_earned,
    v_total_claimed,
    v_claimable,
    v_ledger_id,
    v_wallet_tx_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'claim_id', v_claim_id,
    'amount', v_claimable,
    'new_balance', v_member_after,
    'total_earned', v_total_earned,
    'total_claimed', round(v_total_claimed + v_claimable, 2),
    'claimable_amount', 0,
    'ledger_id', v_ledger_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_claim_club_referral_rake(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_claim_club_referral_rake(uuid) TO authenticated;

-- @probe-for: public.fn_club_referral_rake_summary
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_club_referral_rake_summary(NULL::uuid);
  IF v_res IS NULL OR COALESCE((v_res->>'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected summary probe result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_claim_club_referral_rake
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_claim_club_referral_rake(NULL::uuid);
  IF v_res IS NULL OR COALESCE((v_res->>'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected claim probe result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
