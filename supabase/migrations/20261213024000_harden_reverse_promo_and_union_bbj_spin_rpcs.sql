-- 20261213024000_harden_reverse_promo_and_union_bbj_spin_rpcs.sql
--
-- WHAT THIS CHANGES, AND WHY:
--   Hardens five production defects found during the secondary end-to-end
--   cashier, promo, and union wallet sweep:
--   1. Missing live-session gate (`28000`) on public.fn_club_bank_reverse:
--      20261211015845 gated the other browser-callable money doors with
--      `fn_caller_session_is_live()`, but fn_club_bank_reverse was omitted,
--      allowing a signed-out/revoked browser JWT to reverse club bank sends
--      whenever 2FA policy is disabled. Restores the `28000` live-session check
--      immediately after `fn_ca_require_second_factor()` and adds `lock_timeout = '5s'`.
--   2. Dead sub-cent scale check and unpinned `pg_temp` on public.fn_promo_disburse:
--      DECLARE rounded `v_amt := round(COALESCE(p_amount, 0), 2)` before
--      `IF v_amt <> round(v_amt, 2)`, making the scale check mathematically dead
--      and silently rounding sub-cent inputs (e.g. `10.005` -> `10.01`). Now
--      validates raw `p_amount` (refusing NULL, NaN, <= 0, sub-cent fractions,
--      and > 1e9), upgrades `search_path = 'public', 'pg_temp'`, and sets
--      `lock_timeout = '5s'` while keeping the op-id advisory lock before the
--      receipt read.
--   3. Silent sub-cent rounding and missing union-wallet advisory lock on
--      public.fn_union_clawback_promo_from_club:
--      Refuses raw sub-cent/NaN/> 1e9 inputs instead of rounding `p_amount`,
--      acquires `pg_advisory_xact_lock('union-wallet:' || p_union_id)` before
--      `union_wallets FOR UPDATE` -> `clubs FOR UPDATE`, and sets `lock_timeout = '5s'`.
--   4. AB-BA deadlock, silent sub-cent rounding, missing 1e9 ceiling, and
--      unpinned `pg_temp` across public.fn_union_bbj_backup_transfer,
--      public.fn_union_fund_bbj_pool, and public.fn_union_promo_send:
--      fn_union_bbj_backup_transfer and fn_union_fund_bbj_pool previously locked
--      `bbj_pools FOR UPDATE` before `union_wallets`, while fn_union_promo_send
--      locked `union_wallets FOR UPDATE` before `bbj_pools`. Standardizes ALL
--      THREE to acquire `pg_advisory_xact_lock('union-wallet:' || p_union_id)`
--      and `union_wallets FOR UPDATE` before `bbj_pools FOR UPDATE` (or `clubs FOR UPDATE`),
--      refuses raw sub-cent/NaN/> 1e9 inputs, pins `pg_temp`, and sets `lock_timeout = '5s'`.
--   5. Sub-cent balance-vs-ledger drift in public.fn_spin_reserve_wallet_fund
--      and public.fn_spin_reserve_wallet_fund_op:
--      fn_spin_reserve_wallet_fund previously moved raw unrounded `p_amount` on
--      `union_wallets` while logging `round(p_amount, 2)` to `chip_ledger`,
--      creating permanent drift on sub-cent inputs. Both functions now refuse
--      raw sub-cent/NaN/> 1e9 inputs, pin `search_path = 'public', 'pg_temp'`,
--      acquire the union-wallet advisory lock, and set `lock_timeout = '5s'`.
--
-- @live-proof: position('fn_caller_session_is_live()' in pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_bbj_backup_transfer(uuid,numeric,text,uuid,uuid,text)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_fund_bbj_pool(uuid,numeric,numeric,numeric,numeric,text,uuid,uuid)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_promo_send(uuid,numeric,text,uuid,uuid,uuid,text)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_spin_reserve_wallet_fund(uuid,numeric,text,text)'::regprocedure)) > 0 AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_spin_reserve_wallet_fund_op(uuid,numeric,text,text,uuid,uuid)'::regprocedure)) > 0 AND (SELECT proconfig @> ARRAY['search_path=public, pg_temp', 'lock_timeout=5s'] FROM pg_proc WHERE oid = 'public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Pin all 8 live production pre-images before touching any function body.
DO $preimage$
DECLARE
  v_reverse_md5  text := md5(pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure));
  v_disburse_md5 text := md5(pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure));
  v_cb_promo_md5 text := md5(pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure));
  v_backup_md5   text := md5(pg_get_functiondef('public.fn_union_bbj_backup_transfer(uuid,numeric,text,uuid,uuid,text)'::regprocedure));
  v_fund_bbj_md5 text := md5(pg_get_functiondef('public.fn_union_fund_bbj_pool(uuid,numeric,numeric,numeric,numeric,text,uuid,uuid)'::regprocedure));
  v_promo_md5    text := md5(pg_get_functiondef('public.fn_union_promo_send(uuid,numeric,text,uuid,uuid,uuid,text)'::regprocedure));
  v_spin_md5     text := md5(pg_get_functiondef('public.fn_spin_reserve_wallet_fund(uuid,numeric,text,text)'::regprocedure));
  v_spin_op_md5  text := md5(pg_get_functiondef('public.fn_spin_reserve_wallet_fund_op(uuid,numeric,text,text,uuid,uuid)'::regprocedure));
