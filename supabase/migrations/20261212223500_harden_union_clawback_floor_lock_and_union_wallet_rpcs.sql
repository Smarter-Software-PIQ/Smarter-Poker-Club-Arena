-- 20261212223500_harden_union_clawback_floor_lock_and_union_wallet_rpcs.sql
--
-- WHAT THIS CHANGES, AND WHY:
--   Hardens four production defects found during the end-to-end cashier & union
--   wallet audit:
--   1. TOCTOU opening-grant floor bypass in public.fn_union_clawback_from_club:
--      Previously `SELECT COALESCE(chip_treasury, 0) INTO v_now FROM clubs` ran
--      without `FOR UPDATE` and the subsequent `UPDATE clubs` checked only
--      `chip_treasury >= p_amount` (omitting `v_floor`), allowing concurrent
--      clawbacks or sends to drop a club below Dan's 100,000 opening-grant floor.
--      We now acquire the union-wallet lock (`pg_advisory_xact_lock` +
--      `union_wallets FOR UPDATE`) then `clubs FOR UPDATE` (matching the lock
--      order of `fn_union_clawback_promo_from_club` and
--      `fn_union_send_to_club_atomic`) and enforce `chip_treasury - p_amount >=
--      v_floor` both before and inside the `UPDATE` predicate.
--   2. Leaked `app.ledger_autoskip_union_wallets` GUC on `IF NOT FOUND` in
--      public.fn_union_clawback_from_club:
--      Previously returning early when `UPDATE clubs` matched no rows left
--      `app.ledger_autoskip_union_wallets = 'true'` set for the remainder of the
--      transaction. We now reset it before returning.
--   3. Missing scale (exact cents) and single-transfer ceiling (`1e9`) checks
--      across public.fn_union_clawback_from_club,
--      public.fn_union_deposit_from_wallet, and
--      public.fn_union_send_to_club_atomic:
--      Sub-cent fractions (e.g. `0.001`) and unbounded amounts (`> 1e9`) are now
--      refused consistently on all three doors.
--   4. Unpinned `pg_temp` search path and missing `lock_timeout` on all three
--      doors:
--      Upgrades `SET search_path TO 'public'` -> `SET search_path TO 'public',
--      'pg_temp'` and adds `SET lock_timeout TO '5s'` while preserving exact
--      live-session (`28000`) guards, `uq_union_wallet_tx_op` idempotency, and
--      least-privilege ACLs.
--
-- @live-proof: position('COALESCE(chip_treasury, 0) - p_amount >= v_floor' in pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure)) > 0 AND (SELECT proconfig @> ARRAY['search_path=public, pg_temp'] FROM pg_proc WHERE oid = 'public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre_images$
DECLARE
  clawback_md5 text;
  deposit_md5 text;
  send_md5 text;
BEGIN
  SELECT md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure))
    INTO clawback_md5;
  IF clawback_md5 IS DISTINCT FROM '02be058a6b044071d0d71a5cfe66fe71' THEN
    RAISE EXCEPTION 'Pre-image mismatch for public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid): got %', clawback_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure))
    INTO deposit_md5;
  IF deposit_md5 IS DISTINCT FROM 'f4c18a761150abd9f814738b1e27100c' THEN
    RAISE EXCEPTION 'Pre-image mismatch for public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid): got %', deposit_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure))
    INTO send_md5;
  IF send_md5 IS DISTINCT FROM '3a12f17d6b21ba4c4c2873b51e318b8b' THEN
    RAISE EXCEPTION 'Pre-image mismatch for public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid): got %', send_md5;
  END IF;
END
$pre_images$;

