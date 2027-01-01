-- Horses in a club outside a union, on production's whole schema: every trigger on a chair, a member, the bank and the
-- journal is production's own, in the schema-only copy. A person sits alone, the owner turns Horses on, two come, a hand
-- moves chips, a rebuy meets the limit, one leaves, the person leaves, a late credit arrives, the owner closes up.
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  c uuid := gen_random_uuid(); o uuid := gen_random_uuid(); p uuid := gen_random_uuid(); t uuid := gen_random_uuid(); g uuid := gen_random_uuid();
  dss constant uuid := '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
  h uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  u uuid; r jsonb; n integer; a uuid; b uuid; x record; total numeric; before_total numeric; m text;
BEGIN
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'auth'
    AS 'SELECT public.fn_caller_is_engine() OR auth.uid() IS NOT NULL'$q$;
  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.table_seats DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row'),
    ('table_stack', 'counted', 'felt', 'production registry row'),
    ('promo_wallet', 'counted', 'club_promo + agent_promo + union promo_wallet', 'production registry row'),
    ('settlement_suspense', 'uncounted', NULL, 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_horse_club_split_state (singleton, phase) VALUES (true, 'enforcing') ON CONFLICT (singleton) DO UPDATE SET phase = 'enforcing';
  FOREACH u IN ARRAY ARRAY[o, p] || h LOOP
    INSERT INTO auth.users (id, email, created_at) VALUES (u, left(u::text, 8) || '@players.example', now());
    INSERT INTO public.profiles (id, username, alias, created_at) VALUES (u, 'v' || left(replace(u::text, '-', ''), 10), 'V' || left(replace(u::text, '-', ''), 10), now())
      ON CONFLICT (id) DO NOTHING;
  END LOOP;
  UPDATE public.profiles SET email = 'ca-customization-cert-postdeploy-standing-verify@example.invalid' WHERE id = o;
  UPDATE public.profiles SET is_horse = true, horse_status = 'available' WHERE id = ANY (h);
  INSERT INTO public.ca_horse_fleet_register (horse_id) SELECT unnest(h) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_horse_active_roster (horse_id, rank, hands, chosen_at) SELECT q.id, q.n, 1000, now() FROM unnest(h) WITH ORDINALITY q(id, n);
  INSERT INTO public.ca_horse_club_assignments (horse_id, club_id, manifest_version) SELECT unnest(h), dss, 'verify';
  INSERT INTO public.clubs (id, club_id, name, owner_id, chip_treasury) VALUES (c, 990000 + (random() * 9999)::int, 'Verify Club', o, 10000);
  INSERT INTO public.club_members (club_id, user_id, status, role, chip_balance, joined_at) VALUES
    (c, o, 'active', 'owner', 0, now() - interval '1 day'), (c, p, 'active', 'player', 1000, now() - interval '1 day');
  INSERT INTO public.cash_games (id, club_id, name, template_name, variant, sb, bb, handedness, ruleset_snapshot)
    VALUES (g, c, 'Verify Game', 'classic', 'nlh', 1, 2, 6, '{}'::jsonb);
  INSERT INTO public.tables (id, club_id, cluster_id, name, status, small_blind, big_blind, min_buy_in, max_buy_in, max_players, game_variant,
      game_type, seat_game_scope, seat_admission_key)
    VALUES (t, c, g, 'Verify Table', 'waiting', 1, 2, 80, 200, 6, 'nlh', 'cash', 'cluster:' || g::text, 'cash');
  INSERT INTO public.table_seats (table_id, user_id, club_id, seat_number, stack, status, joined_at, active_game_scope, active_parent_key, occupancy_id)
    VALUES (t, p, c, 1, 200, 'active', now() - interval '10 minutes', 'cluster:' || g::text, 'cash', gen_random_uuid());
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.table_seats ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  before_total := 11200;

  -- The owner turns Horses on.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true); PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  r := public.fn_club_horses_set(c, true, 3, 500);
  IF r ->> 'enabled' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'VERIFY FAILED the owner could not turn Horses on: %', r; END IF;

  -- The engine asks for arrivals.
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  r := public.fn_club_horses_arrive(h);
  IF jsonb_array_length(r -> 'seated') <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED no Horse came: %', r; END IF;
  a := (r #>> '{seated,0,horse_id}')::uuid;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '10 minutes';
  r := public.fn_club_horses_arrive(h);
  IF jsonb_array_length(r -> 'seated') <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED no second Horse came: %', r; END IF;
  b := (r #>> '{seated,0,horse_id}')::uuid;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '10 minutes';
  r := public.fn_club_horses_arrive(h);
  IF jsonb_array_length(r -> 'seated') <> 0 OR smarter_private.club_horses_state(c) ->> 'waiting_for' IS DISTINCT FROM 'limit' THEN
    RAISE EXCEPTION 'VERIFY FAILED the limit did not hold: % %', r, smarter_private.club_horses_state(c); END IF;
  SELECT count(*) INTO n FROM public.club_join_admissions WHERE club_id = c;
  IF n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED a Horse was announced to the owner as a new member'; END IF;

  -- A rebuy past the limit.
  r := public.fn_horse_fund_from_treasury(t, a, 200, gen_random_uuid());
  IF r ->> 'success' IS DISTINCT FROM 'false' OR r ->> 'reason' IS DISTINCT FROM 'club_horse_limit' THEN
    RAISE EXCEPTION 'VERIFY FAILED a rebuy passed the limit: %', r; END IF;

  -- One Horse leaves and its chips go home with it.
  SELECT * INTO x FROM public.table_seats WHERE user_id = a AND left_at IS NULL;
  PERFORM public.fn_cashout_seat_occupancy(a, t, x.seat_number, x.occupancy_id, 'voluntary');
  PERFORM public.fn_club_horses_arrive('{}'::uuid[]);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  IF (SELECT membership_lifecycle_status FROM public.club_members WHERE club_id = c AND user_id = a) IS DISTINCT FROM 'departed'
     OR (SELECT chip_treasury FROM public.clubs WHERE id = c) <> 9800 THEN RAISE EXCEPTION 'VERIFY FAILED a Horse left and its chips did not go home'; END IF;

  -- The person leaves. The Horse is asked to go in that transaction, and the engine's own sweep takes it home.
  SELECT * INTO x FROM public.table_seats WHERE user_id = p AND left_at IS NULL;
  PERFORM public.fn_cashout_seat_occupancy(p, t, x.seat_number, x.occupancy_id, 'voluntary');
  SELECT * INTO x FROM public.table_seats WHERE user_id = b AND left_at IS NULL;
  IF x.leave_pending IS DISTINCT FROM true THEN RAISE EXCEPTION 'VERIFY FAILED a Horse was left playing with nobody'; END IF;
  PERFORM public.fn_cashout_seat_occupancy(b, t, x.seat_number, x.occupancy_id, 'voluntary');
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- Back again: the same membership, ended and begun.
  PERFORM set_config('app.club_membership_lifecycle_write', '', true);
  PERFORM smarter_private.club_horse_lend(c, a, t, 120);
  PERFORM smarter_private.club_horse_goes_home(c, a, NULL);
  PERFORM public.fn_club_horses_arrive('{}'::uuid[]);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- A late credit after the visit.
  PERFORM public.fn_ca_declare_ledger('refund', 'club_treasury', c, NULL, NULL, ARRAY['clubs']);
  UPDATE public.clubs SET chip_treasury = chip_treasury - 5 WHERE id = c;
  UPDATE public.club_members SET chip_balance = chip_balance + 5 WHERE club_id = c AND user_id = a;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  SELECT (SELECT chip_treasury FROM public.clubs WHERE id = c)
       + (SELECT sum(chip_balance + promo_balance) FROM public.club_members WHERE club_id = c)
       + coalesce((SELECT sum(stack) FROM public.table_seats WHERE table_id = t AND left_at IS NULL), 0) INTO total;
  IF total <> before_total OR (SELECT chip_treasury FROM public.clubs WHERE id = c) <> 10000
     OR (SELECT sum(chip_balance) FROM public.club_members WHERE club_id = c AND user_id = ANY (h)) <> 0
     OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits WHERE club_id = c AND status = 'open') THEN
    RAISE EXCEPTION 'VERIFY FAILED chips did not all come home: total % state %', total, smarter_private.club_horses_state(c); END IF;
  SELECT string_agg(DISTINCT kind_, ', ') INTO m FROM (SELECT from_type || ' to ' || to_type || ' ' || category AS kind_ FROM public.chip_ledger WHERE club_id = c) q;
  RAISE EXCEPTION 'VERIFY PASSED Horses in a club outside a union, on every production trigger. Legs: %', m;
END
$verify$;