BEGIN
  IF v_reverse_md5 <> '2f829b9cbc8a0cbaa61be09a5baf30f3' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_club_bank_reverse: expected 2f829b9cbc8a0cbaa61be09a5baf30f3, got %', v_reverse_md5;
  END IF;
  IF v_disburse_md5 <> 'de34483e3c24ecdebab886513505c1a8' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_promo_disburse: expected de34483e3c24ecdebab886513505c1a8, got %', v_disburse_md5;
  END IF;
  IF v_cb_promo_md5 <> '9bc716af4d6a9bcfc7cffb0b1673413b' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_union_clawback_promo_from_club: expected 9bc716af4d6a9bcfc7cffb0b1673413b, got %', v_cb_promo_md5;
  END IF;
  IF v_backup_md5 <> '007ba53b1442b0e6f8215c8359c4633b' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_union_bbj_backup_transfer: expected 007ba53b1442b0e6f8215c8359c4633b, got %', v_backup_md5;
  END IF;
  IF v_fund_bbj_md5 <> '9f42e8cbfbec83827f34c2dc376954e1' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_union_fund_bbj_pool: expected 9f42e8cbfbec83827f34c2dc376954e1, got %', v_fund_bbj_md5;
  END IF;
  IF v_promo_md5 <> '2681694e62f1b5f858245d011bf763c3' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_union_promo_send: expected 2681694e62f1b5f858245d011bf763c3, got %', v_promo_md5;
  END IF;
  IF v_spin_md5 <> '52e35b3f29496a4d42f5898ebf5d984d' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_spin_reserve_wallet_fund: expected 52e35b3f29496a4d42f5898ebf5d984d, got %', v_spin_md5;
  END IF;
  IF v_spin_op_md5 <> '19acc4531a675fdfa24c30b7a00dfca6' THEN
    RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_spin_reserve_wallet_fund_op: expected 19acc4531a675fdfa24c30b7a00dfca6, got %', v_spin_op_md5;
  END IF;
END;
$preimage$;

