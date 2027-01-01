-- An owner can empty the club's own bank, so a club on its own can join a union.
--
-- WHY. A club must hold no chips to join a union, and every new club opens with 100,000 from the
-- Mint: most in its bank, a little in its jackpot and its Spins pool. The owner had no way to give
-- them up except by closing the club, so no fresh club could ever join one.
-- WHAT. fn_club_empties_its_bank(club, its name typed back). Owner only, for a club in no union,
-- once nobody else holds or is owed anything there: it asks the same questions as closing the club
-- (smarter_private.played_club_close_reason). The Spins pool, the jackpot, promo and insurance come
-- home to the main bank, and the bank goes back to the Mint. It is what fn_close_played_club does
-- with the same money, and the club stays open.
-- WHAT IT IS NOT. It pays nobody: the chips are retired, and Diamonds turned into chips do not come
-- back. It touches no player, agent or union.
-- ORDER. After 20270101082219 and 20270101082220, and refuses without them.
-- @standalone-clubs: this is a door only a club in no union has. It is how such a club enters one. A club in a union cannot use it, because its bank is funded by the union.
-- One line is added to ca_money_rpc_registry. No balance is written by this file.
-- @live-proof: md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text)'::regprocedure)) = 'ca092ebd4298048cb4b19c6f8c58569b'
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_empties_its_bank(uuid,text)','EXECUTE') AND has_function_privilege('authenticated','public.fn_club_empties_its_bank(uuid,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND ((p.proname = 'fn_club_union_join_blockers' AND p.prosrc ~ 'spins_pool')
           OR (p.proname = 'fn_spin_deactivate' AND p.prosrc ~ 'winnings_returned'))) <> 2 THEN
    RAISE EXCEPTION 'INSTALL_20270101082219_AND_20270101082220_FIRST';
  END IF;
END
$before$;

-- Registered before it exists: production refuses a money function nobody has named.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES ('fn_club_empties_its_bank', 'approved',
        'Owner only, by name. Retires the own chips of a club outside every union (bank, promo, insurance, jackpot, Spins) after everybody else in it holds nothing. The club stays open.')
ON CONFLICT (proname) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_club_empties_its_bank(p_club_id uuid, p_confirm_name text)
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
  v_part text;
  v_amount numeric;
  v_bank numeric;
  v_after numeric;
  v_supply numeric;
  v_leg uuid;
  v_saved jsonb;
  b jsonb;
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
  -- Nobody else may hold or be owed anything here: the same questions as closing the club.
  v_reason := smarter_private.played_club_close_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;

  v_op := 'club-bank-emptied:' || c.id || ':' || gen_random_uuid();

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

  -- 3. Promo and insurance join the main bank, one journal leg each.
  FOREACH v_part IN ARRAY ARRAY['promo', 'insurance'] LOOP
    SELECT COALESCE(CASE v_part WHEN 'promo' THEN promo_balance ELSE insurance_balance END, 0)
      INTO v_amount FROM public.clubs WHERE id = c.id;
    CONTINUE WHEN v_amount <= 0;
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs']);
    PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'club_treasury', c.id);
    UPDATE public.clubs
       SET promo_balance = CASE v_part WHEN 'promo' THEN 0 ELSE promo_balance END,
           insurance_balance = CASE v_part WHEN 'insurance' THEN 0 ELSE insurance_balance END
     WHERE id = c.id;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) + v_amount WHERE id = c.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END LOOP;

  -- 4. The bank goes back to the Mint, as fn_ca_burn retires it: one leg, one line in the register.
  SELECT COALESCE(chip_treasury, 0) INTO v_bank FROM public.clubs WHERE id = c.id;
  IF v_bank > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'burn:' || v_op, NULL);
    UPDATE public.clubs SET chip_treasury = chip_treasury - v_bank, updated_at = now() WHERE id = c.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    SELECT id INTO v_leg FROM public.chip_ledger WHERE idempotency_key = 'burn:' || v_op;
    IF v_leg IS NULL THEN
      RAISE EXCEPTION 'CLUB_BANK_EMPTIED: the bank moved and its journal leg was not written' USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
    VALUES (c.id, v_me, NULL, v_bank, 'treasury_burn', 'The Mint (retired): the owner emptied the club bank', 0);
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) - v_bank
      INTO v_supply FROM public.ca_mint_ledger WHERE asset = 'chips';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount,
       balance_before, balance_after, supply_after, reason, performed_by, performed_by_label, chip_ledger_id)
    VALUES
      (v_op, 'burn', 'chips', 'club', c.id, c.name, v_bank, v_bank, 0, v_supply,
       'The club owner emptied the club bank before joining a union', v_me,
       (SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text) FROM public.profiles p WHERE p.id = v_me), v_leg);
  END IF;

  b := public.fn_club_union_join_blockers(c.id);
  IF NOT (b->>'is_empty')::boolean THEN
    RAISE EXCEPTION 'CLUB_BANK_EMPTIED: chips are left: %', b USING ERRCODE = '55000';
  END IF;
  RETURN jsonb_build_object('success', true, 'club_id', c.id, 'chips_retired', v_bank,
    'spins_returned', COALESCE((v_spin->>'seed_returned')::numeric, 0) + COALESCE((v_spin->>'winnings_returned')::numeric, 0),
    'jackpot_returned', v_jackpot);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_empties_its_bank(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_empties_its_bank(uuid,text) TO authenticated, service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text)'::regprocedure))
     IS DISTINCT FROM 'ca092ebd4298048cb4b19c6f8c58569b' THEN
    RAISE EXCEPTION 'CLUB_BANK_POSTIMAGE_MISMATCH: public.fn_club_empties_its_bank(uuid,text)';
  END IF;
END
$after$;

-- @probe-for: public.fn_club_empties_its_bank
-- A caller nobody signed in as is answered and moves nothing.
DO $probe$
DECLARE
  r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  r := public.fn_club_empties_its_bank(gen_random_uuid(), 'Nobody');
  IF r->>'error' IS DISTINCT FROM 'Authentication Required' THEN
    RAISE EXCEPTION 'CLUB_BANK_PROBE: %', r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
