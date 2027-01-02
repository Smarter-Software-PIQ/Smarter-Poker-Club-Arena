-- Runs the whole settlement block of 20270102004428_two_more_voided_lightning_winners_are_paid
-- with production's own credit door, journal triggers and deferred conservation checks, in the schema-only copy. The
-- rows are the two hands as read from production on 2027-01-02; the wallets and banks are round figures. $mig$ holds the
-- migration's own block, byte for byte (tests/two-more-voided-lightning-winners-are-paid.law.test.ts compares them).
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  c_block constant text := $mig$DO $settle$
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
$settle$;$mig$;
  m text; n integer; x record;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  INSERT INTO auth.users (id, email) SELECT q, left(q::text, 8) || '@players.example'
    FROM unnest(ARRAY['2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', '3a214221-830e-45b5-92da-9c0cf8ce192c', '31cf17ec-9b08-41bb-89cc-4da7fb32010c', '312e2301-afbf-4d44-b571-1f83c948401a', '14fe7a32-6ce4-4166-b61e-943ad6ab4f9f', '7c165d15-db68-46c9-89d1-b7f0533a3f13']::uuid[]) q ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.profiles (id, username) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'smarterpoker'),
    ('b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 'angeloken393'), ('3a214221-830e-45b5-92da-9c0cf8ce192c', 'groveellsworth'), ('31cf17ec-9b08-41bb-89cc-4da7fb32010c', 'bhamjeremy'), ('312e2301-afbf-4d44-b571-1f83c948401a', 'emberbellamy'), ('14fe7a32-6ce4-4166-b61e-943ad6ab4f9f', 'bishopnightingale'), ('7c165d15-db68-46c9-89d1-b7f0533a3f13', 'rowanellsworth') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.clubs (id, club_id, name, owner_id, chip_treasury) VALUES
    ('a0000000-0000-0000-0000-000000000001', 990001, 'Verify A', '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 1000),
    ('2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', 990002, 'Verify B', '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 1000);
  INSERT INTO public.club_members (club_id, user_id, status, role, chip_balance, joined_at) VALUES
    ('a0000000-0000-0000-0000-000000000001', 'b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 'approved', 'player', 100, now() - interval '90 days'),
    ('2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', '3a214221-830e-45b5-92da-9c0cf8ce192c', 'active', 'player', 100, now() - interval '90 days');
  INSERT INTO public.lightning_hand (hand_id, cluster_id, cluster_epoch, lightning_instance_id, formed_at, participants_locked_at,
      player_count, rules_version, matcher_version, blind_algorithm_version, lightning_version, rake_version, hand_number,
      host_table_id, voided_at, void_reason) VALUES
    ('28826d7c-3e12-495f-b734-523e8011c936','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,gen_random_uuid(),'2026-12-30 07:17:56Z','2026-12-30 07:17:56Z',6,'r','m','b','l','k',63836304,'160a17ed-7493-46ab-83e2-1b8bff62fad2','2026-12-30 07:21:15Z','reaped'),
    ('a477a888-e3f5-4f3b-adde-5323f793468e','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,gen_random_uuid(),'2026-12-30 07:17:56Z','2026-12-30 07:17:56Z',4,'r','m','b','l','k',63836307,'160a17ed-7493-46ab-83e2-1b8bff62fad2','2026-12-30 07:21:15Z','reaped');
  INSERT INTO public.lightning_hand_player (hand_id, player_id, pool_slot_id, seat, stack_before, fold_type, cluster_id,
      cluster_epoch, folded_at, committed_at_fold) VALUES
    ('28826d7c-3e12-495f-b734-523e8011c936','b4cd2cf5-7b88-4383-9b3c-d1cc231828e7',gen_random_uuid(),1,213.15,'none','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,NULL,NULL),
    ('28826d7c-3e12-495f-b734-523e8011c936','31cf17ec-9b08-41bb-89cc-4da7fb32010c',gen_random_uuid(),2,397.71,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',2),
    ('28826d7c-3e12-495f-b734-523e8011c936','3a214221-830e-45b5-92da-9c0cf8ce192c',gen_random_uuid(),3,410.55,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0),
    ('28826d7c-3e12-495f-b734-523e8011c936','7c165d15-db68-46c9-89d1-b7f0533a3f13',gen_random_uuid(),4,125.8,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0),
    ('28826d7c-3e12-495f-b734-523e8011c936','14fe7a32-6ce4-4166-b61e-943ad6ab4f9f',gen_random_uuid(),5,340.72,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0),
    ('28826d7c-3e12-495f-b734-523e8011c936','312e2301-afbf-4d44-b571-1f83c948401a',gen_random_uuid(),6,129.45,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0),
    ('a477a888-e3f5-4f3b-adde-5323f793468e','3a214221-830e-45b5-92da-9c0cf8ce192c',gen_random_uuid(),1,410.55,'none','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,NULL,NULL),
    ('a477a888-e3f5-4f3b-adde-5323f793468e','7c165d15-db68-46c9-89d1-b7f0533a3f13',gen_random_uuid(),2,125.8,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0.5),
    ('a477a888-e3f5-4f3b-adde-5323f793468e','312e2301-afbf-4d44-b571-1f83c948401a',gen_random_uuid(),3,129.45,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0),
    ('a477a888-e3f5-4f3b-adde-5323f793468e','14fe7a32-6ce4-4166-b61e-943ad6ab4f9f',gen_random_uuid(),4,340.72,'fast','f26f6efa-2470-49e7-8e96-6128f4d0cdb5',163,'2026-12-30 07:18:02Z',0);
  INSERT INTO smarter_private.lightning_unsettled_hands (hand_id, request_id, host_table_id, outcome, request) VALUES
    ('28826d7c-3e12-495f-b734-523e8011c936', gen_random_uuid(), '160a17ed-7493-46ab-83e2-1b8bff62fad2', 'host_lease_lost_before_settlement', '{"p_results": [{"won": 3, "showed": false, "fold_type": "none", "player_id": "b4cd2cf5-7b88-4383-9b3c-d1cc231828e7", "contributed": 1, "stack_after": 215.15}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "31cf17ec-9b08-41bb-89cc-4da7fb32010c", "contributed": 2, "stack_after": 395.71}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "3a214221-830e-45b5-92da-9c0cf8ce192c", "contributed": 0, "stack_after": 410.55}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "7c165d15-db68-46c9-89d1-b7f0533a3f13", "contributed": 0, "stack_after": 125.8}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "14fe7a32-6ce4-4166-b61e-943ad6ab4f9f", "contributed": 0, "stack_after": 340.72}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "312e2301-afbf-4d44-b571-1f83c948401a", "contributed": 0, "stack_after": 129.45}], "p_rake": 0, "p_bbj": 0, "p_hand_row": {"returned_uncalled": {"b4cd2cf5-7b88-4383-9b3c-d1cc231828e7": 2}}}'),
    ('a477a888-e3f5-4f3b-adde-5323f793468e', gen_random_uuid(), '160a17ed-7493-46ab-83e2-1b8bff62fad2', 'host_lease_lost_before_settlement', '{"p_results": [{"won": 2, "showed": false, "fold_type": "none", "player_id": "3a214221-830e-45b5-92da-9c0cf8ce192c", "contributed": 1.5, "stack_after": 411.05}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "7c165d15-db68-46c9-89d1-b7f0533a3f13", "contributed": 0.5, "stack_after": 125.3}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "312e2301-afbf-4d44-b571-1f83c948401a", "contributed": 0, "stack_after": 129.45}, {"won": 0, "showed": false, "fold_type": "fast", "player_id": "14fe7a32-6ce4-4166-b61e-943ad6ab4f9f", "contributed": 0, "stack_after": 340.72}], "p_rake": 0, "p_bbj": 0, "p_hand_row": {"returned_uncalled": {"3a214221-830e-45b5-92da-9c0cf8ce192c": 0.5}}}');
  INSERT INTO public.financial_alerts (severity, source, message, context)
  SELECT 'critical', 'lightning_settlement', 'verify', jsonb_build_object('hand_id', h, 'dedupe_key', 'lightning_voided_hand_owed:' || h)
    FROM unnest(ARRAY['28826d7c-3e12-495f-b734-523e8011c936', 'a477a888-e3f5-4f3b-adde-5323f793468e']) h;
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  -- 1. The probe: the whole block, every deferred check forced, then undone by its own error.
  PERFORM set_config('ca.voided_hand_winner_probe', 'on', true);
  BEGIN
    EXECUTE c_block;
    RAISE EXCEPTION 'the probe did not stop itself';
  EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
  IF m NOT LIKE 'PROBE OK (rolled back): 2 winners paid 2.50, %' THEN RAISE EXCEPTION 'VERIFY FAILED the probe said: %', m; END IF;
  RAISE NOTICE '%', m;
  PERFORM set_config('ca.voided_hand_winner_probe', '', true);

  -- 2. What it must refuse. Each case is undone before the next.
  FOR x IN SELECT * FROM (VALUES
    ('an earlier settlement credit', 'already reached', $q$INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
       VALUES ('club_treasury', '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', 'player_wallet', '3a214221-830e-45b5-92da-9c0cf8ce192c', 0.50, 'settlement', '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', '2026-12-31')$q$),
    ('an earlier manual adjustment', 'already names', $q$INSERT INTO public.ca_manual_adjustments (actor, actor_label, reason, amount, target_kind, target_id, status)
       VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'verify', repeat('made whole by hand ', 20), 2, 'player_wallet', 'b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 'proposed')$q$),
    ('a used key', 'already paid', $q$INSERT INTO public.wallet_credit_idempotency (key, user_id, amount) VALUES ('voided_hand_winner:28826d7c-3e12-495f-b734-523e8011c936', 'b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 2)$q$),
    ('a stack that disagrees', 'does not read one winner', $q$UPDATE public.lightning_hand_player SET stack_before = 214.15 WHERE hand_id = '28826d7c-3e12-495f-b734-523e8011c936' AND player_id = 'b4cd2cf5-7b88-4383-9b3c-d1cc231828e7'$q$),
    ('a fold that disagrees', 'does not read one winner', $q$UPDATE public.lightning_hand_player SET committed_at_fold = 1 WHERE hand_id = 'a477a888-e3f5-4f3b-adde-5323f793468e' AND player_id = '7c165d15-db68-46c9-89d1-b7f0533a3f13'$q$),
    ('a settled hand', 'not a dealt, voided', $q$UPDATE public.lightning_hand SET voided_at = NULL, void_reason = NULL WHERE hand_id = 'a477a888-e3f5-4f3b-adde-5323f793468e'$q$),
    ('a closed alert', 'were not open', $q$UPDATE public.financial_alerts SET resolved = true WHERE source = 'lightning_settlement' AND context->>'hand_id' = 'a477a888-e3f5-4f3b-adde-5323f793468e'$q$)
  ) t(what, says, change) LOOP
    m := NULL;
    BEGIN
      SET LOCAL session_replication_role = replica;
      IF x.change LIKE '%chip_ledger%' THEN ALTER TABLE public.chip_ledger DISABLE TRIGGER aaa_ca_refuse_replica_money_write; END IF;
      EXECUTE x.change;
      SET LOCAL session_replication_role = origin;
      EXECUTE c_block;
      RAISE EXCEPTION 'it paid';
    EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
    IF m NOT LIKE '%' || x.says || '%' THEN RAISE EXCEPTION 'VERIFY FAILED %: %', x.what, m; END IF;
    RAISE NOTICE 'refused, %: %', x.what, m;
  END LOOP;

  -- 3. The install itself, then everything COMMIT would check, then a second run.
  EXECUTE c_block;
  SET CONSTRAINTS ALL IMMEDIATE;
  SELECT count(*) INTO n FROM public.club_members WHERE (user_id, chip_balance) IN (('b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 102.00), ('3a214221-830e-45b5-92da-9c0cf8ce192c', 100.50));
  IF n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED the wallets are not 102.00 and 100.50'; END IF;
  SELECT count(*) INTO n FROM public.clubs WHERE (id, chip_treasury) IN (('a0000000-0000-0000-0000-000000000001', 998.00), ('2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', 999.50));
  IF n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED the banks are not 998.00 and 999.50'; END IF;
  SELECT count(*) INTO n FROM public.chip_ledger;
  IF n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED % journal rows, not 2', n; END IF;
  SELECT count(*) INTO n FROM public.financial_alerts WHERE resolved AND resolution IS NOT NULL;
  IF n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED % alerts closed, not 2', n; END IF;
  m := NULL;
  BEGIN EXECUTE c_block; EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
  IF m IS DISTINCT FROM 'these winners were already paid' THEN RAISE EXCEPTION 'VERIFY FAILED a second run: %', m; END IF;

  RAISE EXCEPTION 'VERIFY PASSED 2 winners paid 2.50 once (2.00 and 0.50), 7 wrong states refused, a second run refused';
END $verify$;