-- 2. public.fn_club_bank_reverse: restore missing 28000 live-session guard + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_club_bank_reverse(
  p_transaction_id uuid,
  p_reason text DEFAULT NULL::text,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_club uuid; v_amount numeric; v_intent jsonb; v_gate jsonb; v_result jsonb;
BEGIN
  -- Staff action: second factor when its policy row says so (20261211030036).
  PERFORM public.fn_ca_require_second_factor();
  -- A dead session moves no money and changes no role (20261213024000).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_op_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'A Retry Key Is Required'); END IF;
  SELECT club_id, amount INTO v_club, v_amount
    FROM public.chip_transactions WHERE id = p_transaction_id;
  v_intent := jsonb_build_object(
    'actor', auth.uid(), 'club', v_club, 'action', 'club_bank_reversal',
    'referenced_transaction', p_transaction_id, 'amount', v_amount,
    'reason', coalesce(nullif(btrim(p_reason), ''), 'Club Bank Send Reversed'));
  v_gate := public.fn_cashier_exact_intent_begin('club_bank_reversal', v_club, p_op_id, v_intent);
  IF v_gate ->> 'state' = 'return' THEN RETURN v_gate -> 'response'; END IF;
  v_result := public.fn_club_bank_reverse_core_20261004(p_transaction_id, p_reason, p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id, v_result);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_club_bank_reverse(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_bank_reverse(uuid, text, uuid) TO authenticated, service_role;

-- 3. public.fn_promo_disburse: validate raw p_amount (fixes dead scale check), pin pg_temp + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_promo_disburse(
  p_source_kind text,
  p_source_id uuid,
  p_target_kind text,
  p_target_id uuid,
  p_amount numeric,
  p_note text DEFAULT NULL::text,
  p_club_id uuid DEFAULT NULL::uuid,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_service  boolean := public.fn_caller_is_engine();
  v_amt      numeric;
  v_op       uuid := COALESCE(p_op_id, gen_random_uuid());
  v_src      text := lower(COALESCE(p_source_kind, ''));
  v_tgt      text := lower(COALESCE(p_target_kind, ''));
  v_avail    numeric;
  v_after    numeric;
  v_to_after numeric;
  v_club     uuid;
  v_union    uuid;
  v_prior    record;
  v_tx       uuid;
  v_lands_as text;
  v_member_skip text := current_setting('app.ledger_autoskip_club_members', true);
BEGIN
  -- A dead session moves no money and changes no role (20261211232145).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_actor IS NULL AND NOT v_service THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF v_src NOT IN ('union', 'club') THEN
    RETURN jsonb_build_object('success', false, 'error', 'source must be union or club');
  END IF;
  IF v_tgt NOT IN ('club', 'player') THEN
    RETURN jsonb_build_object('success', false, 'error', 'target must be club or player');
  END IF;
  IF v_src = 'club' AND v_tgt = 'club' THEN
    RETURN jsonb_build_object('success', false, 'error', 'a club disburses promo to its players, not to a club');
  END IF;
  IF p_source_id IS NULL OR p_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'source and target are required');
  END IF;

  -- ONE DISBURSEMENT PER RETRY KEY (2026-12-10). The receipt read below used
  -- to run before any lock, so a second call with the same op id that read
  -- "no receipt" while the first was still open, and then took the club lane
  -- after the first committed, paid a second time. The key is now held first:
  -- the second call waits here for the first to finish and then reads its
  -- receipt (each statement of a read-committed caller takes a new snapshot).
  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('promo-disburse-op:' || v_op::text, 0));
  END IF;

  SELECT id, amount, metadata INTO v_prior
    FROM chip_transactions
   WHERE transaction_type = 'promo_disbursement'
     AND metadata ->> 'op_id' = v_op::text
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'replayed', true,
      'transaction_id', v_prior.id, 'amount', v_prior.amount,
      'source_after', (v_prior.metadata ->> 'source_after')::numeric,
      'recipient_after', (v_prior.metadata ->> 'recipient_after')::numeric);
  END IF;

  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Be Greater Than Zero');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Chips Move In Hundredths At Most');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;
  v_amt := p_amount;

  IF v_src = 'union' THEN
    v_union := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM unions u WHERE u.id = v_union AND u.owner_id = v_actor) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Union Owner May Disburse Union Promo');
    END IF;
  ELSE
    v_club := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM clubs c WHERE c.id = v_club AND c.owner_id = v_actor)
       AND NOT EXISTS (
         SELECT 1 FROM club_members m
          WHERE m.club_id = v_club AND m.user_id = v_actor
            AND m.role IN ('owner', 'co_owner')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner May Disburse Club Promo');
    END IF;
  END IF;

  IF v_tgt = 'club' THEN
    IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                    WHERE uc.union_id = v_union AND uc.club_id = p_target_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
    END IF;
    v_club := p_target_id;
  ELSE
    IF v_src = 'union' THEN
      v_club := p_club_id;
      IF v_club IS NULL THEN
        SELECT m.club_id INTO v_club
          FROM club_members m
         WHERE (EXISTS(SELECT 1 FROM union_clubs uc WHERE uc.club_id=m.club_id AND uc.union_id=v_union)
                 OR (m.club_id=v_union AND EXISTS(SELECT 1 FROM clubs c WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)))
           AND m.user_id = p_target_id
           AND COALESCE(m.status, 'active') IN ('active', 'approved')
         ORDER BY m.updated_at DESC NULLS LAST
         LIMIT 1;
      END IF;
      IF v_club IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not In Any Club Of This Union');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                      WHERE uc.union_id = v_union AND uc.club_id = v_club)
         AND NOT (v_club=v_union AND EXISTS(SELECT 1 FROM clubs c
                    WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM club_members m
                    WHERE m.club_id = v_club AND m.user_id = p_target_id
                      AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not An Active Member Of That Club');
    END IF;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:'||v_club::text,0)) OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||v_club::text,0)) THEN RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE='55P03'; END IF;

  IF v_src = 'union' THEN
    SELECT COALESCE(promo_wallet, 0) INTO v_avail
      FROM union_wallets WHERE union_id = v_union FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Union Wallet Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', v_union, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE union_wallets
       SET promo_wallet = promo_wallet - v_amt, updated_at = now()
     WHERE union_id = v_union
     RETURNING round(promo_wallet, 2) INTO v_after;
  ELSE
    SELECT COALESCE(promo_balance, 0) INTO v_avail
      FROM clubs WHERE id = v_club FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'promo_wallet', v_club, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['clubs']);
    PERFORM set_config('app.ledger_counterparty_label', 'clubs.promo_balance', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE clubs
       SET promo_balance = promo_balance - v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_after;
  END IF;

  IF v_tgt = 'club' THEN
    v_lands_as := 'club_promo_wallet';
    UPDATE clubs
       SET promo_balance = COALESCE(promo_balance, 0) + v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_to_after;
  ELSE
    v_lands_as := 'ordinary_chips';
    -- The common member writer has no source-column label. This promo door
    -- owns its exact union-promo leg; leave every other caller's writer alone.
    IF v_src = 'union' THEN
      PERFORM set_config('app.ledger_autoskip_club_members', '1', true);
    END IF;
    UPDATE club_members
       SET chip_balance = COALESCE(chip_balance, 0) + v_amt, updated_at = now()
     WHERE club_id = v_club AND user_id = p_target_id
     RETURNING round(chip_balance, 2) INTO v_to_after;
    IF v_src = 'union' THEN
      INSERT INTO public.chip_ledger
        (performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
         amount,category,club_id,union_id,description,
         pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
      VALUES
        (COALESCE(v_actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
         'union_wallet',v_union,'union_wallets.promo_wallet',
         'player_wallet',p_target_id,'club_members.chip_balance',
         v_amt,'promo',v_club,v_union,'Union Promo Disbursement',
         v_avail,v_after,v_to_after-v_amt,v_to_after);
      PERFORM set_config('app.ledger_autoskip_club_members',COALESCE(v_member_skip,''),true);
    END IF;
  END IF;

  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);

  IF v_to_after IS NULL THEN
    RAISE EXCEPTION 'promo disbursement credit found no row: % %', v_tgt, p_target_id;
  END IF;

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES
    (v_club, v_actor,
     CASE WHEN v_tgt = 'player' THEN p_target_id END,
     v_amt, 'promo_disbursement',
     COALESCE(NULLIF(btrim(p_note), ''), 'Promo Disbursement'),
     jsonb_build_object('op_id', v_op,
                        'source_kind', v_src, 'source_id', p_source_id,
                        'target_kind', v_tgt, 'target_id', p_target_id,
                        'authorised_by', v_actor,
                        'source_after', v_after,
                        'recipient_after', v_to_after,
                        'lands_as', v_lands_as),
     v_to_after)
  RETURNING id INTO v_tx;

  IF v_src = 'union' THEN
    INSERT INTO union_wallet_transactions
      (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by)
    VALUES
      (v_union, v_club, 'promo_wallet', 'debit', v_amt, v_after, 'promo_disbursement',
       COALESCE(NULLIF(btrim(p_note), ''), 'Promo disbursed by the union owner')
         || ' (' || v_tgt || ')',
       v_actor);
  END IF;

  RETURN jsonb_build_object('success', true, 'replayed', false,
    'transaction_id', v_tx, 'op_id', v_op, 'amount', v_amt,
    'source_kind', v_src, 'target_kind', v_tgt, 'club_id', v_club,
    'source_after', v_after, 'recipient_after', v_to_after,
    'lands_as', v_lands_as);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_promo_disburse(text, uuid, text, uuid, numeric, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_promo_disburse(text, uuid, text, uuid, numeric, text, uuid, uuid) TO authenticated, service_role;

-- 4. public.fn_union_clawback_promo_from_club: reject raw sub-cent/NaN/>1e9, serialize union lock + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_union_clawback_promo_from_club(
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
  v_uid       uuid := auth.uid();
  v_amt       numeric;
  v_op        uuid := COALESCE(p_op_id, gen_random_uuid());
  v_is_lead   boolean;
  v_club_name text;
  v_pot_after numeric;
  v_after     numeric;
  v_note      text;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be to two decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;
  v_amt := p_amount;

  SELECT EXISTS (
    SELECT 1 FROM union_admins ua
     WHERE ua.union_id = p_union_id AND ua.user_id = v_uid AND ua.role = 'union_lead'
  ) OR EXISTS (
    SELECT 1 FROM unions u WHERE u.id = p_union_id AND u.owner_id = v_uid
  ) INTO v_is_lead;
  IF NOT v_is_lead THEN
    RETURN jsonb_build_object('success', false, 'error', 'union lead access required');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));
  PERFORM 1 FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  SELECT c.name INTO v_club_name FROM clubs c WHERE c.id = p_club_id FOR UPDATE;
  IF v_club_name IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'club not found');
  END IF;
  v_note := COALESCE(NULLIF(btrim(p_notes), ''),
                     'Promo Pulled Back From ' || v_club_name || ' Promo Wallet');

  PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', p_union_id, NULL,
    'union_promo_clawback:' || v_op::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_correlation', v_op::text, true);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);

  UPDATE clubs
     SET promo_balance = COALESCE(promo_balance, 0) - v_amt, updated_at = now()
   WHERE id = p_club_id AND COALESCE(promo_balance, 0) >= v_amt
   RETURNING promo_balance INTO v_pot_after;
  IF NOT FOUND THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    RETURN jsonb_build_object('success', false, 'error', 'insufficient club promo wallet balance',
      'club_promo', (SELECT COALESCE(promo_balance, 0) FROM clubs WHERE id = p_club_id),
      'requested', v_amt);
  END IF;

  UPDATE union_wallets
     SET promo_wallet = COALESCE(promo_wallet, 0) + v_amt, updated_at = now()
   WHERE union_id = p_union_id
   RETURNING promo_wallet INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions
    (union_id, club_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, p_club_id, 'promo_wallet', 'credit', v_amt, v_after, 'promo_clawback', v_op,
     v_note, v_uid);

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
  VALUES
    (p_club_id, v_uid, NULL, v_amt, 'union_promo_clawback', v_note, v_pot_after,
     jsonb_build_object('union_id', p_union_id, 'op_id', v_op,
                        'source', 'club_promo_wallet',
                        'club_promo_after', v_pot_after,
                        'union_promo_after', v_after));

  RETURN jsonb_build_object('success', true, 'amount', v_amt, 'op_id', v_op,
                            'club_promo_after', v_pot_after, 'promo_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_clawback_promo_from_club(uuid, uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_clawback_promo_from_club(uuid, uuid, numeric, text, uuid) TO authenticated, service_role;

-- 5. public.fn_union_bbj_backup_transfer: canonical union_wallets -> bbj_pools lock order, raw scale/ceiling, pg_temp + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_union_bbj_backup_transfer(
  p_union_id uuid,
  p_amount numeric,
  p_destination text,
  p_op_id uuid,
  p_created_by uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_amt     numeric;
  v_pool_id uuid;
  v_backup  numeric;
  v_main    numeric;
  v_promo_after numeric;
  v_res jsonb;
BEGIN
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be to two decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount exceeds single transfer limit');
  END IF;
  v_amt := p_amount;
  IF p_destination NOT IN ('main', 'promo') THEN
    RETURN jsonb_build_object('success', false, 'error', 'destination must be main or promo');
  END IF;
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'op_id_required');
  END IF;

  -- Canonical lock order across all union BBJ/promo doors:
  -- union-wallet advisory lock -> union_wallets -> bbj_pools.
  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));
  PERFORM 1 FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;

  SELECT id, COALESCE(backup_balance,0), COALESCE(main_balance,0)
    INTO v_pool_id, v_backup, v_main
    FROM bbj_pools
   WHERE union_id = p_union_id AND status = 'active'
   FOR UPDATE;

  IF v_pool_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no active BBJ pool for this union');
  END IF;
  IF v_backup-public.fn_bbj_parked_reserve(v_pool_id,'backup') < v_amt THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient backup balance',
                              'available', v_backup-public.fn_bbj_parked_reserve(v_pool_id,'backup'), 'requested', v_amt);
  END IF;

  IF p_destination = 'main' THEN
    -- A bank move inside the pool: declared, recorded, idempotent on the op id.
    v_res := public.fn_bbj_move_between_banks(v_pool_id, 'backup', 'main', v_amt,
               COALESCE(NULLIF(p_notes, ''), 'union owner: BBJ backup -> main jackpot'),
               'union-backup-transfer:' || p_op_id::text);
    IF (v_res->>'ok')::boolean IS DISTINCT FROM true THEN
      RETURN jsonb_build_object('success', false, 'error', COALESCE(v_res->>'reason', 'move refused'));
    END IF;
    IF (v_res->>'replayed')::boolean THEN
      RETURN jsonb_build_object('success', false, 'duplicate', true, 'error', 'operation already processed');
    END IF;

    -- 'bbj_wallet', not 'bbj_pool': the CHECK constraint on this table lists
    -- six wallet names and bbj_pool is not one of them. The chips never left
    -- the BBJ system, they changed bank inside it.
    INSERT INTO union_wallet_transactions
      (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
    VALUES
      (p_union_id, 'bbj_wallet', 'debit', v_amt, v_main + v_amt, 'bbj_backup_to_main', p_op_id,
       COALESCE(NULLIF(p_notes, ''), 'BBJ backup -> main jackpot'), p_created_by);

    RETURN jsonb_build_object('success', true, 'destination', 'main', 'amount', v_amt,
                              'pool_id', v_pool_id,
                              'backup_after', v_backup - v_amt,
                              'main_after', v_main + v_amt);
  END IF;

  /* DECLARED (Phase 4.3): the reserve leaves the pool for the union's promo
     wallet. The pool debit is journalled bbj_pool -> union_wallet; the wallet
     credit is autoskipped so the one move is one leg. */
  PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', p_union_id, NULL,
                                      'bbj_backup_to_promo:' || p_op_id::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
  UPDATE bbj_pools
     SET backup_balance = COALESCE(backup_balance,0) - v_amt, updated_at = now()
   WHERE id = v_pool_id;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  INSERT INTO union_wallets (union_id, promo_wallet)
  VALUES (p_union_id, v_amt)
  ON CONFLICT (union_id) DO UPDATE
    SET promo_wallet = COALESCE(union_wallets.promo_wallet, 0) + EXCLUDED.promo_wallet,
        updated_at = now()
  RETURNING promo_wallet INTO v_promo_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  IF v_promo_after IS NULL THEN
    RAISE EXCEPTION 'promo wallet credit failed for union %', p_union_id;
  END IF;

  INSERT INTO union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, 'promo_wallet', 'credit', v_amt, v_promo_after, 'bbj_backup_to_promo', p_op_id,
     COALESCE(NULLIF(p_notes, ''), 'BBJ backup -> promo wallet'), p_created_by);

  RETURN jsonb_build_object('success', true, 'destination', 'promo', 'amount', v_amt,
                            'pool_id', v_pool_id,
                            'backup_after', v_backup - v_amt,
                            'promo_after', v_promo_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_bbj_backup_transfer(uuid, numeric, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_bbj_backup_transfer(uuid, numeric, text, uuid, uuid, text) TO service_role;

-- 6. public.fn_union_fund_bbj_pool: canonical union_wallets -> bbj_pools lock order, 1e9 ceiling, pg_temp + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_union_fund_bbj_pool(
  p_union_id uuid,
  p_amount numeric,
  p_main_pct numeric DEFAULT 50,
  p_backup_pct numeric DEFAULT 25,
  p_promo_pct numeric DEFAULT 25,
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
  v_pool_id uuid;
  v_main numeric;
  v_backup numeric;
  v_promo numeric;
BEGIN
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0, to two decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount exceeds single transfer limit');
  END IF;
  IF ROUND(COALESCE(p_main_pct,0) + COALESCE(p_backup_pct,0) + COALESCE(p_promo_pct,0)) <> 100 THEN
    RETURN jsonb_build_object('success', false, 'error', 'split percentages must total 100');
  END IF;

  -- Canonical lock order: union-wallet advisory lock -> union_wallets -> bbj_pools.
  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));

  SELECT chip_balance INTO v_balance FROM union_wallets
   WHERE union_id = p_union_id FOR UPDATE;
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient union chip balance',
                              'balance', v_balance, 'requested', p_amount);
  END IF;

  SELECT id INTO v_pool_id FROM bbj_pools WHERE union_id = p_union_id AND status = 'active' FOR UPDATE;
  IF v_pool_id IS NULL THEN
    RAISE EXCEPTION 'no active BBJ pool for union %', p_union_id;
  END IF;

  /* DECLARED (Phase 4.3): one move, union bank -> the pool's banks. The
     union-side write is autoskipped; the pool-side writes are journalled as
     union_wallet -> bbj_pool, one leg per bank, which is what the per-bank
     reconcile reads. */
  PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
  UPDATE union_wallets
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE union_id = p_union_id
   RETURNING chip_balance INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  v_main   := ROUND(p_amount * p_main_pct / 100.0, 2);
  v_backup := ROUND(p_amount * p_backup_pct / 100.0, 2);
  v_promo  := ROUND(p_amount - v_main - v_backup, 2);
  PERFORM public.fn_ca_declare_ledger('transfer', 'union_wallet', p_union_id, NULL,
                                      CASE WHEN p_op_id IS NULL THEN NULL ELSE 'bbj_fund:' || p_op_id::text END, NULL);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.chip_balance', true);
  UPDATE bbj_pools
     SET main_balance      = COALESCE(main_balance, 0) + v_main,
         backup_balance    = COALESCE(backup_balance, 0) + v_backup,
         promo_balance     = COALESCE(promo_balance, 0) + v_promo,
         total_contributed = COALESCE(total_contributed, 0) + p_amount,
         updated_at        = NOW()
   WHERE id = v_pool_id;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  INSERT INTO union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'debit', p_amount, v_after, 'bbj_fund',
    p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union bank -> shared BBJ pool'), p_created_by
  );

  RETURN jsonb_build_object(
    'success', true, 'amount', p_amount, 'pool_id', v_pool_id,
    'main', v_main, 'backup', v_backup, 'promo', v_promo,
    'union_balance_after', v_after
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_fund_bbj_pool(uuid, numeric, numeric, numeric, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_fund_bbj_pool(uuid, numeric, numeric, numeric, numeric, text, uuid, uuid) TO service_role;

-- 7. public.fn_union_promo_send: canonical lock order, raw scale/ceiling, pg_temp + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_union_promo_send(
  p_union_id uuid,
  p_amount numeric,
  p_destination text,
  p_club_id uuid,
  p_op_id uuid,
  p_created_by uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_amt        numeric;
  v_actor      uuid := COALESCE(p_created_by, auth.uid());
  v_promo      numeric;
  v_after      numeric;
  v_club_after numeric;
  v_pool_id    uuid;
  v_club_name  text;
  v_note       text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.fn_union_can_manage_wallets(p_union_id, auth.uid()) THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Only the union owner, co-owner or an admin can send from union wallets.');
  END IF;
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be to two decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount exceeds single transfer limit');
  END IF;
  v_amt := p_amount;
  IF p_destination NOT IN ('club', 'bbj_main') THEN
    RETURN jsonb_build_object('success', false, 'error', 'destination must be club or bbj_main');
  END IF;
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'op_id_required');
  END IF;

  -- Canonical lock order: union-wallet advisory lock -> union_wallets -> clubs/bbj_pools.
  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));

  SELECT COALESCE(promo_wallet, 0) INTO v_promo
    FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;
  IF v_promo IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_promo < v_amt THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient promo balance',
                              'available', v_promo, 'requested', v_amt);
  END IF;

  IF p_destination = 'club' THEN
    IF p_club_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club_id required');
    END IF;
    -- A union may only fund ITS OWN clubs. Without this a promo transfer is a
    -- chip mint into any club in the database.
    IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                    WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
    END IF;
    SELECT c.name INTO v_club_name FROM clubs c WHERE c.id = p_club_id FOR UPDATE;
    IF v_club_name IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club not found');
    END IF;
    v_note := COALESCE(NULLIF(btrim(p_notes), ''), 'Union Promo Wallet To ' || v_club_name || ' Promo Wallet');

    -- CHIP STANDARD 2.4: ONE journal row, union_wallet -> promo_wallet(club).
    -- The union_wallets trigger is skipped; the clubs trigger writes the row
    -- with the union wallet as its counterparty.
    PERFORM public.fn_ca_declare_ledger('promo_send', 'union_wallet', p_union_id, NULL,
      'union_promo_to_club:' || p_op_id::text, ARRAY['union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
    PERFORM set_config('app.ledger_correlation', p_op_id::text, true);

    UPDATE union_wallets SET promo_wallet = promo_wallet - v_amt, updated_at = now()
     WHERE union_id = p_union_id RETURNING promo_wallet INTO v_after;

    -- THE CLUB'S PROMO WALLET. Not chip_treasury: that is the Club Bank, and
    -- a promo send that lands there is a promo send nobody can find.
    UPDATE clubs SET promo_balance = COALESCE(promo_balance, 0) + v_amt, updated_at = now()
     WHERE id = p_club_id RETURNING promo_balance INTO v_club_after;

    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

    INSERT INTO union_wallet_transactions
      (union_id, club_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
    VALUES
      (p_union_id, p_club_id, 'promo_wallet', 'debit', v_amt, v_after, 'promo_to_club', p_op_id,
       v_note, v_actor);

    INSERT INTO chip_transactions
      (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
    VALUES
      (p_club_id, v_actor, NULL, v_amt, 'union_promo_to_club', v_note, v_club_after,
       jsonb_build_object('union_id', p_union_id, 'op_id', p_op_id,
                          'destination', 'club_promo_wallet',
                          'union_promo_after', v_after,
                          'club_promo_after', v_club_after));

    RETURN jsonb_build_object('success', true, 'destination', 'club', 'amount', v_amt,
                              'promo_after', v_after,
                              'club_promo_after', v_club_after,
                              'club_treasury_after', NULL);
  END IF;

  -- destination = 'bbj_main'
  SELECT id INTO v_pool_id FROM bbj_pools WHERE union_id = p_union_id AND status = 'active' FOR UPDATE;
  IF v_pool_id IS NULL THEN
    RAISE EXCEPTION 'no active BBJ pool for union %', p_union_id;
  END IF;

  -- CHIP STANDARD (2026-09-05): this branch is a jackpot door and declares
  -- itself like every other one (Phase 4.3). ONE journal row,
  -- union_wallet -> bbj_pool (bbj_pools.main_balance), keyed on the
  -- operation, so the BBJ meter sees the seed and nothing lands in suspense.
  PERFORM public.fn_ca_declare_ledger('promo_send', 'union_wallet', p_union_id, NULL,
    'union_promo_to_bbj:' || p_op_id::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
  PERFORM set_config('app.ledger_correlation', p_op_id::text, true);

  UPDATE union_wallets SET promo_wallet = promo_wallet - v_amt, updated_at = now()
   WHERE union_id = p_union_id RETURNING promo_wallet INTO v_after;

  UPDATE bbj_pools
     SET main_balance = COALESCE(main_balance,0) + v_amt,
         pool_amount  = COALESCE(pool_amount,0)  + v_amt,
         updated_at   = now()
   WHERE id = v_pool_id;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, 'promo_wallet', 'debit', v_amt, v_after, 'promo_to_bbj_main', p_op_id,
     COALESCE(NULLIF(p_notes, ''), 'Promo wallet -> main jackpot'), v_actor);

  RETURN jsonb_build_object('success', true, 'destination', 'bbj_main', 'amount', v_amt,
                            'promo_after', v_after, 'pool_id', v_pool_id);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_promo_send(uuid, numeric, text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_promo_send(uuid, numeric, text, uuid, uuid, uuid, text) TO service_role;

-- 8. public.fn_spin_reserve_wallet_fund & fn_spin_reserve_wallet_fund_op: eliminate sub-cent balance-vs-ledger drift, pin pg_temp + lock_timeout=5s.
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_wallet_fund(
  p_union_id uuid,
  p_amount numeric,
  p_from_wallet text DEFAULT NULL::text,
  p_note text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE v_from numeric; v_after numeric; v_res numeric; v_saved jsonb;
BEGIN
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_two_decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_exceeds_limit');
  END IF;

  /* NOT FROM NOWHERE (2026-10-02, 20261002140203). With no source wallet
     this credited spin_reserve_wallet out of thin air ("operator deposit")
     with no counterparty. The only reachable caller,
     fn_spin_reserve_wallet_fund_op, already refuses that; the core now does
     too. Chips enter a union through its mint. */
  IF p_from_wallet IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'source_wallet_required',
      'allowed', jsonb_build_array('promo_wallet', 'rake_wallet', 'chip_balance'));
  END IF;
  IF p_from_wallet NOT IN ('promo_wallet','rake_wallet','chip_balance') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unsupported_source_wallet');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:' || p_union_id::text, 0));

  -- NOT ON CONFLICT: union_wallets carries no advertised unique constraint on
  -- union_id, and an ON CONFLICT naming a column without one is a runtime
  -- error rather than a no-op.
  INSERT INTO public.union_wallets (union_id)
  SELECT p_union_id
   WHERE NOT EXISTS (SELECT 1 FROM public.union_wallets w WHERE w.union_id = p_union_id);

  SELECT CASE p_from_wallet
           WHEN 'promo_wallet' THEN promo_wallet
           WHEN 'rake_wallet'  THEN rake_wallet
           ELSE chip_balance
         END
    INTO v_from
    FROM public.union_wallets
   WHERE union_id = p_union_id
   FOR UPDATE;
  IF COALESCE(v_from,0) < p_amount THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'insufficient_union_funds',
      'wallet', p_from_wallet, 'available', COALESCE(v_from,0), 'requested', p_amount);
  END IF;

  /* THE UNION NAMES ITS OWN MOVE (2026-10-02, 20261002140203). The promo,
     rake and Spin reserve sub-wallets are one ledger account (union_wallet);
     moving between them moves no balance the ledger counts, so the
     union_wallets journal stands down and no leg is owed. From the main bank
     it is a real transfer, union_bank -> union_wallet, written here as one
     leg naming the union on both sides - the shape every declaring union
     payer writes, and the one the accounting invoice can address (a leg
     naming the wallet row was refused: accounting_invoice_recipient_missing,
     measured 2026-10-02). */
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);

  IF p_from_wallet = 'promo_wallet' THEN
    UPDATE public.union_wallets SET promo_wallet = promo_wallet - p_amount, updated_at = now()
     WHERE union_id = p_union_id RETURNING promo_wallet INTO v_after;
  ELSIF p_from_wallet = 'rake_wallet' THEN
    UPDATE public.union_wallets SET rake_wallet = rake_wallet - p_amount, updated_at = now()
     WHERE union_id = p_union_id RETURNING rake_wallet INTO v_after;
  ELSE
    UPDATE public.union_wallets SET chip_balance = chip_balance - p_amount, updated_at = now()
     WHERE union_id = p_union_id RETURNING chip_balance INTO v_after;
  END IF;
  INSERT INTO public.union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, notes)
  VALUES (p_union_id, p_from_wallet, 'debit', p_amount, v_after,
          'spin_reserve_wallet_fund',
          COALESCE(p_note, 'moved to the Spin reserve wallet'));

  UPDATE public.union_wallets
     SET spin_reserve_wallet = spin_reserve_wallet + p_amount, updated_at = now()
   WHERE union_id = p_union_id RETURNING spin_reserve_wallet INTO v_res;

  IF p_from_wallet = 'chip_balance' THEN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label,
       to_type, to_entity_id, to_label,
       amount, category, union_id, description)
    VALUES (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
            'union_bank', p_union_id, 'union_wallets.chip_balance',
            'union_wallet', p_union_id, 'union_wallets.spin_reserve_wallet',
            round(p_amount, 2), 'treasury_transfer', p_union_id,
            'union main bank funded the Spin reserve wallet (fn_spin_reserve_wallet_fund)');
  END IF;

  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  INSERT INTO public.union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, notes)
  VALUES (p_union_id, 'spin_reserve_wallet', 'credit', p_amount, v_res,
          'spin_reserve_wallet_fund',
          COALESCE(p_note, format('from %s', p_from_wallet)));

  RETURN jsonb_build_object('ok', true, 'spin_reserve_wallet', v_res);
