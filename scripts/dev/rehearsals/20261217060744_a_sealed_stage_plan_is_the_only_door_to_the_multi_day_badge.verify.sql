-- Behavioural proof for 20261217060744 (multi-day R6) in the schema-only copy
-- of production, through production's real trigger set.
--
-- One two-day event: the guard refuses the badge without a plan; the real seal
-- writes it; Day 1 ends; the field is bagged; cancellation is refused; the
-- next day is rescheduled to now; resume begin, six seat entitlements, resume
-- complete. A terminal settlement is then attempted and reported.
--
-- FIXTURES are written with session_replication_role = replica (no triggers)
-- and are marked as such: the club, the players, the launch stand-in (the
-- launch is not what is being proven), the Day 2 tables and the engine lease.
-- EVERYTHING BETWEEN THEM runs with every production trigger armed.
--
-- The copy holds no rows, so the capability registry row is created here as
-- deployed. That is a fixture in a throwaway database; nothing here touches
-- production's readiness.
--
-- Each step reports "VERIFY STEP <name>: ..." as a notice. The first step that
-- production's schema refuses ends the run with VERIFY ERROR naming the step,
-- the message and the trigger or function context. Everything rolls back: the
-- pass is the final error.
DO $verify$
DECLARE
  c uuid := gen_random_uuid();
  e uuid := gen_random_uuid();
  op uuid := gen_random_uuid();
  lease uuid := gen_random_uuid();
  resume uuid := gen_random_uuid();
  day1 uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
  day2 uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
  u uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                    gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  stacks integer[] := ARRAY[12000, 8000, 5000, 20000, 3000, 7000];
  total integer := 55000;
  plan jsonb := jsonb_build_object('time_zone', 'America/Chicago', 'stages', jsonb_build_array(
    jsonb_build_object('stage_no', 1, 'end_after_level', 12),
    jsonb_build_object('stage_no', 2, 'scheduled_start_utc', to_char((now() + interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))));
  level jsonb := '{"index":13,"small_blind":400,"big_blind":800,"ante":800,"duration_ms":1200000}';
  blinds text := '[{"ante": 0, "level": 1, "bigBlind": 100, "smallBlind": 50, "durationMinutes": 20}]';
  r jsonb;
  marks jsonb;
  ent record;
  i integer;
  n integer;
  gen bigint;
  refused boolean;
  v_state text;
  v_pool_before jsonb;
  v_club_before jsonb;
  v_ledger_before bigint;
  v_step text := 'fixtures';
  v_msg text;
  v_ctx text;
  v_terminal text := 'not attempted';
  v_staged text := 'not attempted';
  fixture_tables text[] := ARRAY['clubs', 'club_members', 'tournaments', 'tournament_players', 'table_seats', 'hand_atomic_commits'];
  t text;
BEGIN
 BEGIN
  -- ---------------------------------------------------------------- fixtures
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SET LOCAL session_replication_role = replica; -- fixtures only
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row'),
    ('union_bank', 'counted', 'union_wallets', 'production registry row'),
    ('table_stack', 'counted', 'felt', 'production registry row'),
    ('prize_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('bounty_liability', 'counted', 'tournament_liability', 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path, stopped)
  VALUES ('tournament_registration', false), ('positive_issuance', false), ('cashout', false)
  ON CONFLICT (path) DO NOTHING;
  -- Reference row the creator reads (new starts are not on hold). Best effort:
  -- only the informational staged create step needs it.
  BEGIN
    INSERT INTO public.ca_tournament_start_hold (singleton, blocked) VALUES (true, false);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  DELETE FROM public.ca_mtt_admission_contract;
  INSERT INTO public.ca_mtt_admission_contract (singleton, abi) VALUES (true, 'unlimited-mtt-v2');
  -- The capability, available IN THIS COPY ONLY.
  DELETE FROM public.platform_capabilities WHERE capability_id = 'tournament.multi_day.single_flight';
  INSERT INTO public.platform_capabilities (capability_id, rule_version, title, scope, readiness, readiness_evidence, revision)
  VALUES ('tournament.multi_day.single_flight', 'multi-day-v1', 'Multi-Day Tournaments', 'tournament', 'deployed',
          '{"rehearsal":"20261217060744 verify query, throwaway copy"}', 1);
  INSERT INTO public.clubs (id, club_id, name, chip_pool) VALUES (c, 990000 + (random() * 9999)::int, 'Verify Two Day Club', 100000);
  INSERT INTO auth.users (id, email) VALUES (op, 'verify-md-op-' || left(e::text, 8) || '@players.example');
  INSERT INTO public.profiles (id, username, display_name) VALUES (op, 'verifymdop' || left(e::text, 8), 'Verify Operator');
  INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  VALUES (c, op, 'owner', 'active', 0, now() - interval '30 days');
  UPDATE public.clubs SET owner_id = op WHERE id = c;
  -- REGISTERING, guarantee above the pool: a second launch WOULD fund an overlay.
  INSERT INTO public.tournaments (id, name, buy_in_amount, buy_in_fee, starting_chips, start_time, status,
      current_players, max_players, min_players, current_level, club_id, prize_pool, total_rake, bounty_pool,
      guaranteed_prize, entry_contract_locked, is_rebuy, is_reentry, rebuy_levels, late_reg_levels, late_reg_mins,
      tournament_type, variant, format_contract, is_bounty, is_pko, is_mystery_bounty, is_premium_spin, ban_chat,
      payout_structure, blind_structure)
  VALUES (e, 'Verify Two Day Main', 90, 10, 10000, now() + interval '1 hour', 'REGISTERING',
      0, NULL, 3, 0, c, 0, 0, 0, 5000, false, false, false, 0, 6, 120, 'MTT', 'freezeout', 'mtt-v2',
      false, false, false, false, false, '[{"place": 1, "percentage": 100}]', blinds);
  INSERT INTO public.accepted_event_operations (event_kind, event_id, parent_event_id, club_id, union_id, accepted_at,
      accepted_by, authorization_basis, capability_versions)
  VALUES ('tournament', e, NULL, c, NULL, now(), op, '{"operator_access":"legacy_free","recorded_by":"verify fixture"}',
          '{"tournament.multi_day.single_flight":"multi-day-v1"}')
  ON CONFLICT (event_kind, event_id) DO NOTHING;
  SET LOCAL session_replication_role = origin;
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  -- ------------------------------------------------ 1. the guard, no plan yet
  v_step := 'guard refuses the badge without a sealed plan';
  refused := false;
  BEGIN
    UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = e;
  EXCEPTION WHEN SQLSTATE '0A000' THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    refused := v_msg LIKE 'The multi day badge is written only by a sealed stage plan%';
    IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED the badge was refused by something else: %', v_msg; END IF;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED the badge was written without a sealed plan'; END IF;
  refused := false;
  BEGIN
    PERFORM set_config('app.multi_day_stage_seal', e::text, true);
    UPDATE public.tournaments SET is_multi_day = true, total_days = 2 WHERE id = e;
  EXCEPTION WHEN SQLSTATE '0A000' THEN refused := true;
  END;
  PERFORM set_config('app.multi_day_stage_seal', '', true);
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a spoofed seal marker wrote the badge without a plan'; END IF;
  refused := false;
  BEGIN
    UPDATE public.tournaments SET day_number = 2 WHERE id = e;
  EXCEPTION WHEN SQLSTATE '0A000' THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    refused := v_msg LIKE 'Multi flight tournament structure is not built%';
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a structure column was not refused by the guard: %', v_msg; END IF;
  RAISE NOTICE 'VERIFY STEP 1 guard: badge refused without a plan (plain and with a spoofed marker); day_number refused';

  -- ------------------------------------------------------- 2. the real seal
  v_step := 'seal writes the plan and the badge';
  r := public.fn_seal_tournament_stage_plan(e, plan);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the seal refused: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournaments WHERE id = e AND is_multi_day AND total_days = 2) THEN
    RAISE EXCEPTION 'VERIFY FAILED the seal did not write the badge';
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;   -- as at the seal's COMMIT
  SET CONSTRAINTS ALL DEFERRED;
  r := public.fn_seal_tournament_stage_plan(e, plan);
  IF (r ->> 'replay')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED a second seal was not a replay: %', r; END IF;
  refused := false;
  BEGIN
    UPDATE public.tournaments SET is_multi_day = false WHERE id = e;
  EXCEPTION WHEN SQLSTATE '0A000' THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a sealed badge was taken off'; END IF;
  refused := false;
  BEGIN
    UPDATE public.tournaments SET flight_number = 2 WHERE id = e;
  EXCEPTION WHEN SQLSTATE '0A000' THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a structure column was admitted on a sealed event'; END IF;
  RAISE NOTICE 'VERIFY STEP 2 seal: plan sealed through every tournaments trigger, badge true and 2 days, replay answered, badge permanent, flight_number refused; contract versions recorded %',
    (SELECT count(*) FROM public.managed_game_contract_versions v WHERE v.game_kind = 'tournament' AND v.game_id = e);

  -- ----------------------- 2b. the atomic create-plus-seal request (reported)
  v_step := 'staged create request';
  BEGIN
    -- auth.sessions is not writable by this copy's postgres role, so a browser
    -- session cannot be fixtured. The operator is presented with service
    -- authority and their own subject: the session check answers as it does
    -- for the engine, and club authority and everything after it are real.
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role', 'sub', op)::text, true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', op::text, true);
    r := public.fn_create_staged_tournament_request(c, jsonb_build_object(
      'name', 'Verify Staged Two Day', 'type', 'mtt', 'gameVariant', 'NLH', 'buyIn', 100, 'startingStack', 10000,
      'minPlayers', 3, 'tableSize', 9, 'lateRegLevels', 6,
      'startTime', to_char((now() + interval '2 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'blindStructure', jsonb_build_array(jsonb_build_object('level', 1, 'smallBlind', 25, 'bigBlind', 50, 'ante', 0, 'durationMinutes', 20)),
      'payoutStructure', jsonb_build_array(jsonb_build_object('place', 1, 'percentage', 100)), 'payoutPercent', 15),
      gen_random_uuid(), op, plan);
    IF (r ->> 'success')::boolean IS TRUE THEN
      v_staged := format('created and sealed in one transaction; badge %s',
        (SELECT is_multi_day::text || ':' || total_days FROM public.tournaments WHERE id = (r ->> 'tournament_id')::uuid));
    ELSE
      v_staged := 'answered without creating: ' || left(r::text, 300);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    v_staged := 'raised: ' || v_msg || ' | ' || left(v_ctx, 400);
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RAISE NOTICE 'VERIFY STEP 2b staged create request (informational; service authority with the operator as subject): %', v_staged;

  -- ---------------------------------------- fixture: the launch and Day 1 play
  v_step := 'launch fixture';
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SET LOCAL session_replication_role = replica; -- fixtures only
  UPDATE public.tournaments
     SET status = 'RUNNING', started_at = now() - interval '3 hours', current_level = 12,
         level_started_at = now() - interval '20 minutes', current_players = 6, prize_pool = 540, total_rake = 60,
         entry_contract_locked = true,
         blind_level_state = '{"index":12,"small_blind":300,"big_blind":600,"ante":600}'
   WHERE id = e;
  INSERT INTO public.tournament_launch_receipts (tournament_id, launch_id, started_at, completed_at, lease_generation)
  VALUES (e, gen_random_uuid(), now() - interval '3 hours', now() - interval '3 hours', lease);
  FOR i IN 1..2 LOOP
    INSERT INTO public.tables (id, name, tournament_id, status, lifecycle, current_players, game_type, club_id, seat_game_scope)
    VALUES (day1[i], 'Verify Day 1 Table ' || i, e, 'running', 'live', 3, 'tournament', c, 'table:' || day1[i]);
  END LOOP;
  FOR i IN 1..6 LOOP
    INSERT INTO auth.users (id, email) VALUES (u[i], 'verify-md-' || i || '-' || left(e::text, 8) || '@players.example');
    INSERT INTO public.profiles (id, username, display_name) VALUES (u[i], 'verifymd' || i || left(e::text, 8), 'Verify ' || i);
    INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
    VALUES (c, u[i], 'player', 'active', 0, now() - interval '1 day');
    INSERT INTO public.tournament_players (tournament_id, user_id, status, chips, prize, club_id, table_id, seat_number, current_bounty)
    VALUES (e, u[i], 'playing', stacks[i], 0, c, day1[(i + 2) / 3], ((i - 1) % 3) + 1, 0);
    INSERT INTO public.table_seats (id, table_id, seat_number, user_id, stack, status, left_at, club_id,
        active_game_scope, active_parent_key)
    VALUES (gen_random_uuid(), day1[(i + 2) / 3], ((i - 1) % 3) + 1, u[i], stacks[i], 'active', NULL, c,
        'table:' || day1[(i + 2) / 3], 'tournament:' || e);
  END LOOP;
  FOR i IN 1..2 LOOP
    INSERT INTO public.hand_atomic_commits (table_id, hand_number, hand_id, payload_hash, stack_result)
    VALUES (day1[i], 1000000 + (random() * 800000000)::bigint + i, gen_random_uuid(), repeat('c', 64),
            jsonb_build_object('success', true, 'written', jsonb_build_object(
              u[(i - 1) * 3 + 1]::text, stacks[(i - 1) * 3 + 1],
              u[(i - 1) * 3 + 2]::text, stacks[(i - 1) * 3 + 2],
              u[(i - 1) * 3 + 3]::text, stacks[(i - 1) * 3 + 3])));
  END LOOP;
  INSERT INTO public.engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)
  VALUES (e, 'verify-engine', lease, 2, clock_timestamp());
  SET LOCAL session_replication_role = origin;
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SELECT jsonb_build_object('prize_pool', x.prize_pool, 'total_rake', x.total_rake, 'bounty_pool', x.bounty_pool,
           'guaranteed_prize', x.guaranteed_prize, 'payout_structure', x.payout_structure,
           'prize_pool_finalized', x.prize_pool_finalized, 'current_players', x.current_players)
    INTO v_pool_before FROM public.tournaments x WHERE x.id = e;
  SELECT jsonb_build_object('chip_pool', k.chip_pool, 'total_rake', k.total_rake) INTO v_club_before FROM public.clubs k WHERE k.id = c;
  SELECT count(*) INTO v_ledger_before FROM public.chip_ledger;

  -- --------------------------------------------------- 3. Day 1 ends (real)
  v_step := 'day end intent';
  r := public.fn_begin_stage_end(e, lease, 1, 12);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the day end refused: %', r; END IF;
  RAISE NOTICE 'VERIFY STEP 3 day end: %', r;

  -- ------------------------------------------------------- 4. the bag (real)
  v_step := 'bag';
  SELECT jsonb_agg(jsonb_build_object('table_id', h.table_id, 'last_hand_number', h.n)) INTO marks
    FROM (SELECT table_id, max(hand_number) AS n FROM public.hand_atomic_commits WHERE table_id = ANY (day1) GROUP BY 1) h;
  r := public.fn_bag_tournament_stage(e, lease, 1, marks);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the bag refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE;   -- as at the bag's COMMIT
  SET CONSTRAINTS ALL DEFERRED;
  IF (SELECT status FROM public.tournaments WHERE id = e) IS DISTINCT FROM 'BAGGED'
     OR (SELECT count(*) || ':' || sum(stack)::bigint FROM public.tournament_stage_bags WHERE tournament_id = e) <> '6:' || total
     OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
                 WHERE tb.tournament_id = e AND s.left_at IS NULL)
     OR (SELECT sum(chips) FROM public.tournament_players WHERE tournament_id = e AND status::text = 'playing') <> total THEN
    RAISE EXCEPTION 'VERIFY FAILED the bag did not hold every stack: status %, bags %, roster %',
      (SELECT status FROM public.tournaments WHERE id = e),
      (SELECT count(*) || ':' || sum(stack)::bigint FROM public.tournament_stage_bags WHERE tournament_id = e),
      (SELECT sum(chips) FROM public.tournament_players WHERE tournament_id = e AND status::text = 'playing');
  END IF;
  RAISE NOTICE 'VERIFY STEP 4 bag: 6 bags, % chips, status BAGGED, felt empty, tables %', total,
    (SELECT string_agg(tb.status::text, ',') FROM public.tables tb WHERE tb.tournament_id = e);

  -- -------------------------------------- 5. a bagged event is not cancellable
  v_step := 'cancel refused while bagged';
  refused := false;
  BEGIN
    r := public.atomic_cancel_tournament(e, op);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    refused := true;
  END;
  IF NOT refused OR (SELECT status FROM public.tournaments WHERE id = e) IS DISTINCT FROM 'BAGGED' THEN
    RAISE EXCEPTION 'VERIFY FAILED atomic_cancel_tournament did not refuse a BAGGED event: %', r;
  END IF;
  RAISE NOTICE 'VERIFY STEP 5 cancel: atomic_cancel_tournament refused with "%"', v_msg;
  refused := false;
  BEGIN
    UPDATE public.tournaments SET status = 'CANCELLED' WHERE id = e;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a direct CANCELLED write passed on a BAGGED event'; END IF;
  RAISE NOTICE 'VERIFY STEP 5 cancel: direct status write refused with "%"', v_msg;

  -- ------------------------------------------------ 6. reschedule to now (real)
  v_step := 'reschedule';
  r := public.fn_reschedule_tournament_stage(e, 2, clock_timestamp() + interval '1 second', 1, 'verify: start now');
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the reschedule refused: %', r; END IF;
  gen := (r ->> 'schedule_generation')::bigint;
  PERFORM pg_sleep(1.3);

  -- ------------------------------------- fixture: Day 2 tables and a heartbeat
  v_step := 'day two table fixture';
  SET LOCAL session_replication_role = replica; -- fixtures only
  FOR i IN 1..2 LOOP
    INSERT INTO public.tables (id, name, tournament_id, status, lifecycle, current_players, game_type, club_id, seat_game_scope, max_players)
    VALUES (day2[i], 'Verify Day 2 Table ' || i, e, 'waiting', 'live', 0, 'tournament', c, 'table:' || day2[i], 9);
  END LOOP;
  UPDATE public.engine_tournament_leases SET heartbeat_at = clock_timestamp() WHERE tournament_id = e;
  SET LOCAL session_replication_role = origin;

  -- -------------------------------------------------- 7. resume begin (real)
  v_step := 'resume begin';
  r := public.fn_begin_stage_resume(e, 2, resume, gen, lease, level);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the resume begin refused: %', r; END IF;
  RAISE NOTICE 'VERIFY STEP 7 resume begin: %', r;

  -- --------------------------------------- 8. one seat per entitlement (real)
  v_step := 'seat entitlement';
  i := 0;
  FOR ent IN SELECT id FROM public.tournament_qualification_entitlements WHERE tournament_id = e ORDER BY id LOOP
    r := public.fn_seat_stage_entitlement(e, resume, lease, ent.id, day2[(i % 2) + 1], (i / 2) + 1);
    IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED seat % refused: %', i + 1, r; END IF;
    r := public.fn_seat_stage_entitlement(e, resume, lease, ent.id, day2[(i % 2) + 1], (i / 2) + 1);
    IF (r ->> 'replay')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED seat % was not answered from its receipt: %', i + 1, r; END IF;
    i := i + 1;
  END LOOP;
  IF i <> 6 THEN RAISE EXCEPTION 'VERIFY FAILED % entitlements, expected 6', i; END IF;
  RAISE NOTICE 'VERIFY STEP 8 seats: 6 entitlements seated once each, replays answered';

  -- ----------------------------------------------- 9. resume complete (real)
  v_step := 'resume complete';
  r := public.fn_complete_stage_resume(e, resume, lease);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the resume complete refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE;   -- as at the resume's COMMIT
  SET CONSTRAINTS ALL DEFERRED;
  SELECT string_agg(g.stage_no || '=' || g.state, ',' ORDER BY g.stage_no) INTO v_state FROM public.tournament_stages g WHERE g.tournament_id = e;
  IF (SELECT status FROM public.tournaments WHERE id = e) IS DISTINCT FROM 'RUNNING' OR v_state <> '1=closed,2=running' THEN
    RAISE EXCEPTION 'VERIFY FAILED after the resume: status %, stages %', (SELECT status FROM public.tournaments WHERE id = e), v_state;
  END IF;
  IF (SELECT count(*) || ':' || sum(s.stack)::bigint FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
       WHERE tb.tournament_id = e AND s.left_at IS NULL) <> '6:' || total
     OR (SELECT sum(chips) FROM public.tournament_players WHERE tournament_id = e AND status::text = 'playing') <> total
     OR (SELECT count(*) FROM public.tournament_qualification_entitlements WHERE tournament_id = e AND state = 'consumed') <> 6 THEN
    RAISE EXCEPTION 'VERIFY FAILED the resume did not return every stack to the felt';
  END IF;
  -- The second RUNNING transition launched nothing: no readiness, overlay or rank.
  IF (SELECT jsonb_build_object('prize_pool', x.prize_pool, 'total_rake', x.total_rake, 'bounty_pool', x.bounty_pool,
             'guaranteed_prize', x.guaranteed_prize, 'payout_structure', x.payout_structure,
             'prize_pool_finalized', x.prize_pool_finalized, 'current_players', x.current_players)
        FROM public.tournaments x WHERE x.id = e) IS DISTINCT FROM v_pool_before THEN
    RAISE EXCEPTION 'VERIFY FAILED the bag or the resume changed the pool, the rake or the payout table: before %, after %',
      v_pool_before, (SELECT to_jsonb(x) FROM public.tournaments x WHERE x.id = e);
  END IF;
  IF (SELECT jsonb_build_object('chip_pool', k.chip_pool, 'total_rake', k.total_rake) FROM public.clubs k WHERE k.id = c)
       IS DISTINCT FROM v_club_before
     OR (SELECT count(*) FROM public.chip_ledger) <> v_ledger_before THEN
    RAISE EXCEPTION 'VERIFY FAILED the bag or the resume moved chips: club before %, after %, ledger rows % -> %',
      v_club_before, (SELECT jsonb_build_object('chip_pool', k.chip_pool, 'total_rake', k.total_rake) FROM public.clubs k WHERE k.id = c),
      v_ledger_before, (SELECT count(*) FROM public.chip_ledger);
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_players WHERE tournament_id = e AND (position IS NOT NULL OR eliminated_at IS NOT NULL))
     OR (SELECT count(*) FROM public.tournament_launch_receipts WHERE tournament_id = e) <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED the resume ranked a survivor or wrote a second launch receipt';
  END IF;
  RAISE NOTICE 'VERIFY STEP 9 resume complete: RUNNING, stages %, 6 seats and % chips on the felt, pool/rake/payout table and club treasury unchanged, no ledger row, nobody ranked, one launch receipt',
    v_state, total;

  -- ------------------------------ 10. terminal settlement (attempted, reported)
  -- The entries above are fixture rows, not purchases, so the event holds no
  -- escrow or funding receipts. This step only reports what the real terminal
  -- door answers for a resumed event whose field is decided.
  v_step := 'terminal settlement attempt';
  BEGIN
    ALTER TABLE public.table_seats DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
    ALTER TABLE public.tournament_players DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
    SET LOCAL session_replication_role = replica; -- fixtures only: bust five, leave one
    UPDATE public.table_seats s SET left_at = clock_timestamp(), stack = 0, status = 'left',
           active_game_scope = NULL, active_parent_key = NULL
      FROM public.tables tb WHERE tb.id = s.table_id AND tb.tournament_id = e AND s.user_id <> u[4] AND s.left_at IS NULL;
    UPDATE public.table_seats s SET stack = total
      FROM public.tables tb WHERE tb.id = s.table_id AND tb.tournament_id = e AND s.user_id = u[4] AND s.left_at IS NULL;
    UPDATE public.tournament_players SET status = 'eliminated', chips = 0, eliminated_at = clock_timestamp(),
           position = 1 + array_position(ARRAY[u[1], u[6], u[2], u[5], u[3]], user_id)
     WHERE tournament_id = e AND user_id <> u[4];
    UPDATE public.tournament_players SET chips = total WHERE tournament_id = e AND user_id = u[4];
    SET LOCAL session_replication_role = origin;
    ALTER TABLE public.table_seats ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
    ALTER TABLE public.tournament_players ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
    r := public.fn_complete_tournament_terminal(e, u[4], 'places');
    v_terminal := 'answered: ' || left(r::text, 500) || ' | status ' || (SELECT status FROM public.tournaments WHERE id = e);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    v_terminal := 'raised: ' || v_msg || ' | ' || left(v_ctx, 500);
  END;
  SET LOCAL session_replication_role = origin;
  RAISE NOTICE 'VERIFY STEP 10 terminal settlement (informational, unfunded fixture entries): %', v_terminal;

  RAISE EXCEPTION 'VERIFY PASSED guard, seal with badge, day end, bag, cancel refusal, reschedule, resume begin, six seats and resume complete all ran through production''s triggers with every chip conserved; staged create: % ; terminal: %',
    left(v_staged, 200), left(v_terminal, 300);
 EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
  IF v_msg LIKE 'VERIFY %' THEN RAISE; END IF;
  RAISE EXCEPTION 'VERIFY ERROR at step %: % | %', v_step, v_msg, left(v_ctx, 1800);
 END;
END $verify$;
