-- 20261224041211_voided_hands_pay_their_winners.sql
--
-- TWELVE FINISHED LIGHTNING HANDS WERE VOIDED BY OUR OWN FAULTS AND THEIR
-- WINNERS WERE NOT PAID. 127.50 chips.
--
-- AUTHORITY. CLAUDE.md 10.9, and the owner's order of 2026-12-23 to finish
-- every open production alert. It is not a separate owner ruling.
--
-- WHAT HAPPENED (read from rows). In each hand below every player but one had
-- folded, so the hand was over and its winner known. The settlement was then
-- refused and ten minutes later the reaper voided it: every bet went back and
-- the winner got nothing.
--   * Nine hands dealt 17:45 to 17:46 UTC on 2026-12-23. The money tripwire
--     took a hand-run horse funding batch for a drain and froze every chip for
--     43 minutes. Cause fixed by 20261223203638 and 20261223231017.
--   * Three hands on 2026-12-24 (01:34, 03:13, 03:18 UTC). A promo player had
--     folded and won a later hand that settled first. Cause fixed by
--     20261224032509.
--
-- THE TREATMENT. Each winner is credited what the folded players had put in
-- (lightning_hand_player.committed_at_fold), from the bank of the winner's own
-- home club, through the credit door, under one key per hand. The rake of a
-- voided hand is not recorded, so none is taken: the house absorbs it. The
-- bets that went back to the folded players are not taken again (10.9 rule 3).
--
-- WHO IS NOT PAID HERE. Four other dealt hands voided in the same hours had two
-- players still in (63176629, 63234188, 63264738, 63282158). Who won them is
-- not in any row, so nothing is assumed; their bets already went back.
--
-- @already-made-whole-guard: refuses if any settlement or adjustment credit reached one of these winners from a club bank after the hand was voided, or if any of the hands has settled.
-- @rehearsal-schema-only-exempt: pays live winners from live hand rows and live club banks; a schema-only restore holds none of them, so the row check refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(amount)::numeric(12,2) FROM public.chip_ledger WHERE idempotency_key = ANY (ARRAY['voided_hand_winner:5dfe245a-39c4-4100-bb5c-76501fc5f20a', 'voided_hand_winner:46db0204-f7df-4acc-abcd-283bb8b5c93f', 'voided_hand_winner:17089bff-7d40-423e-b385-1c437b116833', 'voided_hand_winner:03c454d7-c54c-4439-a9a4-2f616dfe8418', 'voided_hand_winner:6398415e-0551-4f83-a0d7-ba769b4c5a06', 'voided_hand_winner:4b5f3ddf-6ff4-4624-a08a-0be565e56880', 'voided_hand_winner:df0a74e4-23f4-4f31-9d53-be22b3e63a5e', 'voided_hand_winner:dcd3ba2c-d631-463b-834a-6318bb4315ca', 'voided_hand_winner:f5d61adc-5c4d-4786-8c70-bbf9f00d9365', 'voided_hand_winner:6599f4d6-d077-423a-b846-00cde298f372', 'voided_hand_winner:5406e119-ca70-4c53-a868-86721b012ee3', 'voided_hand_winner:72610ad9-4625-4888-beb6-a93d2e6a015c']) AND category = 'settlement' AND from_type = 'club_treasury' AND to_type = 'player_wallet') = '12:127.50'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_mig    constant text := '20261224041211_voided_hands_pay_their_winners';
  c_actor  constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  c_total  constant numeric := 127.50;
  c_desc   constant text := 'Pot Of A Lightning Hand That Was Voided After You Won It';
  c_cases  constant jsonb := '[
    ["5dfe245a-39c4-4100-bb5c-76501fc5f20a", "13133bc4-9139-4066-8b55-8edd31ef2318", 14.50, "freeze"],
    ["46db0204-f7df-4acc-abcd-283bb8b5c93f", "aab5a8fc-f3a8-4f7f-b5fc-5c2e61553caf", 3.50, "freeze"],
    ["17089bff-7d40-423e-b385-1c437b116833", "a9fbbefc-e39c-41c5-afdc-251f7eb76b4f", 2.50, "freeze"],
    ["03c454d7-c54c-4439-a9a4-2f616dfe8418", "47dd33b3-1bd6-41a7-951e-8582dae98c5a", 10.50, "freeze"],
    ["6398415e-0551-4f83-a0d7-ba769b4c5a06", "7e2aea2c-a267-4cf5-b90c-546acbd4466c", 3.50, "freeze"],
    ["4b5f3ddf-6ff4-4624-a08a-0be565e56880", "5ba8dd2b-5ef8-4131-b4a8-877a243a9d4e", 14.00, "freeze"],
    ["df0a74e4-23f4-4f31-9d53-be22b3e63a5e", "00d92d99-be9f-4e63-8ab0-ec2d6d491bcc", 6.50, "freeze"],
    ["dcd3ba2c-d631-463b-834a-6318bb4315ca", "2936c42b-ebe2-4fd8-bc70-eee5e263d014", 3.50, "freeze"],
    ["f5d61adc-5c4d-4786-8c70-bbf9f00d9365", "8e30089b-cad4-402d-a477-7fcdb3db8d05", 6.00, "freeze"],
    ["6599f4d6-d077-423a-b846-00cde298f372", "6548dc2b-21a4-4c36-bc8f-7fa1a604644a", 16.50, "promo"],
    ["5406e119-ca70-4c53-a868-86721b012ee3", "2363f25c-c592-4cf9-a521-d458e3e71f36", 9.00, "promo"],
    ["72610ad9-4625-4888-beb6-a93d2e6a015c", "f1090e07-a6c9-4b37-acb5-b4dd4f191ce5", 37.50, "promo"]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.voided_hand_winner_probe', true), '') = 'on';
  v_case jsonb; v_hand uuid; v_user uuid; v_amount numeric; v_club uuid; v_name text; v_no bigint;
  v_voided timestamptz; v_key text; v_reason text; v_adj uuid; v_leg uuid;
  v_wallet numeric; v_after numeric; v_bank numeric; v_bank_after numeric;
  v_paid numeric := 0; v_receipts jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT count(DISTINCT c->>0) || ':' || sum((c->>2)::numeric)::numeric(12,2) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '12:127.50' THEN
    RAISE EXCEPTION 'the case list is not 12 hands totalling %', c_total;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig)
     OR EXISTS (SELECT 1 FROM public.wallet_credit_idempotency
                 WHERE key = ANY (ARRAY(SELECT 'voided_hand_winner:' || (c->>0) FROM jsonb_array_elements(c_cases) c)))
     OR EXISTS (SELECT 1 FROM public.chip_ledger
                 WHERE idempotency_key = ANY (ARRAY(SELECT 'voided_hand_winner:' || (c->>0) FROM jsonb_array_elements(c_cases) c))) THEN
    RAISE EXCEPTION 'these winners were already paid';
  END IF;

  -- Wallets first, banks last, and NO KEY UPDATE on both. Every hand save takes
  -- KEY SHARE on its club, which FOR UPDATE blocks: a rehearsal of this file on
  -- 2026-12-24 04:13 UTC took the two clubs FOR UPDATE, held up hand saves for
  -- 21 s and two of them deadlocked (both were saved 75 s later).
  PERFORM 1 FROM public.club_members m
    WHERE m.user_id = ANY (ARRAY(SELECT (c->>1)::uuid FROM jsonb_array_elements(c_cases) c))
      AND m.club_id IN ('a0000000-0000-0000-0000-000000000001', '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3')
    ORDER BY m.club_id, m.user_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.clubs
    WHERE id IN ('a0000000-0000-0000-0000-000000000001', '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3')
    ORDER BY id FOR NO KEY UPDATE;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>1 LOOP
    v_hand := (v_case->>0)::uuid; v_user := (v_case->>1)::uuid; v_amount := (v_case->>2)::numeric;

    -- 1. The outcome is read: voided, never settled, one player left in, and
    --    the folded players put in exactly the listed amount.
    SELECT h.voided_at, h.hand_number INTO v_voided, v_no FROM public.lightning_hand h
     WHERE h.hand_id = v_hand AND h.voided_at IS NOT NULL AND h.settled_at IS NULL AND h.settle_receipt IS NULL
       AND h.hand_history_id IS NULL AND h.hand_number IS NOT NULL;
    IF v_voided IS NULL THEN RAISE EXCEPTION 'hand % is not a dealt, voided, unsettled hand', v_hand; END IF;
    IF (SELECT count(*) FILTER (WHERE p.folded_at IS NULL) || ':'
            || (array_agg(p.player_id) FILTER (WHERE p.folded_at IS NULL))[1]::text || ':'
            || (sum(p.committed_at_fold) FILTER (WHERE p.folded_at IS NOT NULL))::numeric(12,2)
          FROM public.lightning_hand_player p WHERE p.hand_id = v_hand)
       IS DISTINCT FROM '1:' || v_user::text || ':' || v_amount::numeric(12,2)::text THEN
      RAISE EXCEPTION 'hand % does not read one winner % and % from the folded players', v_hand, v_user, v_amount;
    END IF;

    -- 2. Nobody is paid twice.
    IF EXISTS (SELECT 1 FROM public.chip_ledger l
                WHERE l.to_type = 'player_wallet' AND l.to_entity_id = v_user AND l.from_type = 'club_treasury'
                  AND l.category IN ('settlement', 'adjustment') AND l.created_at > v_voided) THEN
      RAISE EXCEPTION 'a settlement or adjustment credit already reached % after hand %', v_user, v_hand;
    END IF;

    SELECT p.username INTO STRICT v_name FROM public.profiles p WHERE p.id = v_user;
    v_club := public.fn_player_home_club(v_user, NULL);
    IF v_club IS NULL OR v_club NOT IN ('a0000000-0000-0000-0000-000000000001', '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3') THEN
      RAISE EXCEPTION 'the home club of % is not the one that was read', v_name;
    END IF;
    SELECT chip_balance INTO STRICT v_wallet FROM public.club_members
     WHERE club_id = v_club AND user_id = v_user;

    v_key := 'voided_hand_winner:' || v_hand::text;
    v_reason := v_name || ' won Lightning hand ' || v_no || ' (' || v_hand || '): every other player had folded, having put in '
      || v_amount || ' chips. The settlement was refused because '
      || CASE v_case->>3
           WHEN 'freeze' THEN 'the money tripwire had frozen every chip over a hand-run horse funding batch (2026-12-23 17:46 UTC; fixed by 20261223203638 and 20261223231017)'
           ELSE 'a promo player who had folded won a later hand that settled first (fixed by 20261224032509)' END
      || ', and the hand was voided: every bet went back and the winner got nothing. The pot is credited from the bank of the '
      || 'winner''s home club; the bets that went back are not taken again. Decided under CLAUDE.md 10.9. Migration ' || c_mig;
    v_adj := public.fn_ca_adjustment_under_10_9(NULL, v_user, v_amount, v_reason, c_mig,
               'Claude under CLAUDE.md 10.9: the pot of a won hand that was voided');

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
      WHERE decision_note = 'migration ' || c_mig AND status = 'settled') <> 12 THEN
    RAISE EXCEPTION 'settlement total failed: paid %', v_paid;
  END IF;

  INSERT INTO public.financial_alerts(severity, source, message, context, resolved, resolved_at, resolved_by, resolution)
  VALUES ('warning', 'voided_hand_winner', 'Winners Of Twelve Voided Lightning Hands Paid Their Pots',
    jsonb_build_object('migration', c_mig, 'hands', 12, 'total', c_total, 'receipts', v_receipts,
      'not_paid_two_players_still_in', jsonb_build_array(63176629, 63234188, 63264738, 63282158)),
    true, now(), c_actor,
    'Twelve Lightning hands were over, with every other player folded, when our own faults stopped them settling and '
    || 'they were voided. Each winner was credited what the folded players had put in, 127.50 in all, from their home '
    || 'club bank. Four hands with two players still in are not paid: no row says who won. Migration ' || c_mig);

  -- The deferred conservation checks run at COMMIT. They are forced early only
  -- in a probe (forcing them in the install trips the applier's own claim check).
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): 12 winners paid %, receipts %', v_paid, v_receipts;
  END IF;
END
$settle$;

COMMIT;