CREATE OR REPLACE FUNCTION public.fn_union_clawback_from_club(
  p_union_id uuid,
  p_club_id uuid,
  p_amount numeric,
  p_notes text DEFAULT NULL::text,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_lead boolean;
  v_treasury numeric;
  v_after numeric;
  v_floor numeric := 0;
  v_now numeric;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Have At Most Two Decimal Places');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Transfer Limit');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.union_admins ua
     WHERE ua.union_id = p_union_id AND ua.user_id = v_uid AND ua.role = 'union_lead'
  ) OR EXISTS (
    SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = v_uid
  ) INTO v_is_lead;
  IF NOT v_is_lead THEN
    RETURN jsonb_build_object('success', false, 'error', 'union lead access required');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  -- Serialize union_wallets before clubs (matching fn_union_clawback_promo_from_club
  -- and fn_union_send_to_club_atomic) and lock the club row before checking the
  -- 100,000 opening-grant floor so concurrent calls cannot bypass it.
  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));
  PERFORM 1 FROM public.union_wallets WHERE union_id = p_union_id FOR UPDATE;
  SELECT COALESCE(chip_treasury, 0) INTO v_now
    FROM public.clubs
   WHERE id = p_club_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'club not found');
  END IF;

  /* THE OPENING GRANT STAYS IN THE CLUB (Dan, 2026-09-03). A club that
     received the 100,000 opening bank keeps it: a clawback may take the
     treasury down to that floor and no further. Chips the club earned or was
     minted later are above the floor and remain reachable. */
  IF EXISTS (SELECT 1 FROM public.chip_transactions t
              WHERE t.club_id = p_club_id AND t.transaction_type = 'club_opening_grant') THEN
    v_floor := 100000;
  END IF;
  IF v_now - p_amount < v_floor THEN
    RETURN jsonb_build_object('success', false, 'error',
      'the opening grant stays in the club: a clawback may not take the treasury below ' || v_floor::text,
      'club_treasury', v_now, 'floor', v_floor, 'max_clawback', GREATEST(0, v_now - v_floor));
  END IF;

  -- CHIP STANDARD 2.4 (2026-09-03): a clawback is ONE `union_settlement` row
  -- from the club bank to the union bank, keyed and correlated on the op when
  -- one is given. The union_wallets trigger is skipped; the clubs trigger
  -- writes the row with the union bank as its counterparty. Never a refusal.
  PERFORM public.fn_ca_declare_ledger('union_settlement', 'union_bank', p_union_id, NULL,
    CASE WHEN p_op_id IS NOT NULL THEN 'union_clawback:' || p_op_id::text END, ARRAY['union_wallets']);
  IF p_op_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_correlation', p_op_id::text, true);
  END IF;

  UPDATE public.clubs
     SET chip_treasury = COALESCE(chip_treasury, 0) - p_amount
   WHERE id = p_club_id
     AND COALESCE(chip_treasury, 0) >= p_amount
     AND COALESCE(chip_treasury, 0) - p_amount >= v_floor
  RETURNING chip_treasury INTO v_treasury;
  IF NOT FOUND THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    RETURN jsonb_build_object('success', false, 'error', 'insufficient club treasury balance');
  END IF;

  INSERT INTO public.union_wallets (union_id, chip_balance)
  VALUES (p_union_id, p_amount)
  ON CONFLICT (union_id) DO UPDATE
    SET chip_balance = COALESCE(public.union_wallets.chip_balance, 0) + p_amount,
        updated_at = NOW()
  RETURNING chip_balance INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO public.union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, club_id, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'credit', p_amount, v_after, 'clawback',
    p_club_id, p_op_id, COALESCE(NULLIF(p_notes, ''), 'Clawback from club treasury'), v_uid
  );

  INSERT INTO public.chip_transactions (club_id, amount, transaction_type, notes)
  VALUES (p_club_id, p_amount, 'union_clawback',
          COALESCE(NULLIF(p_notes, ''), 'Union clawback from club treasury'));

  RETURN jsonb_build_object(
    'success', true, 'amount', p_amount,
    'club_treasury', v_treasury, 'union_balance', v_after
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_clawback_from_club(uuid, uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_clawback_from_club(uuid, uuid, numeric, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_deposit_from_wallet(
  p_union_id uuid,
  p_amount numeric,
  p_notes text DEFAULT NULL::text,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_lead boolean;
  v_balance numeric;
  v_after numeric;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Have At Most Two Decimal Places');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Transfer Limit');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.union_admins ua
     WHERE ua.union_id = p_union_id AND ua.user_id = v_uid AND ua.role = 'union_lead'
  ) OR EXISTS (
    SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = v_uid
  ) INTO v_is_lead;
  IF NOT v_is_lead THEN
    RETURN jsonb_build_object('success', false, 'error', 'union lead access required');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));
  PERFORM 1 FROM public.union_wallets WHERE union_id = p_union_id FOR UPDATE;

  SELECT balance INTO v_balance FROM public.wallets
   WHERE user_id = v_uid AND wallet_type = 'PLAYER' FOR UPDATE;
  IF v_balance IS NULL OR v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient wallet balance');
  END IF;
  UPDATE public.wallets SET balance = balance - p_amount, updated_at = NOW()
   WHERE user_id = v_uid AND wallet_type = 'PLAYER';

  INSERT INTO public.union_wallets (union_id, chip_balance)
  VALUES (p_union_id, p_amount)
  ON CONFLICT (union_id) DO UPDATE
    SET chip_balance = COALESCE(public.union_wallets.chip_balance, 0) + p_amount,
        updated_at = NOW()
  RETURNING chip_balance INTO v_after;

  INSERT INTO public.union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'credit', p_amount, v_after, 'owner_deposit',
    p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union bank deposit from owner wallet'), v_uid
  );

  RETURN jsonb_build_object('success', true, 'amount', p_amount, 'union_balance', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_deposit_from_wallet(uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_deposit_from_wallet(uuid, numeric, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_send_to_club_atomic(
  p_union_id uuid,
  p_club_id uuid,
  p_amount numeric,
  p_notes text DEFAULT NULL::text,
  p_created_by uuid DEFAULT NULL::uuid,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_balance numeric;
  v_after numeric;
  v_op uuid := COALESCE(p_op_id, gen_random_uuid());
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Have At Most Two Decimal Places');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Transfer Limit');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));
  SELECT chip_balance INTO v_balance FROM public.union_wallets
   WHERE union_id = p_union_id FOR UPDATE;
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient union balance',
                              'balance', v_balance, 'requested', p_amount);
  END IF;

  PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'club not found');
  END IF;

  -- CHIP STANDARD (2026-09-05): the Club Bank route declares itself. ONE
  -- journal row, union_bank -> club_treasury, keyed on the operation. Until
  -- today both halves of this send landed in settlement_suspense as two
  -- unrelated adjustments, which is how the 02:51 UTC sends were found.
  PERFORM public.fn_ca_declare_ledger('union_send', 'union_bank', p_union_id, NULL,
    'union_send_to_club:' || v_op::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_correlation', v_op::text, true);

  UPDATE public.union_wallets
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE union_id = p_union_id
   RETURNING chip_balance INTO v_after;

  UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) + p_amount
   WHERE id = p_club_id;
  IF NOT FOUND THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    RAISE EXCEPTION 'club % not found', p_club_id;
  END IF;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO public.union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, club_id, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'debit', p_amount, v_after, 'manual_transfer',
    p_club_id, p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union transfer to club'), p_created_by
  );
  INSERT INTO public.chip_transactions (club_id, amount, transaction_type, notes)
  VALUES (p_club_id, p_amount, 'union_transfer',
          COALESCE(NULLIF(p_notes, ''), 'Union chip distribution'));

  RETURN jsonb_build_object('success', true, 'amount', p_amount, 'union_balance_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_send_to_club_atomic(uuid, uuid, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_send_to_club_atomic(uuid, uuid, numeric, text, uuid, uuid) TO service_role;

DO $post_images$
DECLARE
  clawback_md5 text;
  deposit_md5 text;
  send_md5 text;
BEGIN
  SELECT md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure))
    INTO clawback_md5;
  IF clawback_md5 IS DISTINCT FROM '30f4695ec1e2af229b9548ecf36c2fd7' THEN
    RAISE EXCEPTION 'Post-image mismatch for public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid): got %', clawback_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure))
    INTO deposit_md5;
  IF deposit_md5 IS DISTINCT FROM '98cad0a6f8f674e774ed7dae771a7a8c' THEN
    RAISE EXCEPTION 'Post-image mismatch for public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid): got %', deposit_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure))
    INTO send_md5;
  IF send_md5 IS DISTINCT FROM '0be8ab4d66bf7a598ed3c4d7eef719f3' THEN
    RAISE EXCEPTION 'Post-image mismatch for public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid): got %', send_md5;
  END IF;
END
$post_images$;

-- @probe-for: public.fn_union_clawback_from_club
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  v_res := public.fn_union_clawback_from_club(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    0.001,
    'probe',
    gen_random_uuid()
  );
  IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE
     OR v_res->>'error' IS DISTINCT FROM 'Amount Must Have At Most Two Decimal Places' THEN
    RAISE EXCEPTION 'probe fn_union_clawback_from_club unexpected result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_deposit_from_wallet
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  v_res := public.fn_union_deposit_from_wallet(
    '00000000-0000-0000-0000-000000000000'::uuid,
    0.001,
    'probe',
    gen_random_uuid()
  );
  IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE
     OR v_res->>'error' IS DISTINCT FROM 'Amount Must Have At Most Two Decimal Places' THEN
    RAISE EXCEPTION 'probe fn_union_deposit_from_wallet unexpected result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
