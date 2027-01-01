-- 20261228150729_the_winners_of_two_voided_lightning_hands_are_paid.sql
--
-- TWO FINISHED LIGHTNING HANDS WERE VOIDED BY OUR OWN FAULTS AND THEIR WINNERS
-- WERE NOT PAID. 90.00 chips.
--
-- AUTHORITY. CLAUDE.md 10.9, and the owner's order of 2026-12-28 to finish every
-- open item. It is not a separate owner ruling.
--
-- WHAT HAPPENED (read from rows). Both hands were over and the engine had asked
-- for their settlement. Neither settled, both were voided and every bet went
-- back. Their results are kept in smarter_private.lightning_unsettled_hands.
--   * Hand 63585729 (2026-12-27 22:00:01 UTC) ended one second into the 16:00
--     Chicago engine cutover, whose freeze refuses every chip. sophia_mendez won
--     174.75, having put in 88.
--   * Hand 63525615 (2026-12-27 03:31:42 UTC): the engine lost its table before
--     it could settle. acehighjack won 4.25, having put in 1.
-- Cause fixed by 20261228144703 (a finished hand settles from its kept result).
--
-- THE TREATMENT. Each winner is credited what the hand would have added to their
-- stack: won less put in, 86.75 and 3.25. The rake and the jackpot drop are in
-- the kept result and already outside what was won, so nothing more comes off.
-- It is read from the kept request and proved here against the hand's own rows
-- (what each player was dealt, who folded and for how much), so this file cannot
-- pay an amount those rows do not support. It comes from the bank of the winner's
-- home club, through the credit door, under one key per hand. The bets that went
-- back to the losers are not taken again (10.9 rule 3).
--
-- NOTHING IS OWED FOR THE THIRD KEPT HAND, 63516392 (2026-12-27 02:38 UTC). The
-- big blind was all in for 0.31 and everybody else had folded; the board was run
-- and the small blind won 0.31 having put in 0.31. Net zero, checked below. The
-- 0.31 the big blind lost went back to him and is not taken again.
--
-- The three open lightning_settlement alerts are closed with that explanation.
--
-- @already-made-whole-guard: refuses if any settlement or adjustment credit reached either winner from a club bank after the hand was voided, or if either hand has settled.
-- @rehearsal-schema-only-exempt: pays live winners from live hand rows and a live club bank; a schema-only restore holds none of them, so the row check refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(amount)::numeric(12,2) FROM public.chip_ledger WHERE idempotency_key = ANY (ARRAY['voided_hand_winner:c7f3c8f7-db60-4428-b955-2310bb1a5cfb', 'voided_hand_winner:b0ea4523-af94-4c24-9a51-034c7756dbb6']) AND category = 'settlement' AND from_type = 'club_treasury' AND to_type = 'player_wallet') = '2:90.00'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_mig    constant text := '20261228150729_the_winners_of_two_voided_lightning_hands_are_paid';
  c_actor  constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  c_total  constant numeric := 90.00;
  c_desc   constant text := 'Pot Of A Lightning Hand That Was Voided After You Won It';
  c_club   constant uuid := 'a0000000-0000-0000-0000-000000000001';
  c_even   constant uuid := '27c2c401-24c7-46ed-9570-04495175bf9c';
  c_cases  constant jsonb := '[
    ["c7f3c8f7-db60-4428-b955-2310bb1a5cfb", "8ba5f4d2-91ce-4d7b-9182-192663784a92", 86.75, "freeze"],
    ["b0ea4523-af94-4c24-9a51-034c7756dbb6", "165df98e-f59d-46aa-bc74-a974c0ded83f", 3.25, "lease"]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.voided_hand_winner_probe', true), '') = 'on';
  v_case jsonb; v_hand uuid; v_user uuid; v_amount numeric; v_club uuid; v_name text; v_no bigint;
  v_read text; v_voided timestamptz; v_key text; v_reason text; v_adj uuid; v_leg uuid;
  v_wallet numeric; v_after numeric; v_bank numeric; v_bank_after numeric;
  v_paid numeric := 0; v_receipts jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT count(DISTINCT c->>0) || ':' || sum((c->>2)::numeric)::numeric(12,2) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '2:90.00' THEN
    RAISE EXCEPTION 'the case list is not 2 hands totalling %', c_total;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig)
     OR EXISTS (SELECT 1 FROM public.wallet_credit_idempotency
                 WHERE key = ANY (ARRAY(SELECT 'voided_hand_winner:' || (c->>0) FROM jsonb_array_elements(c_cases) c)))
     OR EXISTS (SELECT 1 FROM public.chip_ledger
                 WHERE idempotency_key = ANY (ARRAY(SELECT 'voided_hand_winner:' || (c->>0) FROM jsonb_array_elements(c_cases) c))) THEN
    RAISE EXCEPTION 'these winners were already paid';
  END IF;

  -- Wallets first, banks last, and NO KEY UPDATE on both: every hand save takes
  -- KEY SHARE on its club, which FOR UPDATE would block (20261224041211).
  PERFORM 1 FROM public.club_members m
    WHERE m.user_id = ANY (ARRAY(SELECT (c->>1)::uuid FROM jsonb_array_elements(c_cases) c)) AND m.club_id = c_club
    ORDER BY m.user_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.clubs WHERE id = c_club FOR NO KEY UPDATE;

  -- The third hand is owed nothing: its one winner won exactly what he put in.
  IF (SELECT count(*) || ':' || sum((x->>'won')::numeric - (x->>'contributed')::numeric)::numeric(12,2)
        FROM smarter_private.lightning_unsettled_hands k, jsonb_array_elements(k.request->'p_results') x
       WHERE k.hand_id = c_even AND (x->>'won')::numeric > 0) IS DISTINCT FROM '1:0.00' THEN
    RAISE EXCEPTION 'hand % is not the even hand that was read', c_even;
  END IF;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>1 LOOP
    v_hand := (v_case->>0)::uuid; v_user := (v_case->>1)::uuid; v_amount := (v_case->>2)::numeric;

    -- 1. The outcome is read: voided, never settled, its result kept.
    SELECT h.voided_at, h.hand_number INTO v_voided, v_no FROM public.lightning_hand h
     WHERE h.hand_id = v_hand AND h.voided_at IS NOT NULL AND h.settled_at IS NULL AND h.settle_receipt IS NULL
       AND h.hand_history_id IS NULL AND h.hand_number IS NOT NULL;
    IF v_voided IS NULL THEN RAISE EXCEPTION 'hand % is not a dealt, voided, unsettled hand', v_hand; END IF;

    -- The kept result agrees with the hand's own rows: it names every player
    -- dealt in and nobody else; each stack after is what they were dealt, less
    -- what they put in, plus what they won; each recorded fold won nothing and
    -- put in what was recorded; nobody who did not fold is missing; and what was
    -- won, the rake and the jackpot drop are exactly what was put in.
    WITH kept AS (
      SELECT k.request, k.host_table_id FROM smarter_private.lightning_unsettled_hands k WHERE k.hand_id = v_hand
    ), r AS (
      SELECT (x->>'player_id')::uuid AS player_id, (x->>'won')::numeric AS won, (x->>'contributed')::numeric AS put,
             (x->>'stack_after')::numeric AS after, x->>'fold_type' AS fold,
             coalesce((kept.request #>> ARRAY['p_hand_row', 'returned_uncalled', x->>'player_id'])::numeric, 0) AS back
        FROM kept, jsonb_array_elements(kept.request->'p_results') x
    ), j AS (
      SELECT r.*, p.player_id AS dealt, p.stack_before, p.fold_type AS recorded, p.committed_at_fold
        FROM r FULL JOIN (SELECT * FROM public.lightning_hand_player WHERE hand_id = v_hand) p USING (player_id)
    )
    SELECT concat_ws(':',
             count(*) FILTER (WHERE j.won IS NULL OR j.dealt IS NULL
               OR j.after IS DISTINCT FROM j.stack_before - j.put + j.won
               OR (j.recorded <> 'none' AND (j.fold IS DISTINCT FROM j.recorded OR j.won <> 0
                                             OR j.put + j.back IS DISTINCT FROM j.committed_at_fold))),
             (SELECT count(*) FROM kept, public.lightning_hand h WHERE h.hand_id = v_hand AND h.host_table_id = kept.host_table_id),
             (sum(j.put) - sum(j.won) - (SELECT (request->>'p_rake')::numeric + (request->>'p_bbj')::numeric FROM kept))::numeric(12,2),
             count(*) FILTER (WHERE j.won > 0),
             max(j.player_id::text) FILTER (WHERE j.won > 0),
             (max(j.won - j.put) FILTER (WHERE j.won > 0))::numeric(12,2))
      INTO v_read FROM j;
    IF v_read IS DISTINCT FROM '0:1:0.00:1:' || v_user || ':' || v_amount::numeric(12,2) THEN
      RAISE EXCEPTION 'hand % does not read one winner % up %: %', v_hand, v_user, v_amount, v_read;
    END IF;

    -- 2. Nobody is paid twice.
    IF EXISTS (SELECT 1 FROM public.chip_ledger l
                WHERE l.to_type = 'player_wallet' AND l.to_entity_id = v_user AND l.from_type = 'club_treasury'
                  AND l.category IN ('settlement', 'adjustment') AND l.created_at > v_voided) THEN
      RAISE EXCEPTION 'a settlement or adjustment credit already reached % after hand %', v_user, v_hand;
    END IF;

    SELECT p.username INTO STRICT v_name FROM public.profiles p WHERE p.id = v_user;
    v_club := public.fn_player_home_club(v_user, NULL);
    IF v_club IS DISTINCT FROM c_club THEN
      RAISE EXCEPTION 'the home club of % is not the one that was read', v_name;
    END IF;
    SELECT chip_balance INTO STRICT v_wallet FROM public.club_members
     WHERE club_id = v_club AND user_id = v_user;

    v_key := 'voided_hand_winner:' || v_hand::text;
    v_reason := v_name || ' won Lightning hand ' || v_no || ' (' || v_hand || ') and would have left it ' || v_amount
      || ' chips up, with the rake and the jackpot drop already taken. The hand was over, but it did not settle because '
      || CASE v_case->>3
           WHEN 'freeze' THEN 'it ended one second into the 16:00 Chicago engine cutover of 2026-12-27, whose freeze refuses every chip'
           ELSE 'the engine lost its table before it could settle (2026-12-27 03:32 UTC)' END
      || ' (fixed by 20261228144703), and it was voided: every bet went back and the winner got nothing. The amount is read from '
      || 'the kept result of the hand and proved against its rows. It is credited from the bank of the winner''s home club; the '
      || 'bets that went back are not taken again. Decided under CLAUDE.md 10.9. Migration ' || c_mig;
    v_adj := public.fn_ca_adjustment_under_10_9(NULL, v_user, v_amount, v_reason, c_mig,
               'Claude under CLAUDE.md 10.9: the net of a won hand that was voided');

    PERFORM public.fn_ca_declare_ledger('settlement', 'club_treasury', v_club, NULL, v_key, ARRAY['clubs']);
    PERFORM set_config('app.ledger_correlation', v_adj::text, true);
    SELECT chip_treasury INTO STRICT v_bank FROM public.clubs WHERE id = v_club;
    UPDATE public.clubs SET chip_treasury = chip_treasury - v_amount, updated_at = now()
     WHERE id = v_club AND chip_treasury >= v_amount RETURNING chip_treasury INTO v_bank_after;
    IF v_bank_after IS NULL THEN RAISE EXCEPTION 'the club bank no longer holds % for %', v_amount, v_name; END IF;
    IF public.fn_credit_and_log(v_user, v_amount, v_key, 'settlement', c_desc, NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'the credit door did not pay %', v_name;
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
    PERFORM set_config('app.ledger_counterparty_entity', '', true);
    PERFORM set_config('app.ledger_counterparty_label', '', true);
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    PERFORM set_config('app.ledger_correlation', '', true);

    -- Post-image: one bank debit, one wallet credit, one journal leg, one receipt.
    SELECT chip_balance INTO STRICT v_after FROM public.club_members WHERE club_id = v_club AND user_id = v_user;
    IF round(v_after - v_wallet, 2) <> v_amount OR round(v_bank - v_bank_after, 2) <> v_amount THEN
      RAISE EXCEPTION 'conservation failed for %: wallet moved %, bank moved %', v_name, v_after - v_wallet, v_bank - v_bank_after;
    END IF;
    IF (SELECT count(*) FROM public.chip_ledger WHERE idempotency_key = v_key) <> 1 THEN
      RAISE EXCEPTION 'the credit to % wrote other than one journal leg', v_name;
    END IF;
    SELECT l.id INTO STRICT v_leg FROM public.chip_ledger l
     WHERE l.idempotency_key = v_key AND l.amount = v_amount AND l.category = 'settlement'
       AND l.from_type = 'club_treasury' AND l.from_entity_id = v_club
       AND l.to_type = 'player_wallet' AND l.to_entity_id = v_user AND l.club_id = v_club;
    IF (SELECT count(*) FROM public.wallet_credit_idempotency k
         WHERE k.key = v_key AND k.user_id = v_user AND k.amount = v_amount) <> 1 THEN
      RAISE EXCEPTION 'the idempotency receipt for % is missing', v_name;
    END IF;
    UPDATE public.ca_manual_adjustments SET status = 'settled' WHERE id = v_adj AND status = 'approved';
    IF NOT FOUND THEN RAISE EXCEPTION 'the adjustment for % did not settle', v_name; END IF;

    v_paid := v_paid + v_amount;
    v_receipts := v_receipts || jsonb_build_array(jsonb_build_object('hand_id', v_hand, 'hand_number', v_no,
      'user_id', v_user, 'username', v_name, 'club_id', v_club, 'amount', v_amount, 'wallet_before', v_wallet,
      'wallet_after', v_after, 'adjustment_id', v_adj, 'ledger_id', v_leg));
  END LOOP;

  IF v_paid <> c_total OR (SELECT count(*) FROM public.ca_manual_adjustments
      WHERE decision_note = 'migration ' || c_mig AND status = 'settled') <> 2 THEN
    RAISE EXCEPTION 'settlement total failed: paid %', v_paid;
  END IF;

  -- The three alerts of the three kept hands, closed with what was decided.
  UPDATE public.financial_alerts a
     SET resolved = true, resolved_at = now(), resolved_by = c_actor,
         resolution = CASE a.context->>'hand_id'
           WHEN c_even::text THEN 'Nothing is owed. The big blind was all in for 0.31 and everybody else had folded; the board was run and '
             || 'the small blind won 0.31, exactly what he had put in. The hand did not settle because his early fold had been '
             || 'recorded while the engine still dealt him the showdown; the cause is fixed in the engine (owesALiveOpponent). '
             || 'The 0.31 the big blind lost went back to him and is not taken again. Migration ' || c_mig
           ELSE 'The winner was credited what the hand would have added to his stack, '
             || (SELECT x->>'amount' FROM jsonb_array_elements(v_receipts) x WHERE x->>'hand_id' = a.context->>'hand_id')
             || ', from his home club bank (key voided_hand_winner:' || (a.context->>'hand_id') || '). The bets that went back are not '
             || 'taken again. A finished hand now settles from its kept result (20261228144703). Migration ' || c_mig END
   WHERE a.source = 'lightning_settlement' AND a.resolved IS NOT TRUE
     AND a.context->>'dedupe_key' = ANY (ARRAY(SELECT 'lightning_voided_hand_owed:' || (c->>0) FROM jsonb_array_elements(c_cases) c)
                                         || ('lightning_voided_hand_owed:' || c_even));
  IF (SELECT count(*) FROM public.financial_alerts a WHERE a.source = 'lightning_settlement' AND a.resolved
        AND a.context->>'dedupe_key' = ANY (ARRAY(SELECT 'lightning_voided_hand_owed:' || (c->>0) FROM jsonb_array_elements(c_cases) c)
                                            || ('lightning_voided_hand_owed:' || c_even))) <> 3 THEN
    RAISE EXCEPTION 'the three alerts of these hands were not closed';
  END IF;

  -- The deferred conservation checks run at COMMIT. They are forced early only
  -- in a probe (forcing them in the install trips the applier's own claim check).
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): 2 winners paid %, receipts %', v_paid, v_receipts;
  END IF;
END
$settle$;

COMMIT;