END; $function$;

REVOKE ALL ON FUNCTION public.fn_spin_reserve_wallet_fund(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_reserve_wallet_fund(uuid, numeric, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_spin_reserve_wallet_fund_op(
  p_union_id uuid,
  p_amount numeric,
  p_from_wallet text,
  p_note text,
  p_op_id uuid,
  p_created_by uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_res     jsonb;
  v_before  uuid[];
  v_target  uuid;
  v_stamped int;
BEGIN
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'op_id_required');
  END IF;
  IF p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_two_decimals');
  END IF;
  IF p_amount > 1e9 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_exceeds_limit');
  END IF;

  IF p_from_wallet IS NULL OR p_from_wallet NOT IN ('promo_wallet', 'rake_wallet', 'chip_balance') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'source_wallet_required',
      'allowed', jsonb_build_array('promo_wallet', 'rake_wallet', 'chip_balance'));
  END IF;

  BEGIN
    SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_before
      FROM public.union_wallet_transactions
     WHERE union_id = p_union_id
       AND tx_type  = 'spin_reserve_wallet_fund'
       AND wallet   = 'spin_reserve_wallet'
       AND period_id IS NULL;

    v_res := public.fn_spin_reserve_wallet_fund(p_union_id, p_amount, p_from_wallet, p_note);

    -- A business refusal moved nothing and claims no op id, so it is returned
    -- as-is and may be retried.
    IF COALESCE((v_res ->> 'ok')::boolean, false) IS NOT TRUE THEN
      RETURN v_res;
    END IF;

    SELECT id INTO v_target
      FROM public.union_wallet_transactions
     WHERE union_id  = p_union_id
       AND tx_type   = 'spin_reserve_wallet_fund'
       AND wallet    = 'spin_reserve_wallet'
       AND direction = 'credit'
       AND period_id IS NULL
       AND NOT (id = ANY (v_before))
     ORDER BY created_at DESC, id DESC
     LIMIT 1;

    IF v_target IS NULL THEN
      RAISE EXCEPTION 'spin reserve fund wrote no credit row for op %', p_op_id;
    END IF;

    UPDATE public.union_wallet_transactions t
       SET period_id  = p_op_id,
           created_by = COALESCE(p_created_by, t.created_by)
     WHERE t.id = v_target;
    GET DIAGNOSTICS v_stamped = ROW_COUNT;

    RETURN v_res || jsonb_build_object('op_id', p_op_id, 'ledger_rows', v_stamped);
  EXCEPTION
    WHEN unique_violation THEN
      -- Everything above, credit and debit included, rolls back to the start
      -- of this block. The original operation still stands.
      RETURN jsonb_build_object('ok', false, 'duplicate', true,
        'reason', 'already_processed', 'op_id', p_op_id);
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_spin_reserve_wallet_fund_op(uuid, numeric, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_reserve_wallet_fund_op(uuid, numeric, text, text, uuid, uuid) TO service_role;

-- 9. Rolled-back pre-commit probes for every SECURITY DEFINER door redefined above.
-- @probe-for: public.fn_club_bank_reverse
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    v_res := public.fn_club_bank_reverse(gen_random_uuid(), 'probe', NULL);
    IF COALESCE(v_res->>'success', '') <> 'false' THEN
      RAISE EXCEPTION 'probe fn_club_bank_reverse expected refusal on NULL op_id, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_promo_disburse
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    v_res := public.fn_promo_disburse('union', gen_random_uuid(), 'player', gen_random_uuid(), 10.005, 'probe', NULL, NULL);
    IF COALESCE(v_res->>'success', '') <> 'false'
       OR COALESCE(v_res->>'error', '') <> 'Chips Move In Hundredths At Most' THEN
      RAISE EXCEPTION 'probe fn_promo_disburse expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_union_clawback_promo_from_club
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"service_role"}', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    v_res := public.fn_union_clawback_promo_from_club(gen_random_uuid(), gen_random_uuid(), 10.005, 'probe', NULL);
    IF COALESCE(v_res->>'success', '') <> 'false'
       OR COALESCE(v_res->>'error', '') <> 'amount must be to two decimals' THEN
      RAISE EXCEPTION 'probe fn_union_clawback_promo_from_club expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_union_bbj_backup_transfer
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_union_bbj_backup_transfer(gen_random_uuid(), 10.005, 'main', gen_random_uuid(), NULL, 'probe');
    IF COALESCE(v_res->>'success', '') <> 'false'
       OR COALESCE(v_res->>'error', '') <> 'amount must be to two decimals' THEN
      RAISE EXCEPTION 'probe fn_union_bbj_backup_transfer expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_union_promo_send
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    v_res := public.fn_union_promo_send(gen_random_uuid(), 10.005, 'club', gen_random_uuid(), gen_random_uuid(), NULL, 'probe');
    IF COALESCE(v_res->>'success', '') <> 'false'
       OR COALESCE(v_res->>'error', '') <> 'amount must be to two decimals' THEN
      RAISE EXCEPTION 'probe fn_union_promo_send expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_spin_reserve_wallet_fund
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_spin_reserve_wallet_fund(gen_random_uuid(), 10.005, 'chip_balance', 'probe');
    IF COALESCE(v_res->>'ok', '') <> 'false'
       OR COALESCE(v_res->>'reason', '') <> 'amount_must_be_two_decimals' THEN
      RAISE EXCEPTION 'probe fn_spin_reserve_wallet_fund expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- @probe-for: public.fn_spin_reserve_wallet_fund_op
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_spin_reserve_wallet_fund_op(gen_random_uuid(), 10.005, 'chip_balance', 'probe', gen_random_uuid(), NULL);
    IF COALESCE(v_res->>'ok', '') <> 'false'
       OR COALESCE(v_res->>'reason', '') <> 'amount_must_be_two_decimals' THEN
      RAISE EXCEPTION 'probe fn_spin_reserve_wallet_fund_op expected sub-cent refusal, got %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END;
$probe$;

-- 10. Post-image, proconfig, and least-privilege ACL self-check.
DO $postimage$
DECLARE
  v_row record;
  v_actual_md5 text;
  v_secdef boolean;
  v_cfg text[];
  v_acl_text text;
  v_oid oid;
BEGIN
  FOR v_row IN
    SELECT * FROM (VALUES
      ('public.fn_club_bank_reverse(uuid,text,uuid)',
       '7044c86591ecdd593178bbd1932953cf', true, 'search_path=public, pg_temp', true),
      ('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)',
       '4cb99a0b1a13adbbbdbe6d8c17c5cd97', true, 'search_path=public, pg_temp', true),
      ('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)',
       'be9b4b35c63e90090b3120835a110a70', true, 'search_path=public, pg_temp', true),
      ('public.fn_union_bbj_backup_transfer(uuid,numeric,text,uuid,uuid,text)',
       '258442a13eb792f49cebd68a99ea5e03', true, 'search_path=public, extensions, pg_temp', false),
      ('public.fn_union_fund_bbj_pool(uuid,numeric,numeric,numeric,numeric,text,uuid,uuid)',
       '3865e21e91e0a40da8e8ddb223c8f760', false, 'search_path=public, pg_temp', false),
      ('public.fn_union_promo_send(uuid,numeric,text,uuid,uuid,uuid,text)',
       '7f1ae71239382a56e53b57ec863b661d', true, 'search_path=public, extensions, pg_temp', false),
      ('public.fn_spin_reserve_wallet_fund(uuid,numeric,text,text)',
       'a8bf3e91487cb17ba9e333af3171b02b', true, 'search_path=public, pg_temp', false),
      ('public.fn_spin_reserve_wallet_fund_op(uuid,numeric,text,text,uuid,uuid)',
       '7521058d2644f0f63eb778becbebb661', true, 'search_path=public, pg_temp', false)
    ) AS t(sig, expected_md5, expected_secdef, expected_sp, allow_authenticated)
  LOOP
    v_oid := v_row.sig::regprocedure;
    SELECT md5(pg_get_functiondef(v_oid)), prosecdef, proconfig, COALESCE(proacl::text, '')
      INTO v_actual_md5, v_secdef, v_cfg, v_acl_text
      FROM pg_proc WHERE oid = v_oid;

    IF v_actual_md5 IS DISTINCT FROM v_row.expected_md5 THEN
      RAISE EXCEPTION 'POSTIMAGE_MISMATCH %: expected %, got %', v_row.sig, v_row.expected_md5, v_actual_md5;
    END IF;
    IF v_secdef IS DISTINCT FROM v_row.expected_secdef THEN
      RAISE EXCEPTION 'PROSECDEF_MISMATCH %: expected %, got %', v_row.sig, v_row.expected_secdef, v_secdef;
    END IF;
    IF NOT COALESCE(v_cfg @> ARRAY[v_row.expected_sp, 'lock_timeout=5s'], false) THEN
      RAISE EXCEPTION 'PROCONFIG_MISMATCH %: got %', v_row.sig, v_cfg;
    END IF;
    IF v_acl_text = '' OR v_acl_text LIKE '{=X/%' OR v_acl_text LIKE '%,=X/%' THEN
      RAISE EXCEPTION 'ACL_LEAK %: PUBLIC has invoke privilege (%)', v_row.sig, v_acl_text;
    END IF;
    IF v_acl_text LIKE '%anon=X/%' THEN
      RAISE EXCEPTION 'ACL_LEAK %: anon has invoke privilege (%)', v_row.sig, v_acl_text;
    END IF;
    IF v_acl_text NOT LIKE '%service_role=X/%' THEN
      RAISE EXCEPTION 'ACL_MISSING %: service_role lacks invoke privilege (%)', v_row.sig, v_acl_text;
    END IF;
    IF v_row.allow_authenticated AND v_acl_text NOT LIKE '%authenticated=X/%' THEN
      RAISE EXCEPTION 'ACL_MISSING %: authenticated lacks invoke privilege (%)', v_row.sig, v_acl_text;
    END IF;
    IF NOT v_row.allow_authenticated AND v_acl_text LIKE '%authenticated=X/%' THEN
      RAISE EXCEPTION 'ACL_LEAK %: authenticated has invoke privilege (%)', v_row.sig, v_acl_text;
    END IF;
  END LOOP;
END;
$postimage$;

COMMIT;
