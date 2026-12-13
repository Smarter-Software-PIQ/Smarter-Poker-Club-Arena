-- @live-proof: (SELECT count(*) = 4 AND bool_and(NOT p.prosecdef AND 'search_path=pg_catalog, public' = ANY (COALESCE(p.proconfig, ARRAY[]::text[])) AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND ((p.proname = 'issue_manual_comp' AND pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_player_id uuid, p_amount numeric, p_description text, p_staff_id uuid' AND position('''bonus''' IN p.prosrc) > 0 AND position('''adjust''' IN p.prosrc) > 0) OR (p.proname = 'redeem_comps' AND pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_player_id uuid, p_amount numeric, p_redemption_type text, p_description text, p_staff_id uuid' AND position('''redeem''' IN p.prosrc) > 0) OR (p.proname = 'commander_txn_award_comp' AND pg_get_function_identity_arguments(p.oid) = 'p_member_id uuid, p_venue_id integer, p_log_amount numeric, p_comp_delta numeric, p_time_delta integer, p_earned_delta numeric, p_redeemed_delta numeric, p_type text, p_reason text, p_authorized_by text, p_authorized_pin boolean, p_processed_by uuid, p_comp_category text, p_notes text, p_idempotency_key text' AND position('idempotency_key conflict' IN p.prosrc) > 0) OR (p.proname = 'commander_adjust_member_balances' AND pg_get_function_identity_arguments(p.oid) = 'p_member_id uuid, p_comp_delta numeric, p_time_delta integer, p_earned_delta numeric, p_redeemed_delta numeric' AND position('greatest(' IN lower(p.prosrc)) > 0)))
-- 20261212225922_commander_comp_rpcs_hardening
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 22:59:22 UTC.
--
-- Why:
--   Audit of live Club Commander comp RPCs identified four production defects
--   and security hardening gaps across the four core comp functions:
--   1. public.issue_manual_comp inserted transaction_type 'manual' /
--      'adjustment' into public.commander_comp_transactions, which violates
--      the live CHECK constraint commander_comp_transactions_transaction_type_check
--      (allowed: 'earn', 'redeem', 'adjust', 'expire', 'transfer', 'bonus'),
--      causing 100% HTTP 500 on pages/api/comps/transactions.js. It also
--      lacked NULL guards on p_amount/p_venue_id/p_player_id, ran as SECURITY
--      DEFINER, and used search_path = public instead of pg_catalog, public.
--   2. public.redeem_comps inserted transaction_type 'redemption' into
--      public.commander_comp_transactions, violating the same live CHECK
--      constraint and causing 100% HTTP 500 on legacy player redemptions in
--      pages/api/comps/redeem.js.
--   3. public.commander_txn_award_comp handled unique_violation on
--      idempotency_key by returning replayed = true for the existing row
--      without checking venue_id, member_id, type, amount, or comp_category,
--      allowing key reuse across mismatched amounts, categories, members, or
--      venues to return a false replay success.
--   4. public.commander_adjust_member_balances raised P0001 whenever
--      comp_lifetime_earned or comp_lifetime_redeemed would drop below 0,
--      permanently blocking Desk Void of legacy awards/redemptions for
--      members whose lifetime counters started at 0.
--
-- What this changes:
--   1. Redefines all four functions with identical argument signatures and
--      return types as SECURITY INVOKER with pinned SET search_path =
--      pg_catalog, public and fully schema-qualified table references:
--      - public.issue_manual_comp inserts 'bonus' (>= 0) or 'adjust' (< 0)
--        and guards against NULL venue/player/amount inputs.
--      - public.redeem_comps inserts 'redeem' and guards against NULL
--        venue/player inputs.
--      - public.commander_adjust_member_balances clamps comp_lifetime_earned
--        and comp_lifetime_redeemed non-negatively via GREATEST(0::numeric, ...)
--        while strictly preserving P0001 refusals when comp_balance < 0 or
--        time_balance_minutes < 0.
--      - public.commander_txn_award_comp validates venue_id, member_id, type,
--        abs(amount), and comp_category on idempotency_key unique_violation,
--        raising SQLSTATE 23505 ('commander_txn_award_comp: idempotency_key
--        conflict') on any mismatch while replaying exact retries cleanly.
--   2. Enforces Law 10.5 least privilege on all four functions: revokes ALL
--      from PUBLIC, anon, and authenticated, and grants EXECUTE solely to
--      service_role.
--   3. Proves every function's compiled body, SECURITY INVOKER header,
--      search_path pin, privilege boundary, CHECK constraint compatibility,
--      idempotency conflict enforcement, and balance refusal/clamping
--      behavior under SET LOCAL ROLE service_role inside unwound
--      probe-unwind subtransactions before COMMIT.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ============================================================================
-- 1. public.issue_manual_comp
-- ============================================================================
CREATE OR REPLACE FUNCTION public.issue_manual_comp(
  p_venue_id integer,
  p_player_id uuid,
  p_amount numeric,
  p_description text,
  p_staff_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_balance public.commander_comp_balances%ROWTYPE;
  v_before numeric := 0;
  v_after numeric := 0;
  v_txn_id uuid;
BEGIN
  IF p_venue_id IS NULL OR p_player_id IS NULL THEN
    RAISE EXCEPTION 'Venue ID and player ID are required'
      USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount = 0 THEN
    RAISE EXCEPTION 'Amount must be non-zero';
  END IF;

  SELECT * INTO v_balance
    FROM public.commander_comp_balances
   WHERE venue_id = p_venue_id AND player_id = p_player_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_balance.is_frozen THEN
      RAISE EXCEPTION 'Player comp balance is frozen';
    END IF;
    v_before := COALESCE(v_balance.current_balance, 0);
    v_after := v_before + p_amount;
    IF v_after < 0 THEN
      RAISE EXCEPTION 'Insufficient comp balance for adjustment';
    END IF;
    UPDATE public.commander_comp_balances
       SET current_balance = v_after,
           lifetime_earned = COALESCE(lifetime_earned, 0) + GREATEST(p_amount, 0::numeric),
           lifetime_adjusted = COALESCE(lifetime_adjusted, 0) + LEAST(p_amount, 0::numeric),
           last_earned_at = CASE WHEN p_amount > 0 THEN now() ELSE last_earned_at END,
           updated_at = now()
     WHERE id = v_balance.id;
  ELSE
    IF p_amount < 0 THEN
      RAISE EXCEPTION 'Insufficient comp balance for adjustment';
    END IF;
    v_before := 0;
    v_after := p_amount;
    INSERT INTO public.commander_comp_balances
      (venue_id, player_id, current_balance, lifetime_earned, last_earned_at, updated_at)
    VALUES
      (p_venue_id, p_player_id, p_amount, p_amount, now(), now())
    RETURNING * INTO v_balance;
  END IF;

  INSERT INTO public.commander_comp_transactions
    (venue_id, player_id, balance_id, transaction_type, amount, balance_before, balance_after,
     source_type, approved_by, description, created_at)
  VALUES
    (p_venue_id, p_player_id, v_balance.id,
     CASE WHEN p_amount >= 0 THEN 'bonus' ELSE 'adjust' END,
     p_amount, v_before, v_after, 'manual', p_staff_id, p_description, now())
  RETURNING id INTO v_txn_id;

  RETURN v_txn_id;
END $fn$;

REVOKE ALL ON FUNCTION public.issue_manual_comp(integer, uuid, numeric, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_manual_comp(integer, uuid, numeric, text, uuid)
  TO service_role;

COMMENT ON FUNCTION public.issue_manual_comp(integer, uuid, numeric, text, uuid) IS
  'Law-10.5 service-role-only SECURITY INVOKER manual comp issuance and adjustment RPC. Writes CHECK-valid transaction_type bonus (>= 0) or adjust (< 0) to public.commander_comp_transactions.';

-- ============================================================================
-- 2. public.redeem_comps
-- ============================================================================
CREATE OR REPLACE FUNCTION public.redeem_comps(
  p_venue_id integer,
  p_player_id uuid,
  p_amount numeric,
  p_redemption_type text,
  p_description text,
  p_staff_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_balance public.commander_comp_balances%ROWTYPE;
  v_before numeric;
  v_after numeric;
  v_txn_id uuid;
  v_redemption_id uuid;
BEGIN
  IF p_venue_id IS NULL OR p_player_id IS NULL THEN
    RAISE EXCEPTION 'Venue ID and player ID are required'
      USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;

  SELECT * INTO v_balance
    FROM public.commander_comp_balances
   WHERE venue_id = p_venue_id AND player_id = p_player_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Insufficient comp balance';
  END IF;
  IF v_balance.is_frozen THEN
    RAISE EXCEPTION 'Player comp balance is frozen';
  END IF;
  v_before := COALESCE(v_balance.current_balance, 0);
  IF v_before < p_amount THEN
    RAISE EXCEPTION 'Insufficient comp balance (available: %)', v_before;
  END IF;
  v_after := v_before - p_amount;

  UPDATE public.commander_comp_balances
     SET current_balance = v_after,
         lifetime_redeemed = COALESCE(lifetime_redeemed, 0) + p_amount,
         last_redeemed_at = now(),
         updated_at = now()
   WHERE id = v_balance.id;

  INSERT INTO public.commander_comp_transactions
    (venue_id, player_id, balance_id, transaction_type, amount, balance_before, balance_after,
     source_type, approved_by, description, created_at)
  VALUES
    (p_venue_id, p_player_id, v_balance.id, 'redeem', -p_amount, v_before, v_after,
     'redemption', p_staff_id, p_description, now())
  RETURNING id INTO v_txn_id;

  INSERT INTO public.commander_comp_redemptions
    (transaction_id, venue_id, player_id, redemption_type, comp_amount, cash_value,
     description, processed_by, processed_at, status, created_at)
  VALUES
    (v_txn_id, p_venue_id, p_player_id, p_redemption_type, p_amount, p_amount,
     p_description, p_staff_id, now(), 'completed', now())
  RETURNING id INTO v_redemption_id;

  RETURN v_redemption_id;
END $fn$;

REVOKE ALL ON FUNCTION public.redeem_comps(integer, uuid, numeric, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_comps(integer, uuid, numeric, text, text, uuid)
  TO service_role;

COMMENT ON FUNCTION public.redeem_comps(integer, uuid, numeric, text, text, uuid) IS
  'Law-10.5 service-role-only SECURITY INVOKER comp redemption RPC. Writes CHECK-valid transaction_type redeem to public.commander_comp_transactions and records completion in public.commander_comp_redemptions.';

-- ============================================================================
-- 3. public.commander_adjust_member_balances
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_adjust_member_balances(
  p_member_id uuid,
  p_comp_delta numeric DEFAULT 0,
  p_time_delta integer DEFAULT 0,
  p_earned_delta numeric DEFAULT 0,
  p_redeemed_delta numeric DEFAULT 0
)
RETURNS public.commander_members
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_row public.commander_members;
BEGIN
  IF p_member_id IS NULL THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: p_member_id is required'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.commander_members m
     SET comp_balance           = round(COALESCE(m.comp_balance, 0) + COALESCE(p_comp_delta, 0), 2),
         comp_lifetime_earned   = GREATEST(0::numeric, round(COALESCE(m.comp_lifetime_earned, 0) + COALESCE(p_earned_delta, 0), 2)),
         comp_lifetime_redeemed = GREATEST(0::numeric, round(COALESCE(m.comp_lifetime_redeemed, 0) + COALESCE(p_redeemed_delta, 0), 2)),
         time_balance_minutes   = COALESCE(m.time_balance_minutes, 0) + COALESCE(p_time_delta, 0),
         updated_at             = now()
   WHERE m.id = p_member_id
  RETURNING m.* INTO v_row;

  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: member % not found', p_member_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_row.comp_balance < 0 THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: comp balance for member % would go negative (delta %, balance before %)',
      p_member_id, COALESCE(p_comp_delta, 0), v_row.comp_balance - COALESCE(p_comp_delta, 0)
      USING ERRCODE = 'P0001';
  END IF;

  IF v_row.time_balance_minutes < 0 THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: prepaid minutes for member % would go negative (delta %, balance before %)',
      p_member_id, COALESCE(p_time_delta, 0), v_row.time_balance_minutes - COALESCE(p_time_delta, 0)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_row;
END $fn$;

REVOKE ALL ON FUNCTION public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)
  TO service_role;

COMMENT ON FUNCTION public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic member balance adjustment RPC. Clamps lifetime comp counters non-negatively for legacy Desk Void compatibility while strictly refusing negative comp_balance or time_balance_minutes with P0001.';

-- ============================================================================
-- 4. public.commander_txn_award_comp
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_txn_award_comp(
  p_member_id uuid,
  p_venue_id integer,
  p_log_amount numeric,
  p_comp_delta numeric DEFAULT 0,
  p_time_delta integer DEFAULT 0,
  p_earned_delta numeric DEFAULT 0,
  p_redeemed_delta numeric DEFAULT 0,
  p_type text DEFAULT 'award'::text,
  p_reason text DEFAULT NULL::text,
  p_authorized_by text DEFAULT NULL::text,
  p_authorized_pin boolean DEFAULT false,
  p_processed_by uuid DEFAULT NULL::uuid,
  p_comp_category text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_member public.commander_members;
  v_txn    public.commander_member_comp_log;
BEGIN
  IF p_member_id IS NULL OR p_venue_id IS NULL THEN
    RAISE EXCEPTION 'commander_txn_award_comp: p_member_id and p_venue_id are required'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.commander_member_comp_log
      (venue_id, member_id, amount, type, reason, authorized_by, authorized_pin,
       processed_by, balance_after, comp_category, notes, idempotency_key)
    VALUES
      (p_venue_id, p_member_id, COALESCE(p_log_amount, 0), COALESCE(p_type, 'award'), p_reason,
       p_authorized_by, COALESCE(p_authorized_pin, false), p_processed_by,
       0, p_comp_category, p_notes, p_idempotency_key)
    RETURNING * INTO v_txn;
  EXCEPTION WHEN unique_violation THEN
    IF p_idempotency_key IS NULL THEN
      RAISE;
    END IF;
    SELECT * INTO v_txn
      FROM public.commander_member_comp_log
     WHERE idempotency_key = p_idempotency_key;
    IF v_txn.id IS NULL THEN
      RAISE;
    END IF;
    IF v_txn.venue_id IS DISTINCT FROM p_venue_id
       OR v_txn.member_id IS DISTINCT FROM p_member_id
       OR v_txn.type IS DISTINCT FROM COALESCE(p_type, 'award')
       OR abs(COALESCE(v_txn.amount, 0)) IS DISTINCT FROM abs(COALESCE(p_log_amount, 0))
       OR COALESCE(v_txn.comp_category, '') IS DISTINCT FROM COALESCE(p_comp_category, '') THEN
      RAISE EXCEPTION 'commander_txn_award_comp: idempotency_key conflict'
        USING ERRCODE = '23505';
    END IF;
    SELECT * INTO v_member
      FROM public.commander_members
     WHERE id = p_member_id;
    RETURN jsonb_build_object(
      'replayed', true,
      'member', to_jsonb(v_member),
      'transaction', to_jsonb(v_txn)
    );
  END;

  v_member := public.commander_adjust_member_balances(
    p_member_id, p_comp_delta, p_time_delta, p_earned_delta, p_redeemed_delta
  );

  -- balance_after is only knowable once the balance has actually moved.
  UPDATE public.commander_member_comp_log l
     SET balance_after = v_member.comp_balance
   WHERE l.id = v_txn.id
  RETURNING l.* INTO v_txn;

  RETURN jsonb_build_object(
    'replayed', false,
    'member', to_jsonb(v_member),
    'transaction', to_jsonb(v_txn)
  );
END $fn$;

REVOKE ALL ON FUNCTION public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)
  TO service_role;

COMMENT ON FUNCTION public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic member comp ledger and balance RPC. Verifies venue_id, member_id, type, abs(amount), and comp_category on idempotency_key replay, raising 23505 on any conflict.';

-- ============================================================================
-- 5. Pre-commit execution probes (all mutations unwound via probe-unwind)
-- ============================================================================

-- @probe-for: public.issue_manual_comp
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121201;
  v_player_id uuid := gen_random_uuid();
  v_bonus_id uuid;
  v_adjust_id uuid;
  v_tx_type text;
  v_bal numeric;
  v_rejected boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'issue_manual_comp'
     AND pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_player_id uuid, p_amount numeric, p_description text, p_staff_id uuid';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'issue_manual_comp header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.issue_manual_comp(integer, uuid, numeric, text, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.issue_manual_comp(integer, uuid, numeric, text, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.issue_manual_comp(integer, uuid, numeric, text, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'issue_manual_comp Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Comp Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', 'probe_' || left(replace(v_player_id::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE service_role;

  v_bonus_id := public.issue_manual_comp(v_venue_id, v_player_id, 25.00, 'Probe bonus', NULL);
  SELECT transaction_type INTO v_tx_type FROM public.commander_comp_transactions WHERE id = v_bonus_id;
  IF v_tx_type IS DISTINCT FROM 'bonus' THEN
    RAISE EXCEPTION 'issue_manual_comp positive expected bonus, got %', v_tx_type;
  END IF;

  v_adjust_id := public.issue_manual_comp(v_venue_id, v_player_id, -10.00, 'Probe adjust', NULL);
  SELECT transaction_type INTO v_tx_type FROM public.commander_comp_transactions WHERE id = v_adjust_id;
  IF v_tx_type IS DISTINCT FROM 'adjust' THEN
    RAISE EXCEPTION 'issue_manual_comp negative expected adjust, got %', v_tx_type;
  END IF;

  SELECT current_balance INTO v_bal
    FROM public.commander_comp_balances
   WHERE venue_id = v_venue_id AND player_id = v_player_id;
  IF v_bal IS DISTINCT FROM 15.00 THEN
    RAISE EXCEPTION 'issue_manual_comp expected balance 15.00, got %', v_bal;
  END IF;

  BEGIN
    PERFORM public.issue_manual_comp(v_venue_id, v_player_id, NULL, 'Probe null', NULL);
  EXCEPTION WHEN raise_exception THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'issue_manual_comp must reject NULL amount';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.redeem_comps
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121201;
  v_player_id uuid := gen_random_uuid();
  v_redemption_id uuid;
  v_tx_type text;
  v_bal numeric;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'redeem_comps'
     AND pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_player_id uuid, p_amount numeric, p_redemption_type text, p_description text, p_staff_id uuid';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'redeem_comps header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.redeem_comps(integer, uuid, numeric, text, text, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.redeem_comps(integer, uuid, numeric, text, text, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.redeem_comps(integer, uuid, numeric, text, text, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'redeem_comps Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Comp Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', 'probe_' || left(replace(v_player_id::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE service_role;

  PERFORM public.issue_manual_comp(v_venue_id, v_player_id, 40.00, 'Probe seed', NULL);
  v_redemption_id := public.redeem_comps(v_venue_id, v_player_id, 15.00, 'food', 'Probe food redeem', NULL);

  SELECT t.transaction_type
    INTO v_tx_type
    FROM public.commander_comp_redemptions r
    JOIN public.commander_comp_transactions t ON t.id = r.transaction_id
   WHERE r.id = v_redemption_id;
  IF v_tx_type IS DISTINCT FROM 'redeem' THEN
    RAISE EXCEPTION 'redeem_comps expected transaction_type redeem, got %', v_tx_type;
  END IF;

  SELECT current_balance INTO v_bal
    FROM public.commander_comp_balances
   WHERE venue_id = v_venue_id AND player_id = v_player_id;
  IF v_bal IS DISTINCT FROM 25.00 THEN
    RAISE EXCEPTION 'redeem_comps expected balance 25.00, got %', v_bal;
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.commander_adjust_member_balances
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121201;
  v_member_id uuid := gen_random_uuid();
  v_row public.commander_members;
  v_comp_refused boolean := false;
  v_time_refused boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'commander_adjust_member_balances'
     AND pg_get_function_identity_arguments(p.oid) = 'p_member_id uuid, p_comp_delta numeric, p_time_delta integer, p_earned_delta numeric, p_redeemed_delta numeric';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'commander_adjust_member_balances header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'commander_adjust_member_balances Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Comp Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_members
    (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status,
     comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes)
  VALUES
    (v_member_id, v_venue_id, 'PROBE-' || left(replace(v_member_id::text, '-', ''), 8),
     'Probe', 'Member', 'standard', 'active', 25.00, 0, 0, 30);

  SET LOCAL ROLE service_role;

  -- Legacy Desk Void: negative lifetime deltas clamp safely to 0 without P0001.
  v_row := public.commander_adjust_member_balances(v_member_id, 10.00, 0, -50.00, -25.00);
  IF v_row.comp_balance IS DISTINCT FROM 35.00
     OR v_row.comp_lifetime_earned IS DISTINCT FROM 0
     OR v_row.comp_lifetime_redeemed IS DISTINCT FROM 0
     OR v_row.time_balance_minutes IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'commander_adjust_member_balances clamp probe returned unexpected row';
  END IF;

  -- Negative comp_balance must still refuse with P0001.
  BEGIN
    PERFORM public.commander_adjust_member_balances(v_member_id, -100.00, 0, 0, 0);
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN
      v_comp_refused := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_comp_refused THEN
    RAISE EXCEPTION 'commander_adjust_member_balances must refuse negative comp_balance with P0001';
  END IF;

  -- Negative time_balance_minutes must still refuse with P0001.
  BEGIN
    PERFORM public.commander_adjust_member_balances(v_member_id, 0, -60, 0, 0);
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN
      v_time_refused := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_time_refused THEN
    RAISE EXCEPTION 'commander_adjust_member_balances must refuse negative time_balance_minutes with P0001';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.commander_txn_award_comp
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_1 integer := -2026121201;
  v_venue_2 integer := -2026121202;
  v_member_1 uuid := gen_random_uuid();
  v_member_2 uuid := gen_random_uuid();
  v_idem_key text := 'probe-idem-' || gen_random_uuid()::text;
  v_res jsonb;
  v_conflict_amt boolean := false;
  v_conflict_member boolean := false;
  v_conflict_venue boolean := false;
  v_conflict_cat boolean := false;
  v_conflict_type boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'commander_txn_award_comp'
     AND pg_get_function_identity_arguments(p.oid) = 'p_member_id uuid, p_venue_id integer, p_log_amount numeric, p_comp_delta numeric, p_time_delta integer, p_earned_delta numeric, p_redeemed_delta numeric, p_type text, p_reason text, p_authorized_by text, p_authorized_pin boolean, p_processed_by uuid, p_comp_category text, p_notes text, p_idempotency_key text';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'commander_txn_award_comp header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'commander_txn_award_comp Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES
    (v_venue_1, 'Comp Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only'),
    (v_venue_2, 'Comp Probe Venue 2', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_members
    (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status,
     comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes)
  VALUES
    (v_member_1, v_venue_1, 'PROBE1-' || left(replace(v_member_1::text, '-', ''), 8),
     'Probe', 'One', 'standard', 'active', 50.00, 50.00, 0, 60),
    (v_member_2, v_venue_1, 'PROBE2-' || left(replace(v_member_2::text, '-', ''), 8),
     'Probe', 'Two', 'standard', 'active', 50.00, 50.00, 0, 60);

  SET LOCAL ROLE service_role;

  -- Initial award succeeds with replayed = false.
  v_res := public.commander_txn_award_comp(
    v_member_1, v_venue_1, 10.00, 10.00, 0, 10.00, 0,
    'award', 'Probe award', 'Probe Staff', false, NULL, 'cash_bonus', 'Probe note', v_idem_key
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'false'
     OR ((v_res->'member'->>'comp_balance')::numeric) IS DISTINCT FROM 60.00 THEN
    RAISE EXCEPTION 'commander_txn_award_comp initial award returned unexpected payload: %', v_res;
  END IF;

  -- Identical retry replays cleanly without double-crediting.
  v_res := public.commander_txn_award_comp(
    v_member_1, v_venue_1, 10.00, 10.00, 0, 10.00, 0,
    'award', 'Probe award', 'Probe Staff', false, NULL, 'cash_bonus', 'Probe note', v_idem_key
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'true'
     OR ((v_res->'member'->>'comp_balance')::numeric) IS DISTINCT FROM 60.00 THEN
    RAISE EXCEPTION 'commander_txn_award_comp exact replay returned unexpected payload: %', v_res;
  END IF;

  -- Mismatched amount must raise 23505.
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_1, v_venue_1, 10000.00, 10000.00, 0, 10000.00, 0,
      'award', 'Probe spoof amount', 'Probe Staff', false, NULL, 'cash_bonus', NULL, v_idem_key
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'commander_txn_award_comp: idempotency_key conflict' THEN
      v_conflict_amt := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_conflict_amt THEN
    RAISE EXCEPTION 'commander_txn_award_comp must raise 23505 on mismatched amount';
  END IF;

  -- Mismatched member_id must raise 23505.
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_2, v_venue_1, 10.00, 10.00, 0, 10.00, 0,
      'award', 'Probe spoof member', 'Probe Staff', false, NULL, 'cash_bonus', NULL, v_idem_key
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'commander_txn_award_comp: idempotency_key conflict' THEN
      v_conflict_member := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_conflict_member THEN
    RAISE EXCEPTION 'commander_txn_award_comp must raise 23505 on mismatched member_id';
  END IF;

  -- Mismatched venue_id must raise 23505.
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_1, v_venue_2, 10.00, 10.00, 0, 10.00, 0,
      'award', 'Probe spoof venue', 'Probe Staff', false, NULL, 'cash_bonus', NULL, v_idem_key
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'commander_txn_award_comp: idempotency_key conflict' THEN
      v_conflict_venue := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_conflict_venue THEN
    RAISE EXCEPTION 'commander_txn_award_comp must raise 23505 on mismatched venue_id';
  END IF;

  -- Mismatched comp_category must raise 23505.
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_1, v_venue_1, 10.00, 10.00, 0, 10.00, 0,
      'award', 'Probe spoof category', 'Probe Staff', false, NULL, 'free_time', NULL, v_idem_key
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'commander_txn_award_comp: idempotency_key conflict' THEN
      v_conflict_cat := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_conflict_cat THEN
    RAISE EXCEPTION 'commander_txn_award_comp must raise 23505 on mismatched comp_category';
  END IF;

  -- Mismatched type must raise 23505.
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_1, v_venue_1, 10.00, -10.00, 0, 0, 10.00,
      'redeem', 'Probe spoof type', 'Probe Staff', false, NULL, 'cash_bonus', NULL, v_idem_key
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'commander_txn_award_comp: idempotency_key conflict' THEN
      v_conflict_type := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_conflict_type THEN
    RAISE EXCEPTION 'commander_txn_award_comp must raise 23505 on mismatched type';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

COMMIT;
