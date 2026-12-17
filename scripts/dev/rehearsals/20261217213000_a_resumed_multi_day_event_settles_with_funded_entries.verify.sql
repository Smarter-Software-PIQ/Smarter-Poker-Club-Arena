-- Terminal settlement of a RESUMED multi-day event with REAL funded entries,
-- in the schema-only copy of production, through production's real triggers.
-- Run it with scripts/dev/rehearse-migration.sh (the manual door of
-- window-migrations-install-before-merge.yml): production's schema is captured
-- read-only, restored into a throwaway container, the branch's migrations are
-- installed as data, then this query runs there. The copy holds no rows and
-- nothing touches production. Step 2 proves the restart-series guard
-- (20261217152718) when the copy carries it and says so when it does not.
--
-- REAL (every production trigger armed): the atomic create-plus-seal request;
-- three human registrations (fn_register_for_tournament) and three horse
-- registrations (fn_register_horse_for_tournament, wallet charged), all paid
-- from club wallets into escrow; the engine lease claim; launch begin, table
-- creation as the engine, six atomic seats, launch complete; entry window
-- close; day end, bag, reschedule, resume begin, six seats, resume complete;
-- five eliminations through fn_eliminate_tournament_player_atomic; the
-- terminal settlement fn_complete_tournament_terminal.
--
-- FIXTURES (session_replication_role = replica, named as such): reference rows
-- an empty copy lacks (start hold, emergency stops, admission contract, chip
-- store coverage, capability row made deployed IN THIS COPY), the club and its
-- treasury, the six players' accounts, their accounting-agreement rows and opening wallet balances, the level
-- clock reaching the Day 1 end, the heartbeat, and the hand results (stack
-- moves plus a hand_atomic_commits row) that the engine would have committed.
--
-- COMMIT BOUNDARIES: the engine runs each door in its own transaction. This
-- query is one transaction, so after each door it forces the deferred checks
-- (SET CONSTRAINTS ALL IMMEDIATE) and clears the transaction-local settings a
-- commit would discard (the ledger tally and the entry-period marker).
--
-- Each step prints "VERIFY STEP n ...". The first refusal ends the run with
-- VERIFY ERROR naming the step. Everything rolls back: the pass is the final
-- error "VERIFY PASSED ...".
DO $verify$
DECLARE
  -- Deep Stack Society's id: a chip house board where horses are seated
  -- (fn_ca_house_board_allows_automation, ca_horse_club_assignments). The
  -- copy holds no rows, so this is a fresh club under that id.
  c uuid := '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
  op uuid := gen_random_uuid();
  e uuid;
  lease uuid;
  launch uuid := gen_random_uuid();
  resume uuid := gen_random_uuid();
  t1 uuid;
  day2 uuid;
  u uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                    gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  horse boolean[] := ARRAY[false, false, false, true, true, true];
  wallet numeric := 1000;
  plan jsonb := jsonb_build_object('time_zone', 'America/Chicago', 'stages', jsonb_build_array(
    jsonb_build_object('stage_no', 1, 'end_after_level', 12),
    jsonb_build_object('stage_no', 2, 'scheduled_start_utc', to_char((now() + interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))));
  level jsonb := '{"index":13,"small_blind":400,"big_blind":800,"ante":800,"duration_ms":1200000}';
  cfg jsonb;
  r jsonb;
  marks jsonb;
  ent record;
  i integer;
  k integer;
  gen bigint;
  fmt text;
  total numeric;
  winner uuid;
  bust_order integer[] := ARRAY[1, 6, 2, 5, 3];   -- humans and horses interleaved
  v_hand uuid;
  v_settle uuid;
  v_before numeric;
  v_seat record;
  w_before jsonb;
  w_after jsonb;
  snap_launch jsonb;
  snap_resume jsonb;
  v_step text := 'fixtures';
  v_msg text;
  v_ctx text;
  report text := '';
  fixture_tables text[] := ARRAY['clubs', 'club_wallets', 'club_members', 'tournaments', 'tournament_players', 'table_seats', 'hand_atomic_commits'];
  t text;
  day2_refused text;               -- the real Day 2 table insert's refusal, if any
  treasury_open numeric;           -- the club treasury before the first charge
  wallets_open numeric;            -- the six wallets before the first charge
  problems text[] := ARRAY[]::text[];
  snap_end jsonb;
BEGIN
 BEGIN
  -- ---------------------------------------------------------------- fixtures
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SET LOCAL session_replication_role = replica; -- fixtures only
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    -- Production's full chip store registry (read 2026-12-17).
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row'),
    ('union_bank', 'counted', 'union_wallets', 'production registry row'),
    ('table_stack', 'counted', 'felt', 'production registry row'),
    ('prize_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('bounty_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('agent_wallet', 'counted', 'agent_wallets', 'production registry row'),
    ('bbj_pool', 'counted', 'bbj_pools', 'production registry row'),
    ('chip_retirement', 'noncirculating', NULL, 'production registry row'),
    ('club_wallet', 'counted', 'club_wallets', 'production registry row'),
    ('credit_facility', 'uncounted', NULL, 'production registry row'),
    ('credit_receivable', 'uncounted', NULL, 'production registry row'),
    ('escrow', 'counted', 'ticket_escrow', 'production registry row'),
    ('insurance_bank', 'counted', 'club_insurance + union insurance_wallet', 'production registry row'),
    ('issuance_reserve', 'noncirculating', NULL, 'production registry row'),
    ('leaderboard_round', 'counted', 'leaderboard_liability', 'production registry row'),
    ('opening_setup', 'counted', 'leaderboard_liability', 'production registry row'),
    ('promo_wallet', 'counted', 'club_promo + agent_promo + union promo_wallet', 'production registry row'),
    ('rakeback_payable', 'uncounted', NULL, 'production registry row'),
    ('refund_payable', 'uncounted', NULL, 'production registry row'),
    ('settlement_suspense', 'uncounted', NULL, 'production registry row'),
    ('spin_reserve', 'counted', 'spin_pools + union spin_reserve_wallet', 'production registry row'),
    ('system_burn', 'noncirculating', NULL, 'production registry row'),
    ('system_mint', 'noncirculating', NULL, 'production registry row'),
    ('union_wallet', 'counted', 'union_wallets', 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path, stopped)
  VALUES ('tournament_registration', false), ('positive_issuance', false), ('cashout', false)
  ON CONFLICT (path) DO NOTHING;
  -- Production's singleton configuration rows (read 2026-12-17), absent from a schema-only copy.
  INSERT INTO smarter_private.daily_window_policy SELECT * FROM jsonb_populate_record(NULL::smarter_private.daily_window_policy, '{"singleton":true,"time_zone":"America/Chicago","spin_sng_stop":"03:00:00","last_hand":"03:58:00","window_start":"04:00:00","window_end":"06:00:00","first_tournament_start":"06:00:00","last_tournament_start":"23:00:00","monday_reopen_limit":"07:00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.accounting_tournament_fee_cutover SELECT * FROM jsonb_populate_record(NULL::public.accounting_tournament_fee_cutover, '{"singleton":true,"starts_at":"2026-09-17T18:24:02.831517+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.accounting_cash_accrual_cutover SELECT * FROM jsonb_populate_record(NULL::public.accounting_cash_accrual_cutover, '{"singleton":true,"starts_at":"2026-09-17T18:24:04.643251+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_ledger_invariant_mode SELECT * FROM jsonb_populate_record(NULL::public.ca_ledger_invariant_mode, '{"singleton":true,"mode":"refuse","changed_at":"2026-10-02T02:31:54.143466+00:00","reason":"production registry row (copied for the verify fixture)"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_free_buy_start_pause SELECT * FROM jsonb_populate_record(NULL::public.ca_free_buy_start_pause, '{"singleton":true,"paused":false,"reason":"production registry row (copied for the verify fixture)","set_by":"verify fixture","set_at":"2026-11-19T10:21:53.073779+00:00","operation_id":"7491c037-5a18-432c-a050-22d68c43db68"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.tournament_deal_review_policy SELECT * FROM jsonb_populate_record(NULL::public.tournament_deal_review_policy, '{"singleton":true,"request_seconds":120,"consent_seconds":120}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_engine_runtime_settings_active SELECT * FROM jsonb_populate_record(NULL::public.ca_engine_runtime_settings_active, '{"singleton":true,"version":27,"activated_at":"2026-12-10T07:35:19.570343+00:00","actor":"verify fixture"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_club_acct_state SELECT * FROM jsonb_populate_record(NULL::public.ca_club_acct_state, '{"singleton":true,"live_from":"2026-11-15T05:10:45.463367+00:00","bbj_live_from":"2026-11-17T06:28:42.08019+00:00","bbj_attachment_xid":"3187319749"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO smarter_private.original_treasury_funding_cutover SELECT * FROM jsonb_populate_record(NULL::smarter_private.original_treasury_funding_cutover, '{"singleton":true,"installed_at":"2026-10-27T18:28:03.555558+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.agent_credit_tracking_policy SELECT * FROM jsonb_populate_record(NULL::public.agent_credit_tracking_policy, '{"singleton":true,"activated_at":"2026-10-30T08:08:31.632508+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.leaderboard_basis_rollout SELECT * FROM jsonb_populate_record(NULL::public.leaderboard_basis_rollout, '{"singleton":true,"installed_at":"2026-10-09T12:31:14.36293+00:00","weekly_v2_from":"2026-10-11","monthly_v2_from":"2026-11-01","contract_version":"complete_capture_v2"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO smarter_private.daily_v1_rollout SELECT * FROM jsonb_populate_record(NULL::smarter_private.daily_v1_rollout, '{"singleton":true,"mode":"active","starts_on":"2026-12-06"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_horse_club_split_state SELECT * FROM jsonb_populate_record(NULL::public.ca_horse_club_split_state, '{"singleton":true,"phase":"enforcing","operation_id":"5b11c1b0-2026-1102-0000-000000000001","changed_at":"2026-11-02T20:52:20.956669+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO public.accounting_owner_direct_fee_incident SELECT * FROM jsonb_populate_record(NULL::public.accounting_owner_direct_fee_incident, '{"singleton":true,"starts_at":"2026-10-19T15:43:10+00:00","ends_at":"2026-10-19T21:42:21.056079+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  INSERT INTO smarter_private.weekly_payout_phase_configuration SELECT * FROM jsonb_populate_record(NULL::smarter_private.weekly_payout_phase_configuration, '{"singleton":true,"cutover_period_end":"2026-11-02T08:00:00+00:00","installed_at":"2026-10-29T04:05:08.859362+00:00"}'::jsonb) ON CONFLICT DO NOTHING;
  DELETE FROM public.ca_tournament_start_hold;
  INSERT INTO public.ca_tournament_start_hold (singleton, operation_id, blocked, reason, requested_at)
  VALUES (true, gen_random_uuid(), false, 'verify fixture: new starts are open in this copy', now());
  DELETE FROM public.ca_mtt_admission_contract;
  INSERT INTO public.ca_mtt_admission_contract (singleton, abi) VALUES (true, 'unlimited-mtt-v2');
  DELETE FROM public.platform_capabilities WHERE capability_id = 'tournament.multi_day.single_flight';
  INSERT INTO public.platform_capabilities (capability_id, rule_version, title, scope, readiness, readiness_evidence, revision)
  VALUES ('tournament.multi_day.single_flight', 'multi-day-v1', 'Multi-Day Tournaments', 'tournament', 'deployed',
          '{"rehearsal":"funded settlement verify query, throwaway copy"}', 1);
  -- A chip house board where horses play: the pilot runs in one.
  INSERT INTO public.clubs (id, club_id, name, chip_pool) VALUES (c, 990000 + (random() * 9999)::int, 'Verify Funded Two Day Club', 1000000);
  -- The canonical club wallet trg_create_canonical_club_wallet writes on a
  -- club's INSERT (replica mode skipped it); the terminal fee settlement
  -- (fn_settle_tournament_rake) books the period and lifetime rake there.
  INSERT INTO public.club_wallets (club_id) VALUES (c) ON CONFLICT (club_id) DO NOTHING;
  INSERT INTO public.ca_horse_club_manifests (version, manifest_sha256, deep_stack_count, felt_count, rule)
  VALUES ('verify-fixture', repeat('0', 64), 3, 0, 'verify fixture: three horses assigned to this club');
  INSERT INTO auth.users (id, email) VALUES (op, 'verify-fd-op-' || left(c::text, 8) || '@players.example');
  INSERT INTO public.profiles (id, username, display_name) VALUES (op, 'verifyfdop' || left(c::text, 8), 'Verify Operator');
  INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  VALUES (c, op, 'owner', 'active', 0, now() - interval '30 days');
  UPDATE public.clubs SET owner_id = op WHERE id = c;
  FOR i IN 1..6 LOOP
    INSERT INTO auth.users (id, email) VALUES (u[i], 'verify-fd-' || i || '-' || left(c::text, 8) || '@players.example');
    INSERT INTO public.profiles (id, username, display_name, is_horse)
    VALUES (u[i], 'verifyfd' || i || left(c::text, 8), CASE WHEN horse[i] THEN 'Verify Horse ' ELSE 'Verify Human ' END || i, horse[i]);
    INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
    VALUES (c, u[i], 'player', 'active', wallet, now() - interval '10 days');
    IF horse[i] THEN
      INSERT INTO public.ca_horse_club_assignments (horse_id, club_id, manifest_version) VALUES (u[i], c, 'verify-fixture');
    END IF;
  END LOOP;
  -- The row the club_members accounting_agreement_history trigger writes on a
  -- member's INSERT (fn_accounting_agreement_capture). The members above were
  -- written in replica mode, which skips that trigger; production members carry it.
  -- Observed when the member joined (days before this query), as a real
  -- member's row is; this query's own clock is later than its charges' stamp.
  INSERT INTO public.accounting_agreement_history (entity_type, entity_key, club_id, subject_user_id, event_type, observed_at, actor_id, before_terms, after_terms)
  SELECT 'club_members', m.club_id::text || ':' || m.user_id::text, m.club_id, m.user_id, 'INSERT', m.joined_at, NULL, NULL,
         public.fn_accounting_agreement_terms('club_members', to_jsonb(m))
    FROM public.club_members m WHERE m.club_id = c;
  SET LOCAL session_replication_role = origin;
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;

  -- ------------------------------------ 1. atomic create-plus-seal (real)
  v_step := 'staged create request';
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role', 'sub', op)::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', op::text, true);
  cfg := jsonb_build_object(
    'name', 'Verify Funded Two Day', 'type', 'mtt', 'gameVariant', 'NLH', 'buyIn', 100, 'startingStack', 10000,
    'minPlayers', 2, 'maxPlayers', 100, 'tableSize', 9, 'lateRegistrationLevels', 2, 'guaranteedPrize', 1000,
    'startTime', to_char((now() + interval '20 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'blindStructure', jsonb_build_array(jsonb_build_object('level', 1, 'smallBlind', 25, 'bigBlind', 50, 'ante', 0, 'durationMinutes', 20)),
    'payoutStructure', jsonb_build_array(jsonb_build_object('place', 1, 'percentage', 100)), 'payoutPercent', 15);
  r := public.fn_create_staged_tournament_request(c, cfg, gen_random_uuid(), op, plan);
  IF (r ->> 'success')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the staged create refused: %', r; END IF;
  e := (r ->> 'tournament_id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.tournaments WHERE id = e AND is_multi_day AND total_days = 2) THEN
    RAISE EXCEPTION 'VERIFY FAILED the atomic create did not badge the event: %', r;
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  report := report || format(' | create: badged, %s', (SELECT jsonb_build_object('buy_in', buy_in_amount, 'fee', buy_in_fee, 'guarantee', guaranteed_prize, 'start', start_time) FROM public.tournaments WHERE id = e));
  RAISE NOTICE 'VERIFY STEP 1 create: %', report;

  -- ------------------------------ 2. the restart guard (20261217152718, real)
  v_step := 'restart guard';
  IF to_regprocedure('public.fn_tournaments_sealed_multi_day_never_repeats()') IS NULL THEN
    RAISE NOTICE 'VERIFY STEP 2 restart guard: not installed in this copy (20261217152718 has not reached production); skipped';
  ELSE
    BEGIN
      UPDATE public.tournaments SET restart_every_minutes = 60 WHERE id = e;
      RAISE EXCEPTION 'VERIFY FAILED a sealed event accepted a restart setting';
    EXCEPTION WHEN SQLSTATE '0A000' THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg NOT LIKE 'A multi day event cannot repeat%' THEN RAISE EXCEPTION 'VERIFY FAILED refused by something else: %', v_msg; END IF;
    END;
    RAISE NOTICE 'VERIFY STEP 2 restart guard: refused on the sealed event';
  END IF;

  -- --------------------------------- 3. six paid registrations (real)
  v_step := 'registration';
  SELECT chip_treasury INTO treasury_open FROM public.clubs WHERE id = c;
  SELECT sum(chip_balance) INTO wallets_open FROM public.club_members WHERE club_id = c AND user_id = ANY (u);
  SELECT jsonb_object_agg(m.user_id, m.chip_balance) INTO w_before FROM public.club_members m WHERE m.club_id = c AND m.user_id = ANY (u);
  FOR i IN 1..6 LOOP
    IF horse[i] THEN
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      r := public.fn_register_horse_for_tournament(e, u[i], true);
    ELSE
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role', 'sub', u[i])::text, true);
      PERFORM set_config('request.jwt.claim.sub', u[i]::text, true);
      r := public.fn_register_for_tournament(e, false);
    END IF;
    IF COALESCE((r ->> 'ok')::boolean, (r ->> 'success')::boolean) IS NOT TRUE THEN
      RAISE EXCEPTION 'VERIFY FAILED registration % (%) refused: %', i, CASE WHEN horse[i] THEN 'horse' ELSE 'human' END, r;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  SELECT jsonb_object_agg(m.user_id, m.chip_balance) INTO w_after FROM public.club_members m WHERE m.club_id = c AND m.user_id = ANY (u);
  IF (SELECT count(DISTINCT (w_before ->> x::text)::numeric - (w_after ->> x::text)::numeric) FROM unnest(u) x) <> 1
     OR (SELECT min((w_before ->> x::text)::numeric - (w_after ->> x::text)::numeric) FROM unnest(u) x) <= 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED humans and horses were not charged the same: before %, after %', w_before, w_after;
  END IF;
  report := format('charge %s each (3 humans, 3 horses); escrow %s; funding receipts %s; obligations %s',
    (SELECT (w_before ->> u[1]::text)::numeric - (w_after ->> u[1]::text)::numeric),
    (SELECT to_jsonb(x) - 'tournament_id' FROM public.tournament_escrow x WHERE x.tournament_id = e),
    (SELECT count(*) FROM public.tournament_participant_funding_receipts f WHERE f.tournament_id = e),
    (SELECT count(*) FROM public.tournament_obligations o WHERE o.tournament_id = e));
  RAISE NOTICE 'VERIFY STEP 3 registration: %', report;

  -- -------------------------------------------- 4. lease and launch (real)
  v_step := 'start time reached';
  UPDATE public.tournaments SET start_time = clock_timestamp() - interval '1 second' WHERE id = e;
  v_step := 'lease claim';
  lease := gen_random_uuid();
  r := to_jsonb(public.claim_tournament_lease_v2(e, 'verify-engine', 'verify', lease, 30));
  IF NOT EXISTS (SELECT 1 FROM public.engine_tournament_leases WHERE tournament_id = e AND lease_generation = lease) THEN
    RAISE EXCEPTION 'VERIFY FAILED the lease was not claimed: %', r;
  END IF;
  v_step := 'launch begin';
  fmt := public.fn_ca_tournament_recorded_format(e);
  r := public.fn_begin_tournament_launch_atomic(e, launch, clock_timestamp(), lease, fmt);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED launch begin refused: %', r; END IF;
  v_step := 'launch table (engine insert)';
  INSERT INTO public.tables (club_id, tournament_id, name, game_type, game_variant, stakes, small_blind, big_blind, ante,
      min_buy_in, max_buy_in, max_players, current_players, status, action_time_seconds, big_blind_ante_enabled,
      all_in_or_fold, allow_rabbit_hunt)
  VALUES (c, e, 'Verify Funded Two Day - Table 1', 'tournament', 'nlh', '25/50', 25, 50, 0, 0, 0, 9, 0, 'running', 15, false, false, true)
  RETURNING id INTO t1;
  -- The engine commits each table insert on its own; its deferred origin proof
  -- runs at that commit, while the event is REGISTERING with the incomplete
  -- launch receipt.
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  v_step := 'launch seats';
  FOR i IN 1..6 LOOP
    r := public.fn_assign_tournament_player_seat_atomic(e, u[i], t1, i);
    IF COALESCE((r ->> 'ok')::boolean, true) IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED seat % refused: %', i, r; END IF;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  END LOOP;
  v_step := 'launch complete';
  r := public.fn_complete_tournament_launch_atomic(e, launch, lease, fmt);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED launch complete refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  -- fixture: the level clock reaches the end of late registration (level 2)
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SET LOCAL session_replication_role = replica;
  UPDATE public.tournaments SET current_level = 3, blind_level_state = '{"index":3,"small_blind":100,"big_blind":200,"ante":25}' WHERE id = e;
  SET LOCAL session_replication_role = origin;
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  RAISE NOTICE 'VERIFY STEP 4a launch: % | pool before close %', r, (SELECT prize_pool FROM public.tournaments WHERE id = e);
  v_step := 'entry window close';
  r := public.fn_close_tournament_entry_window(e, 'verify.entry_window_close');
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  SELECT jsonb_build_object('status', x.status, 'prize_pool', x.prize_pool, 'total_rake', x.total_rake,
      'guarantee', x.guaranteed_prize, 'finalized', x.prize_pool_finalized, 'payout', x.payout_structure,
      'club_chip_pool', (SELECT chip_pool FROM public.clubs WHERE id = c),
      'escrow', (SELECT to_jsonb(s) - 'tournament_id' FROM public.tournament_escrow s WHERE s.tournament_id = e),
      'felt', (SELECT sum(stack) FROM public.table_seats WHERE table_id = t1 AND left_at IS NULL),
      'ledger_rows', (SELECT count(*) FROM public.chip_ledger l WHERE l.tournament_id = e))
    INTO snap_launch FROM public.tournaments x WHERE x.id = e;
  RAISE NOTICE 'VERIFY STEP 4 launch: entry close %; snapshot %', r, snap_launch;

  -- ---------------------- fixture: Day 1 play reaches the end of level 12
  v_step := 'day one fixture';
  total := (SELECT sum(stack) FROM public.table_seats WHERE table_id = t1 AND left_at IS NULL);
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;
  SET LOCAL session_replication_role = replica; -- fixtures only
  UPDATE public.tournaments SET current_level = 12, level_started_at = now() - interval '20 minutes',
         blind_level_state = '{"index":12,"small_blind":300,"big_blind":600,"ante":600}' WHERE id = e;
  INSERT INTO public.hand_atomic_commits (table_id, hand_number, hand_id, payload_hash, stack_result)
  SELECT t1, 1000000 + (random() * 800000000)::bigint, gen_random_uuid(), repeat('d', 64),
         jsonb_build_object('success', true, 'written', jsonb_object_agg(s.user_id::text, s.stack))
    FROM public.table_seats s WHERE s.table_id = t1 AND s.left_at IS NULL;
  UPDATE public.engine_tournament_leases SET heartbeat_at = clock_timestamp() WHERE tournament_id = e;
  SET LOCAL session_replication_role = origin;
  FOREACH t IN ARRAY fixture_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
  END LOOP;

  -- -------------------------- 5. day end, bag, reschedule, resume (real)
  v_step := 'day end intent';
  r := public.fn_begin_stage_end(e, lease, 1, 12);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the day end refused: %', r; END IF;
  v_step := 'bag';
  SELECT jsonb_agg(jsonb_build_object('table_id', h.table_id, 'last_hand_number', h.n)) INTO marks
    FROM (SELECT table_id, max(hand_number) AS n FROM public.hand_atomic_commits WHERE table_id = t1 GROUP BY 1) h;
  r := public.fn_bag_tournament_stage(e, lease, 1, marks);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the bag refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  IF (SELECT sum(stack) FROM public.tournament_stage_bags WHERE tournament_id = e) <> total THEN
    RAISE EXCEPTION 'VERIFY FAILED the bag did not hold every chip';
  END IF;
  v_step := 'reschedule';
  r := public.fn_reschedule_tournament_stage(e, 2, clock_timestamp() + interval '1 second', 1, 'verify: start now');
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the reschedule refused: %', r; END IF;
  gen := (r ->> 'schedule_generation')::bigint;
  PERFORM pg_sleep(1.3);
  v_step := 'day two table (engine insert)';
  SET LOCAL session_replication_role = replica; -- heartbeat fixture
  UPDATE public.engine_tournament_leases SET heartbeat_at = clock_timestamp() WHERE tournament_id = e;
  SET LOCAL session_replication_role = origin;
  v_step := 'resume begin';
  r := public.fn_begin_stage_resume(e, 2, resume, gen, lease, level);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the resume begin refused: %', r; END IF;
  -- The engine's Day 2 table insert (TournamentManagerBase.seatStageEntitlements),
  -- committed on its own while the event is BAGGED with an incomplete resume
  -- receipt. Reported, then (if refused) stood in by a fixture row so the
  -- settlement can still be proven.
  v_step := 'day two table (engine insert)';
  BEGIN
    INSERT INTO public.tables (club_id, tournament_id, name, game_type, game_variant, stakes, small_blind, big_blind, ante,
        min_buy_in, max_buy_in, max_players, current_players, status, action_time_seconds, big_blind_ante_enabled,
        all_in_or_fold, allow_rabbit_hunt)
    VALUES (c, e, 'Verify Funded Two Day - Day 2 Table 1', 'tournament', 'nlh', '400/800', 400, 800, 800, 0, 0, 9, 0, 'running', 15, false, false, true)
    RETURNING id INTO day2;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
    report := 'real engine insert accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    report := 'REAL ENGINE INSERT REFUSED: ' || v_msg || ' | ' || left(v_ctx, 300);
    day2_refused := v_msg;
    day2 := gen_random_uuid();
    FOREACH t IN ARRAY fixture_tables LOOP
      EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
    END LOOP;
    SET LOCAL session_replication_role = replica; -- fixture stand-in for the refused insert
    INSERT INTO public.tables (id, club_id, tournament_id, name, game_type, game_variant, stakes, small_blind, big_blind, ante,
        min_buy_in, max_buy_in, max_players, current_players, status, lifecycle, seat_game_scope)
    VALUES (day2, c, e, 'Verify Funded Two Day - Day 2 Table 1', 'tournament', 'nlh', '400/800', 400, 800, 800, 0, 0, 9, 0,
        'running', 'live', 'table:' || day2);
    SET LOCAL session_replication_role = origin;
    FOREACH t IN ARRAY fixture_tables LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
    END LOOP;
  END;
  RAISE NOTICE 'VERIFY STEP 5a day two table: %', report;
  v_step := 'seat entitlements';
  i := 0;
  FOR ent IN SELECT id FROM public.tournament_qualification_entitlements WHERE tournament_id = e ORDER BY id LOOP
    i := i + 1;
    r := public.fn_seat_stage_entitlement(e, resume, lease, ent.id, day2, i);
    IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED seat % refused: %', i, r; END IF;
  END LOOP;
  v_step := 'resume complete';
  r := public.fn_complete_stage_resume(e, resume, lease);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED the resume complete refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  SELECT jsonb_build_object('status', x.status, 'prize_pool', x.prize_pool, 'total_rake', x.total_rake,
      'guarantee', x.guaranteed_prize, 'finalized', x.prize_pool_finalized, 'payout', x.payout_structure,
      'club_chip_pool', (SELECT chip_pool FROM public.clubs WHERE id = c),
      'escrow', (SELECT to_jsonb(s) - 'tournament_id' FROM public.tournament_escrow s WHERE s.tournament_id = e),
      'felt', (SELECT sum(stack) FROM public.table_seats WHERE table_id = day2 AND left_at IS NULL),
      'ledger_rows', (SELECT count(*) FROM public.chip_ledger l WHERE l.tournament_id = e))
    INTO snap_resume FROM public.tournaments x WHERE x.id = e;
  IF (snap_resume - 'status' - 'felt') IS DISTINCT FROM (snap_launch - 'status' - 'felt') OR (snap_resume ->> 'felt')::numeric <> total THEN
    RAISE EXCEPTION 'VERIFY FAILED bag and resume changed money: launch %, resume %', snap_launch, snap_resume;
  END IF;
  RAISE NOTICE 'VERIFY STEP 5 bag and resume: % chips bagged and reseated; pool, rake, guarantee, escrow, treasury and ledger unchanged', total;

  -- ------------------------------ 6. Day 2 busts (hand results fixture, real door)
  winner := u[4];   -- a horse wins; humans and horses settle by the same door
  FOR k IN 1..5 LOOP
    i := bust_order[k];
    v_step := 'bust hand fixture ' || k;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; -- the previous bust's commit boundary
    PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
    FOREACH t IN ARRAY fixture_tables LOOP
      EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER aaa_ca_refuse_replica_money_write', t);
    END LOOP;
    SET LOCAL session_replication_role = replica; -- the hand the engine would have committed
    SELECT b.id, b.joined_at, b.stack INTO v_seat FROM public.table_seats b WHERE b.table_id = day2 AND b.user_id = u[i] AND b.left_at IS NULL;
    v_before := v_seat.stack;
    UPDATE public.table_seats s SET stack = s.stack + v_before
     WHERE s.table_id = day2 AND s.user_id = winner AND s.left_at IS NULL;
    UPDATE public.table_seats SET stack = 0 WHERE table_id = day2 AND user_id = u[i] AND left_at IS NULL;
    UPDATE public.tournament_players p SET chips = s.stack FROM public.table_seats s
     WHERE p.tournament_id = e AND s.table_id = day2 AND s.user_id = p.user_id AND s.left_at IS NULL;
    -- The hand's evidence, in the shape the engine's settlement writes it:
    -- the atomic commit (its settlement hand id and the written stacks), the
    -- successful settlement receipt, and the zero-stack knockout candidate.
    v_hand := gen_random_uuid();
    v_settle := gen_random_uuid();
    INSERT INTO public.hand_atomic_commits (table_id, hand_number, hand_id, payload_hash, stack_result)
    SELECT day2, 2000000000 + k, v_hand, repeat('e', 64),
           jsonb_build_object('success', true, 'hand_id', v_settle, 'table_id', day2::text, 'hand_number', (2000000000 + k)::text, 'written', jsonb_object_agg(s.user_id::text, s.stack))
      FROM public.table_seats s WHERE s.table_id = day2 AND s.left_at IS NULL;
    INSERT INTO public.settlement_idempotency_keys (table_id, hand_id, status, result, attempt_count, first_attempt_at, last_attempt_at, completed_at)
    SELECT day2, v_settle, 'succeeded',
           jsonb_build_object('table_id', day2::text, 'hand_number', (2000000000 + k)::text,
                              'written', jsonb_object_agg(s.user_id::text, s.stack)),
           1, clock_timestamp(), clock_timestamp(), clock_timestamp()
      FROM public.table_seats s WHERE s.table_id = day2 AND s.left_at IS NULL;
    INSERT INTO public.tournament_knockout_candidates (id, tournament_id, eliminated_user_id, table_id, seat_id, seat_joined_at,
        hand_id, hand_number, stack_before, stack_after, state, created_at)
    VALUES (gen_random_uuid(), e, u[i], day2, v_seat.id, v_seat.joined_at, v_hand, 2000000000 + k, v_before, 0, 'pending', clock_timestamp());
    UPDATE public.engine_tournament_leases SET heartbeat_at = clock_timestamp() WHERE tournament_id = e;
    SET LOCAL session_replication_role = origin;
    FOREACH t IN ARRAY fixture_tables LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', t);
    END LOOP;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
    v_step := 'elimination ' || k;
    r := public.fn_eliminate_tournament_player_atomic(e, u[i], 7 - k, 0, 0);
    IF COALESCE((r ->> 'ok')::boolean, (r ->> 'success')::boolean, true) IS NOT TRUE THEN
      RAISE EXCEPTION 'VERIFY FAILED elimination % refused: %', k, r;
    END IF;
  END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  RAISE NOTICE 'VERIFY STEP 6 busts: five eliminations through the real door';

  -- ------------------------------------------- 7. terminal settlement (real)
  v_step := 'terminal settlement';
  DECLARE v_fee text;
  BEGIN
    BEGIN
      v_fee := left(public.fn_accounting_tournament_fee_net_plan(e)::text, 400);
    EXCEPTION WHEN OTHERS THEN v_fee := 'refused ' || SQLSTATE || ' ' || SQLERRM;
    END;
    RAISE NOTICE 'VERIFY STEP 6a fee attribution: % | rake records % | fee sources % | fee batches % | history rows %', v_fee,
      (SELECT count(*) FROM public.rake_records rr WHERE rr.tournament_id = e AND rr.is_tournament),
      (SELECT count(*) FROM public.accounting_tournament_fee_sources fs WHERE fs.tournament_id = e),
      (SELECT count(*) FROM public.accounting_tournament_fee_batches fb JOIN public.rake_records rr ON rr.id = fb.rake_record_id WHERE rr.tournament_id = e),
      (SELECT count(*) FROM public.accounting_agreement_history h WHERE h.club_id = c);
    RAISE NOTICE 'VERIFY STEP 6b fee batches: %', (SELECT jsonb_agg(jsonb_build_object('status', fb.status, 'reason', fb.source_manifest->>'capture_reason')) FROM public.accounting_tournament_fee_batches fb WHERE fb.tournament_id = e);
  END;
  SELECT jsonb_object_agg(m.user_id, m.chip_balance) INTO w_before FROM public.club_members m WHERE m.club_id = c AND m.user_id = ANY (u);
  r := public.fn_complete_tournament_terminal(e, winner, 'places');
  IF COALESCE((r ->> 'ok')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED terminal refused: %', r; END IF;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM set_config(sk, '', true) FROM unnest(ARRAY['ca.ledger_tally','ca.ledger_tally_ver','ca.ledger_tally_checked','ca.guarantee_entry_period_ended','ca.tournament_rebuy_lane']) sk;
  SELECT jsonb_object_agg(m.user_id, m.chip_balance) INTO w_after FROM public.club_members m WHERE m.club_id = c AND m.user_id = ANY (u);
  RAISE NOTICE 'VERIFY STEP 7 terminal: % | status % | winner paid % | escrow % | obligations % | rake records % | ranks %',
    left(r::text, 300), (SELECT status FROM public.tournaments WHERE id = e),
    (w_after ->> winner::text)::numeric - (w_before ->> winner::text)::numeric,
    (SELECT to_jsonb(s) - 'tournament_id' FROM public.tournament_escrow s WHERE s.tournament_id = e),
    (SELECT jsonb_agg(to_jsonb(o) - 'tournament_id') FROM public.tournament_obligations o WHERE o.tournament_id = e),
    (SELECT count(*) FROM public.rake_records rr WHERE rr.tournament_id = e),
    (SELECT string_agg(p.position::text, ',' ORDER BY p.position) FROM public.tournament_players p WHERE p.tournament_id = e);

  -- -------------------------------- 8. the money, end to end (every figure)
  v_step := 'money check';
  SELECT jsonb_build_object(
      'status', x.status, 'prize_pool', x.prize_pool, 'total_rake', x.total_rake,
      'escrow', (SELECT to_jsonb(s) - 'tournament_id' FROM public.tournament_escrow s WHERE s.tournament_id = e),
      'treasury_open', treasury_open,
      'treasury_end', (SELECT chip_treasury FROM public.clubs WHERE id = c),
      'wallets_open', wallets_open,
      'wallets_end', (SELECT sum(chip_balance) FROM public.club_members WHERE club_id = c AND user_id = ANY (u)),
      'winner_paid', (w_after ->> winner::text)::numeric - (w_before ->> winner::text)::numeric,
      'others_paid', (SELECT sum((w_after ->> y::text)::numeric - (w_before ->> y::text)::numeric) FROM unnest(u) y WHERE y <> winner),
      'club_wallet', (SELECT jsonb_build_object('period_rake', period_rake_collected, 'lifetime_rake', lifetime_rake_collected) FROM public.club_wallets WHERE club_id = c),
      'ledger', (SELECT jsonb_object_agg(k2, v2) FROM (SELECT l.category || ':' || l.from_type || '>' || l.to_type AS k2, sum(l.amount) AS v2
                    FROM public.chip_ledger l WHERE l.tournament_id = e GROUP BY 1) q),
      'ranks', (SELECT jsonb_object_agg(p.user_id, p.position) FROM public.tournament_players p WHERE p.tournament_id = e))
    INTO snap_end FROM public.tournaments x WHERE x.id = e;
  RAISE NOTICE 'VERIFY STEP 8 money: %', snap_end;
  -- The payout: 100 percent of the 1,000 guaranteed pool to first place.
  IF (snap_end ->> 'winner_paid')::numeric IS DISTINCT FROM 1000.00 THEN
    problems := problems || format('the winner was paid %s, not 1000.00', snap_end ->> 'winner_paid');
  END IF;
  IF COALESCE((snap_end ->> 'others_paid')::numeric, 0) <> 0 THEN
    problems := problems || format('players other than the winner were paid %s', snap_end ->> 'others_paid');
  END IF;
  -- Players paid 600 in and the winner took 1,000 out; the treasury paid the
  -- 460 overlay; the 60 fee left escrow as the club's rake.
  IF (snap_end ->> 'wallets_end')::numeric IS DISTINCT FROM (snap_end ->> 'wallets_open')::numeric - 600 + 1000 THEN
    problems := problems || format('the six wallets went from %s to %s, not +400', snap_end ->> 'wallets_open', snap_end ->> 'wallets_end');
  END IF;
  IF (snap_end ->> 'treasury_end')::numeric IS DISTINCT FROM (snap_end ->> 'treasury_open')::numeric - 460 THEN
    problems := problems || format('the treasury went from %s to %s, not -460 (the overlay)', snap_end ->> 'treasury_open', snap_end ->> 'treasury_end');
  END IF;
  IF COALESCE((snap_end -> 'escrow' ->> 'prize_balance')::numeric, -1) <> 0
     OR COALESCE((snap_end -> 'escrow' ->> 'fee_balance')::numeric, -1) <> 0
     OR COALESCE((snap_end -> 'escrow' ->> 'bounty_balance')::numeric, -1) <> 0 THEN
    problems := problems || format('escrow is not empty after settlement: %s', snap_end -> 'escrow');
  END IF;
  IF (snap_end -> 'escrow' ->> 'prize_out')::numeric IS DISTINCT FROM 1000.00
     OR (snap_end -> 'escrow' ->> 'fee_out')::numeric IS DISTINCT FROM 60.00 THEN
    problems := problems || format('escrow paid out prize %s and fee %s, not 1000.00 and 60.00',
      snap_end -> 'escrow' ->> 'prize_out', snap_end -> 'escrow' ->> 'fee_out');
  END IF;
  IF (snap_end -> 'club_wallet' ->> 'lifetime_rake')::numeric IS DISTINCT FROM 60.00 THEN
    problems := problems || format('the club wallet booked %s of rake, not 60.00', snap_end -> 'club_wallet' ->> 'lifetime_rake');
  END IF;
  IF day2_refused IS NOT NULL THEN
    problems := problems || ('the engine''s Day 2 table insert was refused while BAGGED: ' || day2_refused);
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED at the money check: %', array_to_string(problems, '; ');
  END IF;

  RAISE EXCEPTION 'VERIFY PASSED funded create, six paid entries, launch, entry close with a 460 overlay, Day 1 bag, resume, Day 2 table, five busts and terminal settlement ran through production''s triggers: winner paid 1000.00, escrow empty, 60.00 rake booked, treasury -460.00, wallets +400.00';
 EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
  IF v_msg LIKE 'VERIFY %' THEN RAISE; END IF;
  RAISE EXCEPTION 'VERIFY ERROR at step %: % | %', v_step, v_msg, left(v_ctx, 1800);
 END;
END $verify$;
