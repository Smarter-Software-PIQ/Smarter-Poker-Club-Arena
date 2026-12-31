CREATE OR REPLACE FUNCTION public.fn_ca_account_balance(p_type text, p_entity uuid, p_club uuid, p_col text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v numeric; v_rows int;
BEGIN
  /* A BALANCE THAT DOES NOT EXIST IS NOT ZERO: an owner with no row is
     unreadable, and the replay skips what it cannot read rather than judging
     it against a fabricated zero. */
  CASE p_col
    WHEN 'club_members.chip_balance' THEN
      SELECT count(*), COALESCE(sum(chip_balance), 0) INTO v_rows, v FROM public.club_members WHERE user_id = p_entity;
    WHEN 'table_seats.stack' THEN
      -- the whole cash felt, exactly as fn_ca_supply_snapshot defines it
      SELECT count(*), COALESCE(sum(ts.stack), 0) INTO v_rows, v
        FROM public.table_seats ts
       WHERE ts.left_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.tables t
                          WHERE t.id = ts.table_id
                            AND (t.tournament_id IS NOT NULL
                                 -- THE CHIP FELT COUNTS NO DIAMOND SEAT (2026-10-09): a
                                 -- Diamond seat holds Diamonds no chip_ledger leg moves.
                                 OR EXISTS (SELECT 1 FROM public.clubs cl
                                             WHERE cl.id = t.club_id AND cl.asset = 'diamonds')));
      v_rows := 1;  -- the felt always exists, even when every seat is empty
      /* THE FELT IS WHAT THE JOURNAL SAYS IS ON IT (2026-10-11). The journal
         puts two kinds of chips on the felt while no seat holds them: an
         add-on bought mid-hand (its leg is written at purchase, the seat is
         credited when the hand ends), and a settled hand's rake and jackpot
         drop (the seats paid them at commit, their legs are written by the
         hand's post-commit obligations in the next transaction). A reading
         between the two halves read the felt short of the journal, and the
         next reading read it back as drift (+9.76 and +4.10, 2026-10-10/11). */
      v := v
        + (SELECT COALESCE(sum(pa.amount), 0)
             FROM public.table_pending_addons pa
            WHERE pa.resolved_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.tables t
                               WHERE t.id = pa.table_id
                                 AND (t.tournament_id IS NOT NULL
                                      OR EXISTS (SELECT 1 FROM public.clubs cl
                                                  WHERE cl.id = t.club_id AND cl.asset = 'diamonds'))))
        /* AN INSURED HAND IS ON THE FELT BY ITS JOURNAL TOO (2026-10-12). The
           commit moves the seats by inflow - rake - bbj, and the post-commit
           obligations post the rake, the drop and the insurance bank's leg.
           So an unposted hand is on the felt by rake + bbj - inflow, read
           from the stack result the seats were moved by: the quantity
           fn_ca_tally_balance_move carries for the hand (20261001231409). */
        + (SELECT COALESCE(sum(COALESCE((c.stack_result->>'rake')::numeric, 0)
                               + COALESCE((c.stack_result->>'bbj')::numeric, 0)
                               - COALESCE((c.stack_result->>'inflow')::numeric, 0)), 0)
             FROM public.hand_atomic_commits c
            WHERE c.post_commit_payload IS NOT NULL
              AND c.post_commit_completed_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.tables t
                               WHERE t.id = c.table_id
                                 AND (t.tournament_id IS NOT NULL
                                      OR EXISTS (SELECT 1 FROM public.clubs cl
                                                  WHERE cl.id = t.club_id AND cl.asset = 'diamonds'))))
        /* A BANKED-LATER RAKE IS ON THE FELT BY ITS JOURNAL TOO (20261118).
           The envelope stores a cash hand's rake in cash_rake_pending; its leg
           is written when the hand's projection continuation banks it. */
        + (SELECT COALESCE(sum(rp.amount), 0)
             FROM public.cash_rake_pending rp
            WHERE NOT EXISTS (SELECT 1 FROM public.tables t
                               WHERE t.id = rp.table_id
                                 AND (t.tournament_id IS NOT NULL
                                      OR EXISTS (SELECT 1 FROM public.clubs cl
                                                  WHERE cl.id = t.club_id AND cl.asset = 'diamonds'))))
        /* A BANKED-LATER DROP OR INSURANCE LEG IS ON THE FELT BY ITS JOURNAL
           TOO (20261118071728): stored in hand_bank_obligation_pending until
           the hand's projection continuation posts its leg. */
        + (SELECT COALESCE(sum(bp.felt_amount), 0)
             FROM public.hand_bank_obligation_pending bp
            WHERE NOT EXISTS (SELECT 1 FROM public.tables t
                               WHERE t.id = bp.table_id
                                 AND (t.tournament_id IS NOT NULL
                                      OR EXISTS (SELECT 1 FROM public.clubs cl
                                                  WHERE cl.id = t.club_id AND cl.asset = 'diamonds'))));
    WHEN 'clubs.chip_treasury' THEN
      SELECT count(*), COALESCE(sum(chip_treasury), 0) INTO v_rows, v FROM public.clubs WHERE id = p_entity;
    WHEN 'clubs.promo_balance' THEN
      SELECT count(*), COALESCE(sum(promo_balance), 0) INTO v_rows, v FROM public.clubs WHERE id = p_entity;
    WHEN 'clubs.insurance_balance' THEN
      SELECT count(*), COALESCE(sum(insurance_balance), 0) INTO v_rows, v FROM public.clubs WHERE id = p_entity;
    WHEN 'union_wallets.chip_balance' THEN
      SELECT count(*), COALESCE(sum(chip_balance), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'union_wallets.rake_wallet' THEN
      SELECT count(*), COALESCE(sum(rake_wallet), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'union_wallets.bbj_wallet' THEN
      SELECT count(*), COALESCE(sum(bbj_wallet), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'union_wallets.promo_wallet' THEN
      SELECT count(*), COALESCE(sum(promo_wallet), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'union_wallets.insurance_wallet' THEN
      SELECT count(*), COALESCE(sum(insurance_wallet), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'union_wallets.spin_reserve_wallet' THEN
      SELECT count(*), COALESCE(sum(spin_reserve_wallet), 0) INTO v_rows, v FROM public.union_wallets WHERE union_id = p_entity;
    WHEN 'bbj_pools.main_balance' THEN
      SELECT count(*), COALESCE(sum(main_balance), 0) INTO v_rows, v FROM public.bbj_pools WHERE id = p_entity;
    WHEN 'bbj_pools.backup_balance' THEN
      SELECT count(*), COALESCE(sum(backup_balance), 0) INTO v_rows, v FROM public.bbj_pools WHERE id = p_entity;
    WHEN 'bbj_pools.promo_balance' THEN
      SELECT count(*), COALESCE(sum(promo_balance), 0) INTO v_rows, v FROM public.bbj_pools WHERE id = p_entity;
    WHEN 'spin_bonus_pools.balance' THEN
      SELECT count(*), COALESCE(sum(balance), 0) INTO v_rows, v FROM public.spin_bonus_pools WHERE club_id = p_entity OR id = p_entity;
    WHEN 'agents.promo_wallet_balance' THEN
      SELECT count(*), COALESCE(sum(promo_wallet_balance), 0) INTO v_rows, v FROM public.agents WHERE id = p_entity OR user_id = p_entity;
    WHEN 'agents.agent_wallet_balance' THEN
      SELECT count(*), COALESCE(sum(agent_wallet_balance), 0) INTO v_rows, v FROM public.agents WHERE id = p_entity OR user_id = p_entity;
    ELSE
      v_rows := 0; v := NULL;
  END CASE;
  IF COALESCE(v_rows, 0) = 0 THEN RETURN NULL; END IF;
  RETURN v;
END;
$function$
