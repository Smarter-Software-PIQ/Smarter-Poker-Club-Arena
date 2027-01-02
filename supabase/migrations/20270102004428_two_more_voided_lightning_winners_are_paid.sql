-- 20270102004428_two_more_voided_lightning_winners_are_paid.sql
--
-- TWO MORE FINISHED LIGHTNING HANDS WERE VOIDED BY OUR OWN FAULT AND THEIR WINNERS
-- WERE NOT PAID. 2.50 chips (alerts 465918 and 465919).
--
-- AUTHORITY. CLAUDE.md 10.9.
--
-- WHO IS AFFECTED, read from rows on 2027-01-02 00:43 UTC. On December 30 at 07:18 UTC
-- (1:18 AM Chicago) the engine lost its hold on table 160a17ed while Lightning hands were
-- being played on it. Two hands had just finished. Their results were kept, could not settle
-- without the table, and both hands were voided at 07:21:15, so every bet went back.
--   * angeloken393 won hand 63836304: 3.00 won, 1.00 put in. Owed 2.00, from the bank
--     of their home club, The Felt Society.
--   * groveellsworth won hand 63836307: 2.00 won, 1.50 put in. Owed 0.50, from the bank
--     of their home club, Deep Stack Society.
-- Nobody else is owed anything. bhamjeremy (2.00 in hand 63836304), angeloken393 and
-- groveellsworth (their own bets) and rowanellsworth (0.50 in hand 63836307) had their
-- bets returned by the void; the losers keep them (10.9 rule 3). Everyone else folded
-- with nothing in. No rake and no jackpot drop was due in either hand.
--
-- CAUSE. Pull request 15242 (merged 2027-01-01): the idle sweep no longer gives up a
-- table that has Lightning hands on it. That this was the cause rests on the recorded
-- times; the engine log was not read. It is live from the engine cutover that carries it.
--
-- THE TREATMENT is the one of 20261228150729. Each winner is credited what the hand would
-- have added to their stack, won less put in. The amount is read from the kept result and
-- proved here against the hand's own rows, so this file cannot pay an amount those rows do
-- not support. It goes through the credit door under one key per hand.
--
-- PROOF. The row check was run as a read on production at 00:47 UTC and answers 2.00 and
-- 0.50. The whole block was run with production's own functions in a rehearsal copy:
-- scripts/dev/rehearsals/20270102004428_two_more_voided_lightning_winners_are_paid.verify.sql.
--
-- @already-made-whole-guard: refuses if any settlement or adjustment entry, or any manual adjustment, reached either winner after the hand was voided, or if either hand has settled or its key was used.
-- @rehearsal-schema-only-exempt: pays live winners from live hand rows and live club banks; a schema-only restore holds none of them, so the row check refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(amount)::numeric(12,2) FROM public.chip_ledger WHERE idempotency_key = ANY (ARRAY['voided_hand_winner:28826d7c-3e12-495f-b734-523e8011c936', 'voided_hand_winner:a477a888-e3f5-4f3b-adde-5323f793468e']) AND category = 'settlement' AND from_type = 'club_treasury' AND to_type = 'player_wallet') = '2:2.50'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_mig    constant text := '20270102004428_two_more_voided_lightning_winners_are_paid';
  c_actor  constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  c_total  constant numeric := 2.50;
  c_desc   constant text := 'Pot Of A Lightning Hand That Was Voided After You Won It';
  c_cases  constant jsonb := '[
    ["28826d7c-3e12-495f-b734-523e8011c936", "b4cd2cf5-7b88-4383-9b3c-d1cc231828e7", 2.00, "a0000000-0000-0000-0000-000000000001"],
    ["a477a888-e3f5-4f3b-adde-5323f793468e", "3a214221-830e-45b5-92da-9c0cf8ce192c", 0.50, "2a1132b9-5ba2-42e6-9f01-30a7fcffebe3"]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.voided_hand_winner_probe', true), '') = 'on';
  v_case jsonb; v_hand uuid; v_user uuid; v_amount numeric; v_club uuid; v_name text; v_no bigint;
  v_read text; v_voided timestamptz; v_key text; v_reason text; v_adj uuid; v_leg uuid;
  v_wallet numeric; v_after numeric; v_bank numeric; v_bank_after numeric;
  v_closed integer; v_paid numeric := 0; v_receipts jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT count(DISTINCT c->>0) || ':' || sum((c->>2)::numeric)::numeric(12,2) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '2:2.50' THEN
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
    WHERE (m.user_id, m.club_id) IN (SELECT (c->>1)::uuid, (c->>3)::uuid FROM jsonb_array_elements(c_cases) c)
    ORDER BY m.user_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.clubs k WHERE k.id = ANY (ARRAY(SELECT (c->>3)::uuid FROM jsonb_array_elements(c_cases) c))
    ORDER BY k.id FOR NO KEY UPDATE;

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

    -- 2. Nobody is paid twice: not to the wallet, not to a stack, not by hand.
    IF EXISTS (SELECT 1 FROM public.chip_ledger l
                WHERE l.to_entity_id = v_user AND l.category IN ('settlement', 'adjustment')
                  AND l.created_at > v_voided) THEN
      RAISE EXCEPTION 'a settlement or adjustment credit already reached % after hand %', v_user, v_hand;
    END IF;
    IF EXISTS (SELECT 1 FROM public.ca_manual_adjustments m
                WHERE m.target_id = v_user AND m.created_at > v_voided) THEN
      RAISE EXCEPTION 'a manual adjustment already names % after hand %', v_user, v_hand;
    END IF;

    SELECT p.username INTO STRICT v_name FROM public.profiles p WHERE p.id = v_user;
    v_club := public.fn_player_home_club(v_user, NULL);
    IF v_club IS DISTINCT FROM (v_case->>3)::uuid THEN
      RAISE EXCEPTION 'the home club of % is not the one that was read', v_name;
    END IF;
    SELECT chip_balance INTO STRICT v_wallet FROM public.club_members
     WHERE club_id = v_club AND user_id = v_user;

    v_key := 'voided_hand_winner:' || v_hand::text;
    v_reason := v_name || ' won Lightning hand ' || v_no || ' (' || v_hand || ') and would have left it ' || v_amount
      || ' chips up. No rake or jackpot drop was due. The hand was over, but it did not settle because the engine no longer held '
      || 'its table (host_lease_lost_before_settlement, 2026-12-30 07:18 UTC), and it was voided: every bet went back and the winner got nothing. '
      || 'Pull request 15242 stops the engine giving up a table with Lightning hands on it. The amount is read from '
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

  -- The two alerts of these hands, closed with what was decided.
  UPDATE public.financial_alerts a
     SET resolved = true, resolved_at = now(), resolved_by = c_actor,
         resolution = 'The winner was credited what the hand would have added to their stack, '
           || (SELECT x->>'amount' FROM jsonb_array_elements(v_receipts) x WHERE x->>'hand_id' = a.context->>'hand_id')
           || ', from the bank of their home club (key voided_hand_winner:' || (a.context->>'hand_id') || '). The bets that went back are not '
           || 'taken again. Pull request 15242 stops the engine giving up a table with Lightning hands on it. Migration ' || c_mig
   WHERE a.source = 'lightning_settlement' AND a.resolved IS NOT TRUE
     AND a.context->>'dedupe_key' = ANY (ARRAY(SELECT 'lightning_voided_hand_owed:' || (c->>0) FROM jsonb_array_elements(c_cases) c));
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  IF v_closed <> 2 THEN RAISE EXCEPTION 'the two alerts of these hands were not open to be closed (%)', v_closed; END IF;

  -- The deferred conservation checks run at COMMIT. They are forced early only
  -- in a probe (forcing them in the install trips the applier's own claim check).
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): 2 winners paid %, receipts %', v_paid, v_receipts;
  END IF;
END
$settle$;

COMMIT;
