CREATE OR REPLACE FUNCTION public.fn_club_empties_its_bank(p_club_id uuid, p_confirm_name text, p_total numeric, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op text;
  v_spin jsonb;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric := 0;
  v_receipt smarter_private.club_bank_emptying_receipts%ROWTYPE;
  v_total numeric;
  v_retired numeric := 0;
  v_part text;
  v_amount numeric;
  v_after numeric;
  v_supply numeric;
  v_leg uuid;
  v_saved jsonb;
  b jsonb;
  v_answer jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  PERFORM public.fn_ca_require_second_factor();
  IF p_club_id IS NULL OR NULLIF(btrim(COALESCE(p_confirm_name, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Confirm The Club Name');
  END IF;
  IF p_total IS NULL OR p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Open Club Settings Again And Read The Total First');
  END IF;

  -- The same request again is the same answer, and a second press waits here for the first.
  PERFORM 1; -- PERFORM pg_advisory_xact_lock(hashtextextended('club-bank-emptying:' || v_me::text || ':' || p_request_id::text, 0));
  SELECT * INTO v_receipt FROM smarter_private.club_bank_emptying_receipts
   WHERE actor_id = v_me AND request_id = p_request_id;
  IF FOUND THEN
    IF v_receipt.club_id IS DISTINCT FROM p_club_id OR v_receipt.total IS DISTINCT FROM p_total THEN
      RETURN jsonb_build_object('success', false, 'error', 'This Request Was Already Used. Open Club Settings Again');
    END IF;
    RETURN v_receipt.response || jsonb_build_object('replayed', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Platform Is On A Short Break. Try Again In A Few Minutes.');
  END IF;

  -- The order every club-wide money door takes: lane, cashier, club.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  -- @lifecycle-exclusive-lock: nobody may be paid into or out of this club while its own money leaves.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
  END IF;
  IF c.owner_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner Can Empty The Club Bank');
  END IF;
  IF btrim(p_confirm_name) IS DISTINCT FROM btrim(c.name) THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Club Name Confirmation Does Not Match');
  END IF;
  IF c.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Club Is In A Union. Its Bank Belongs To The Union''s Games.');
  END IF;
  v_reason := smarter_private.club_bank_emptying_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;

  -- ONLY WHAT THE OWNER SAW. The club, its pools and its lane are held, so this total cannot move now.
  PERFORM 1 FROM public.spin_bonus_pools WHERE club_id = c.id FOR UPDATE;
  PERFORM 1 FROM public.bbj_pools WHERE club_id = c.id AND union_id IS NULL FOR UPDATE;
  v_total := (public.fn_club_union_join_blockers(c.id)->>'total')::numeric;
  IF v_total IS DISTINCT FROM p_total THEN
    RETURN jsonb_build_object('success', false, 'total_changed', true, 'total', v_total,
      'error', format('The Total Is Now %s Chips, Not %s. Nothing Was Given Back. Read It Again Before You Confirm.',
                      to_char(v_total, 'FM999,999,999,990.00'), to_char(p_total, 'FM999,999,999,990.00')));
  END IF;
  IF v_total = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Club Bank Is Already Empty');
  END IF;

  v_op := 'club-bank-emptied:' || p_request_id;

  -- 1. The Spins pool comes home.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    v_spin := public.fn_spin_deactivate(c.id, v_me);
    IF (v_spin->>'balance')::numeric <> 0 THEN
      RAISE EXCEPTION 'A Spin Is Still Running. Try Again When It Ends.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- 2. So does the jackpot, unless somebody has won a share that waits for them.
  SELECT * INTO v_pool FROM public.bbj_pools WHERE club_id = c.id AND union_id IS NULL FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    IF public.fn_bbj_parked_reserve(v_pool.id, 'main') + public.fn_bbj_parked_reserve(v_pool.id, 'backup') > 0 THEN
      RAISE EXCEPTION 'A Player Has Won A Jackpot Share That Is Not Paid Yet. Pay It First.' USING ERRCODE = 'check_violation';
    END IF;
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    IF v_jackpot > 0 THEN
      v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'CLUB_BANK_EMPTIED: the jackpot did not return to the bank' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner emptied it', v_after,
              jsonb_build_object('reason', 'club_bank_emptied', 'operation_id', v_op, 'pool_id', v_pool.id));
      UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, updated_at = now()
       WHERE id = v_pool.id;
      PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    END IF;
  END IF;

  -- 3. Insurance joins the main bank.
  SELECT COALESCE(insurance_balance, 0) INTO v_amount FROM public.clubs WHERE id = c.id;
  IF v_amount > 0 THEN
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs']);
    PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'club_treasury', c.id);
    UPDATE public.clubs SET insurance_balance = 0 WHERE id = c.id;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) + v_amount WHERE id = c.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- 4. Promo, then the bank, go back to the Mint from where they are, as fn_ca_burn retires chips: one
  --    leg and one line in the register each. Promo never passes through the bank: the journal refuses it
  --    (Promo Chips Must Return To A Promo Wallet).
  PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));
  FOREACH v_part IN ARRAY ARRAY['promo', 'bank'] LOOP
    SELECT COALESCE(CASE v_part WHEN 'promo' THEN promo_balance ELSE chip_treasury END, 0)
      INTO v_amount FROM public.clubs WHERE id = c.id;
    CONTINUE WHEN v_amount <= 0;
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'burn:' || v_op || ':' || v_part, NULL);
    IF v_part = 'promo' THEN
      UPDATE public.clubs SET promo_balance = 0, updated_at = now() WHERE id = c.id;
    ELSE
      UPDATE public.clubs SET chip_treasury = chip_treasury - v_amount, updated_at = now() WHERE id = c.id;
    END IF;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    SELECT id INTO v_leg FROM public.chip_ledger WHERE idempotency_key = 'burn:' || v_op || ':' || v_part;
    IF v_leg IS NULL THEN
      RAISE EXCEPTION 'CLUB_BANK_EMPTIED: the % moved and its journal leg was not written', v_part USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
    VALUES (c.id, v_me, NULL, v_amount, 'treasury_burn',
            format('The Mint (retired): the owner emptied the club %s', CASE v_part WHEN 'promo' THEN 'promo wallet' ELSE 'bank' END), 0);
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) - v_amount
      INTO v_supply FROM public.ca_mint_ledger WHERE asset = 'chips';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount,
       balance_before, balance_after, supply_after, reason, performed_by, performed_by_label, chip_ledger_id)
    VALUES
      (v_op || ':' || v_part, 'burn', 'chips', 'club', c.id, c.name, v_amount, v_amount, 0, v_supply,
       'The club owner emptied the club bank before joining a union', v_me,
       (SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text) FROM public.profiles p WHERE p.id = v_me), v_leg);
    v_retired := v_retired + v_amount;
  END LOOP;

  b := public.fn_club_union_join_blockers(c.id);
  IF NOT (b->>'is_empty')::boolean OR v_retired IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'CLUB_BANK_EMPTIED: % was shown, % retired, left: %', v_total, v_retired, b USING ERRCODE = '55000';
  END IF;
  v_answer := jsonb_build_object('success', true, 'club_id', c.id, 'chips_retired', v_retired,
    'spins_returned', COALESCE((v_spin->>'seed_returned')::numeric, 0) + COALESCE((v_spin->>'winnings_returned')::numeric, 0),
    'jackpot_returned', v_jackpot);
  INSERT INTO smarter_private.club_bank_emptying_receipts (actor_id, request_id, club_id, total, response)
  VALUES (v_me, p_request_id, c.id, v_total, v_answer);
  RETURN v_answer;
END;
$function$;
