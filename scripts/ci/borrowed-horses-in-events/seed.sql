-- A club outside every union on production's own schema, after cancel-chain/base.sql: an owner, three players with
-- 1,000 chips each, 10,000 chips in the bank and eight Horses of the roster with nowhere to be. Then the questions every
-- case asks. Rows are written in replica mode; every chip after that moves through production's own functions.
\set ON_ERROR_STOP 1
SET session_replication_role = replica;
CREATE SCHEMA ev;
CREATE FUNCTION ev.p(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('e0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION ev.club() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'e0000000-0000-4000-8000-0000000000c1'::uuid $$;
INSERT INTO auth.users (id, email) SELECT ev.p(i), 'ev' || i || '@players.example' FROM generate_series(0, 18) i WHERE i < 4 OR i > 10;
INSERT INTO auth.sessions (id, user_id) SELECT ('e1000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, ev.p(i) FROM generate_series(0, 3) i;
INSERT INTO public.profiles (id, username, display_name, is_horse, horse_status, status)
  SELECT ev.p(i), 'evp' || i, 'Event Player ' || i, i > 10, CASE WHEN i > 10 THEN 'available' END, 'active' FROM generate_series(0, 18) i WHERE i < 4 OR i > 10;
INSERT INTO public.clubs (id, club_id, name, owner_id, chip_treasury, status, lifecycle_status, asset, spins_enabled)
  VALUES (ev.club(), 991777, 'River', ev.p(0), 10000, 'active', 'active', 'chips', true);
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  SELECT ev.club(), ev.p(i), CASE WHEN i = 0 THEN 'owner' ELSE 'player' END, 'active', CASE WHEN i = 0 THEN 0 ELSE 1000 END, now() - interval '2 days' FROM generate_series(0, 3) i;
INSERT INTO public.accounting_agreement_history (entity_type, entity_key, club_id, union_id, subject_user_id, event_type, observed_at, transaction_id, after_terms)
  SELECT 'club_members', m.club_id || ':' || m.user_id, m.club_id, NULL, m.user_id, 'baseline', now() - interval '1 day', 1, to_jsonb(m) FROM public.club_members m WHERE m.club_id = ev.club();
INSERT INTO public.club_wallets (club_id) VALUES (ev.club());
INSERT INTO public.spin_bonus_pools (club_id, balance, total_deposited, total_drawn, spin_count, bonus_count, seeded_amount, ceiling_amount, highest_stake, surplus_returned, is_active, owner_kind, offered_max_stake, seed_returned_amount, required_seed_at_activation)
  VALUES (ev.club(), 5000, 5000, 0, 0, 0, 0, 1000000, 10, 0, true, 'club', 100, 0, 0);
INSERT INTO public.ca_horse_active_roster (horse_id, rank, hands, chosen_at) SELECT ev.p(i), i, 1, now() FROM generate_series(11, 18) i;
INSERT INTO public.ca_horse_fleet_register (horse_id) SELECT ev.p(i) FROM generate_series(11, 18) i;
DELETE FROM public.ca_horse_club_split_state;
INSERT INTO public.ca_horse_club_split_state (singleton, phase) VALUES (true, 'enforcing');
INSERT INTO public.ca_horse_club_assignments (horse_id, club_id, manifest_version) SELECT ev.p(i), '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', 'proof' FROM generate_series(11, 18) i;
INSERT INTO smarter_private.club_horse_stage (stage, moved_by) VALUES ('every_club', 'the proof') ON CONFLICT (singleton) DO UPDATE SET stage = 'every_club';
UPDATE smarter_private.club_horse_stage SET events_stage = 'every_club';
SET session_replication_role = origin;

CREATE FUNCTION ev.engine() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false), set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false); $$;
CREATE FUNCTION ev.as(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', ev.p(n), 'role', 'authenticated', 'session_id', 'e1000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::text, false),
         set_config('request.jwt.claim.sub', ev.p(n)::text, false), set_config('request.jwt.claim.role', 'authenticated', false); $$;
CREATE FUNCTION ev.is(what text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
  BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'CASE FAILED: % is %, expected %', what, got, want; END IF; END $$;
-- The owner turns Horses on, and events.
CREATE FUNCTION ev.on(horses integer, chips numeric) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN PERFORM ev.as(0);
    a := public.fn_club_horses_set(ev.club(), true, horses, chips); IF a ->> 'success' <> 'true' THEN RAISE EXCEPTION 'on: %', a; END IF;
    a := public.fn_club_horses_set_events(ev.club(), true); IF a ->> 'events_enabled' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'events on: %', a; END IF;
    PERFORM ev.engine(); END $$;
CREATE FUNCTION ev.state() RETURNS jsonb LANGUAGE sql AS $$ SELECT smarter_private.club_horses_state(ev.club()) $$;
-- What the club's own form sends.
CREATE FUNCTION ev.event(type text, seats integer, minimum integer DEFAULT NULL, starts interval DEFAULT '30 minutes', more jsonb DEFAULT '{}') RETURNS uuid LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN PERFORM ev.as(0);
    a := public.fn_create_tournament(ev.club(), jsonb_build_object('name', 'River ' || type || ' ' || gen_random_uuid(), 'type', type, 'gameVariant', 'NLH', 'buyIn', 100,
      'startingStack', 1000, 'maxPlayers', seats, 'minPlayers', coalesce(minimum, seats), 'tableSize', least(coalesce(seats, 9), 9), 'startTime', (now() + starts)::text,
      'blindStructure', '[{"level":1,"smallBlind":10,"bigBlind":20,"ante":0,"durationMinutes":8}]'::jsonb,
      'payoutStructure', CASE WHEN seats > 2 AND type = 'sng' THEN '[{"place":1,"percentage":65},{"place":2,"percentage":35}]' ELSE '[{"place":1,"percentage":100}]' END::jsonb,
      'lateRegistrationLevels', 0, 'payoutPercent', CASE WHEN type = 'sng' THEN 34 ELSE 15 END) || CASE WHEN type = 'spin' THEN '{"spinType":"standard"}'::jsonb ELSE '{}' END || more);
    IF a ->> 'tournament_id' IS NULL THEN RAISE EXCEPTION 'event: %', a; END IF;
    PERFORM ev.engine(); RETURN (a ->> 'tournament_id')::uuid; END $$;
CREATE FUNCTION ev.seat_first(t uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT public.fn_ca_tournament_recorded_seat_first(t, false) $$;
-- A person enters by the door for that event.
CREATE FUNCTION ev.enter(n integer, t uuid) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE a jsonb; v_seat integer; v_table uuid := (SELECT id FROM public.tables WHERE tournament_id = t LIMIT 1); BEGIN PERFORM ev.as(n);
    IF ev.seat_first(t) THEN
      SELECT g INTO v_seat FROM generate_series(1, 3) g WHERE NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.table_id = v_table AND s.seat_number = g AND s.left_at IS NULL) LIMIT 1;
      a := public.fn_take_seat_and_buy_in(v_table, v_seat);
    ELSE a := public.fn_register_for_tournament(t); END IF;
    IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'player % could not enter: %', n, a; END IF;
    PERFORM ev.engine(); END $$;
CREATE FUNCTION ev.leave(n integer, t uuid) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN PERFORM ev.as(n); a := public.fn_unregister_from_tournament(t, gen_random_uuid());
    IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'player % could not leave: %', n, a; END IF; PERFORM ev.engine(); END $$;
-- Five minutes pass for whoever just entered: the entry, its charge and its ledger leg together, because the fee
-- book pairs them by time.
CREATE FUNCTION ev.wait() RETURNS void LANGUAGE plpgsql AS $$
  BEGIN PERFORM set_config('session_replication_role', 'replica', true);
    UPDATE public.rake_records r SET created_at = r.created_at - interval '5 minutes' FROM public.tournament_players p
     WHERE r.tournament_id = p.tournament_id AND r.metadata ->> 'registration_id' = p.id::text AND p.registered_at > now() - interval '4 minutes' AND p.user_id <= ev.p(3);
    UPDATE public.accounting_tournament_fee_batches b SET source_fingerprint = public.fn_accounting_tournament_fee_fingerprint(r) FROM public.rake_records r WHERE r.id = b.rake_record_id;
    UPDATE public.chip_ledger l SET created_at = l.created_at - interval '5 minutes' FROM public.tournament_refund_entitlements e, public.tournament_players p
     WHERE l.id = e.source_ledger_id AND p.tournament_id = e.tournament_id AND p.user_id = e.user_id AND p.registered_at = e.created_at AND p.registered_at > now() - interval '4 minutes' AND p.user_id <= ev.p(3);
    UPDATE public.tournament_refund_entitlements e SET created_at = e.created_at - interval '5 minutes' FROM public.tournament_players p
     WHERE p.tournament_id = e.tournament_id AND p.user_id = e.user_id AND p.registered_at = e.created_at AND p.registered_at > now() - interval '4 minutes' AND p.user_id <= ev.p(3);
    UPDATE public.tournament_players p SET registered_at = p.registered_at - interval '5 minutes' WHERE p.registered_at > now() - interval '4 minutes' AND p.user_id <= ev.p(3);
    PERFORM set_config('session_replication_role', 'origin', true); END $$;
-- The engine asks, a minute after it last did.
CREATE FUNCTION ev.ask() RETURNS jsonb LANGUAGE plpgsql AS $$
  BEGIN PERFORM ev.engine(); PERFORM ev.wait(); UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '1 minute' WHERE true;
    RETURN public.fn_club_horses_arrive_at_events(NULL); END $$;
-- So many looks, each its own transaction as the engine's are. None may be refused.
CREATE PROCEDURE ev.looks(times integer) LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN FOR i IN 1 .. times LOOP a := ev.ask(); COMMIT;
    IF jsonb_array_length(a -> 'refused') > 0 THEN RAISE EXCEPTION 'refused: %', a; END IF; END LOOP; END $$;
CREATE FUNCTION ev.horses(t uuid) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.tournament_players p JOIN public.profiles f ON f.id = p.user_id WHERE p.tournament_id = t AND f.is_horse AND p.status IN ('registered', 'playing') $$;
CREATE FUNCTION ev.expected() RETURNS integer LANGUAGE sql AS $$ SELECT count(*)::integer FROM smarter_private.club_horse_visits WHERE status = 'open' AND lent = 0 $$;
CREATE FUNCTION ev.bank() RETURNS numeric LANGUAGE sql AS $$ SELECT chip_treasury FROM public.clubs WHERE id = ev.club() $$;
CREATE FUNCTION ev.held() RETURNS numeric LANGUAGE sql AS $$ SELECT coalesce(sum(m.chip_balance + m.promo_balance), 0) FROM public.club_members m JOIN public.profiles f ON f.id = m.user_id WHERE m.club_id = ev.club() AND f.is_horse $$;
-- Every chip of the club, wherever it stands: bank, wallets, events, Spins reserve.
CREATE FUNCTION ev.chips() RETURNS numeric LANGUAGE sql AS $$
  SELECT (SELECT chip_treasury + promo_balance FROM public.clubs WHERE id = ev.club())
       + (SELECT sum(chip_balance + promo_balance) FROM public.club_members WHERE club_id = ev.club())
       + (SELECT coalesce(sum(e.prize_balance + e.bounty_balance + e.fee_balance), 0) FROM public.tournament_escrow e)
       + (SELECT balance FROM public.spin_bonus_pools WHERE club_id = ev.club()) $$;
-- The bank and every Horse's wallet are what the journal says, counted from the 10,000 the bank began with.
CREATE FUNCTION ev.books() RETURNS void LANGUAGE plpgsql AS $$
  DECLARE r record; BEGIN FOR r IN WITH legs AS (
      SELECT to_type k, to_entity_id w, club_id c, amount d FROM public.chip_ledger UNION ALL SELECT from_type, from_entity_id, club_id, -amount FROM public.chip_ledger)
    SELECT 'the bank' AS who, ev.bank() AS held, 10000 + coalesce((SELECT sum(d) FROM legs WHERE k = 'club_treasury' AND w = ev.club()), 0) AS said
    UNION ALL SELECT m.user_id::text, m.chip_balance, coalesce((SELECT sum(d) FROM legs WHERE k = 'player_wallet' AND w = m.user_id AND c = m.club_id), 0)
      FROM public.club_members m JOIN public.profiles f ON f.id = m.user_id AND f.is_horse WHERE m.club_id = ev.club()
  LOOP IF r.held IS DISTINCT FROM r.said THEN RAISE EXCEPTION 'CASE FAILED: % holds % and its journal says %', r.who, r.held, r.said; END IF; END LOOP;
  IF EXISTS (SELECT 1 FROM public.financial_alerts WHERE severity <> 'info') THEN RAISE EXCEPTION 'CASE FAILED: an alert was raised: %', (SELECT jsonb_agg(to_jsonb(a)) FROM public.financial_alerts a); END IF; END $$;
-- Nothing of a Horse is left in the club and nobody is out.
CREATE FUNCTION ev.all_home() RETURNS void LANGUAGE plpgsql AS $$
  BEGIN PERFORM ev.ask();
    PERFORM ev.is('chips in Horse wallets', ev.held(), 0::numeric);
    PERFORM ev.is('open visits', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open'), 0::bigint);
    PERFORM ev.is('Horses still members', (SELECT count(*) FROM public.club_members m JOIN public.profiles f ON f.id = m.user_id WHERE m.club_id = ev.club() AND f.is_horse AND m.membership_lifecycle_status = 'active'), 0::bigint);
    PERFORM ev.books(); END $$;
-- The engine's launch of a full or ready event, through its own doors and in its own transactions.
CREATE PROCEDURE ev.launch(t uuid) LANGUAGE plpgsql AS $$
  DECLARE a jsonb; v_launch uuid := gen_random_uuid(); v_lease uuid := gen_random_uuid(); BEGIN PERFORM ev.engine();
    PERFORM public.claim_tournament_lease_v2(t, 'proof-engine', 'proof', v_lease, 30);
    a := public.fn_begin_tournament_launch_atomic(t, v_launch, now(), v_lease, public.fn_ca_tournament_recorded_format(t));
    IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'begin: %', a; END IF;
    COMMIT;
    PERFORM ev.seat_field(t);
    COMMIT;
    IF (SELECT format_contract FROM public.tournaments WHERE id = t) = 'spin-v1' THEN
      a := public.fn_spin_draw_and_settle_atomic(t, v_launch, v_lease, ev.spin_rules((SELECT buy_in_amount FROM public.tournaments WHERE id = t)));
      IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'draw: %', a; END IF;
    END IF;
    a := public.fn_complete_tournament_launch_atomic(t, v_launch, v_lease, public.fn_ca_tournament_recorded_format(t));
    IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'complete: %', a; END IF; COMMIT; END $$;
CREATE FUNCTION ev.seat_field(t uuid) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE r record; a jsonb; v_table uuid := (SELECT id FROM public.tables WHERE tournament_id = t LIMIT 1); BEGIN
    IF v_table IS NULL THEN
      INSERT INTO public.tables (club_id, tournament_id, name, game_type, game_variant, stakes, small_blind, big_blind, ante, min_buy_in, max_buy_in, max_players, current_players, status)
        SELECT club_id, id, name || ' - Table 1', 'tournament', 'nlh', '10/20', 10, 20, 0, 0, 0, 9, 0, 'running' FROM public.tournaments WHERE id = t RETURNING id INTO v_table;
    END IF;
    FOR r IN SELECT p.user_id, row_number() OVER (ORDER BY p.registered_at, p.id)::integer AS n FROM public.tournament_players p WHERE p.tournament_id = t AND p.status = 'registered' LOOP
      a := public.fn_assign_tournament_player_seat_atomic(t, r.user_id, v_table, r.n);
      IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'seat: %', a; END IF;
    END LOOP; END $$;
CREATE FUNCTION ev.spin_rules(buy numeric) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('version', 1, 'buy_in', buy, 'seats', 3, 'rake_rate', public.fn_spin_rake_rate(buy), 'starting_chips', 1000, 'tiers',
  jsonb_agg(jsonb_build_object('multiplier', m, 'freq', f, 'reserveThresholdX', 0, 'payout_structure', '[{"place":1,"percentage":100}]'::jsonb,
   'blind_structure', (SELECT jsonb_agg(jsonb_build_object('level', i, 'smallBlind', i*10, 'bigBlind', i*20, 'ante', 0, 'duration', 180) || CASE WHEN i = 12 THEN '{"spinContinuation":{"version":1,"anchorLevel":12,"anchorBigBlind":240,"growth":1.4,"roundBigTo":10}}'::jsonb ELSE '{}' END ORDER BY i) FROM generate_series(1, 12) i)) ORDER BY m))
  FROM (VALUES (2, 181), (10, 19)) t(m, f) $$;
-- The hands are not played: the winner holds every chip and the others are out in the order given, last place first. The
-- results are written the way the engine writes them, so every trigger that pays at a bust runs.
CREATE FUNCTION ev.play(t uuid, winner uuid, out_first uuid[]) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE v_field integer := (SELECT count(*) FROM public.tournament_players WHERE tournament_id = t); i integer; a jsonb; BEGIN PERFORM ev.engine();
    PERFORM set_config('session_replication_role', 'replica', true);
    UPDATE public.tournament_players SET chips = CASE WHEN user_id = winner THEN 1000 * v_field ELSE 0 END WHERE tournament_id = t;
    UPDATE public.table_seats SET stack = CASE WHEN user_id = winner THEN 1000 * v_field ELSE 0 END WHERE left_at IS NULL AND table_id IN (SELECT id FROM public.tables WHERE tournament_id = t);
    PERFORM set_config('session_replication_role', 'origin', true);
    FOR i IN 1 .. array_length(out_first, 1) LOOP
      UPDATE public.tournament_players SET status = 'eliminated', eliminated_at = now(),
        position = (SELECT count(*) FROM public.tournament_players p WHERE p.tournament_id = t AND p.status = 'playing') WHERE tournament_id = t AND user_id = out_first[i];
      UPDATE public.table_seats SET left_at = now(), status = 'left' WHERE left_at IS NULL AND user_id = out_first[i] AND table_id IN (SELECT id FROM public.tables WHERE tournament_id = t);
    END LOOP; END $$;
CREATE FUNCTION ev.finish(t uuid, winner uuid) RETURNS void LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN PERFORM ev.engine();
    a := public.fn_claim_tournament_finish(t, winner, 'proof'); IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'claim: %', a; END IF;
    a := public.fn_complete_tournament_terminal(t, winner, 'places'); IF a ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'pay: %', a; END IF; END $$;
-- Time passes until the event is this far away.
CREATE FUNCTION ev.starts(t uuid, away interval) RETURNS void LANGUAGE plpgsql AS $$
  BEGIN PERFORM set_config('session_replication_role', 'replica', true); UPDATE public.tournaments SET start_time = now() + away WHERE id = t;
    PERFORM set_config('session_replication_role', 'origin', true); END $$;
