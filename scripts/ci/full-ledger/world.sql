-- A FULL-SIZE WORLD FOR THE PATHS A PLAYER WAITS ON (2026-12-26).
-- Loaded by measure.py into a THROWAWAY copy of production's schema, which arrives with no rows.
-- Every row here is invented: no name, chip or hand of a real player is copied.
-- The shape is production's: a busy member has about 4,000 ledger rows, a Horse has 45 past promos,
-- the ledger is mostly jackpot and rake lines, and every index is the one the schema came with.
-- Rows are written with triggers off, so a rule that guards how a game is CREATED does not matter here.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
SET search_path = public, extensions;
SET synchronous_commit = off;
SET maintenance_work_mem = '256MB';
SELECT setseed(0.42) \g /dev/null

CREATE SCHEMA fullsize;
-- One readable name, one id. The club is one that Horses may play in (fn_ca_house_board_allows_automation).
CREATE FUNCTION fullsize.id(t text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE t WHEN 'club' THEN 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid ELSE md5('fullsize:' || t)::uuid END $$;
CREATE FUNCTION fullsize.u(g integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('fullsize:u' || g)::uuid $$;

-- u0 owner, u1 agent, u2 to u100 people, u101 to u1100 Horses, u1101 to u1200 people.
-- busy: the members the measured paths are about, and enough others like them.
CREATE TABLE fullsize.member AS
  SELECT g, fullsize.u(g) AS id, g BETWEEN 101 AND 1100 AS horse,
         g BETWEEN 10 AND 20 OR g BETWEEN 101 AND 124 AS busy
    FROM generate_series(0, 1200) g;

-- Triggers that fire even with triggers off refuse a bulk load of money tables. This is a copy.
CREATE TABLE fullsize.always_trigger AS
  SELECT tgrelid::regclass::text AS rel, tgname FROM pg_trigger WHERE tgenabled = 'A' AND NOT tgisinternal;
CREATE PROCEDURE fullsize.bulk(p_on boolean) LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM fullsize.always_trigger LOOP
    EXECUTE format('ALTER TABLE %s %s TRIGGER %I', r.rel, CASE WHEN p_on THEN 'DISABLE' ELSE 'ENABLE ALWAYS' END, r.tgname);
  END LOOP;
  PERFORM set_config('session_replication_role', CASE WHEN p_on THEN 'replica' ELSE 'origin' END, false);
END $$;
CALL fullsize.bulk(true);

-- SETTINGS. Every one-row policy table takes its own defaults; the rest are named.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS t FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
     WHERE i.indisprimary AND i.indnkeyatts = 1 AND a.atttypid = 'boolean'::regtype
       AND c.relnamespace IN ('public'::regnamespace, 'smarter_private'::regnamespace)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute n WHERE n.attrelid = c.oid AND n.attnum > 0
                         AND NOT n.attisdropped AND n.attnotnull AND NOT n.atthasdef)
  LOOP
    BEGIN
      EXECUTE format('INSERT INTO %s DEFAULT VALUES ON CONFLICT DO NOTHING', r.t);
    EXCEPTION WHEN check_violation THEN NULL; -- its defaults are not a valid row; a path that needs it says so
    END;
  END LOOP;
END $$;
INSERT INTO ca_mtt_admission_contract (abi) VALUES ('unlimited-mtt-v2');
INSERT INTO ca_tournament_start_hold (operation_id, blocked, reason) VALUES (gen_random_uuid(), false, 'full size world');
INSERT INTO ca_emergency_stops (path) VALUES ('tournament_registration'), ('positive_issuance'), ('cashout') ON CONFLICT DO NOTHING;
INSERT INTO accounting_tournament_fee_cutover (starts_at) VALUES (now() - interval '90 days') ON CONFLICT DO NOTHING;
INSERT INTO ca_chip_store_coverage (store, treatment, counted_by, notes)
  SELECT s, 'counted', 'full size world', 'invented'
    FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') m, unnest(m) s
   WHERE c.conname = 'chip_ledger_from_type_check'
  ON CONFLICT DO NOTHING;
UPDATE ca_promo_play_through_settings SET enforced_from = now() - interval '60 days';
-- The daily window is moved away from now, so the answer does not depend on when CI runs.
UPDATE smarter_private.daily_window_policy p SET
    spin_sng_stop = d.at, last_hand = d.at + interval '1 minute', window_start = d.at + interval '2 minutes',
    window_end = d.at + interval '3 minutes', first_tournament_start = d.at + interval '3 minutes',
    monday_reopen_limit = d.at + interval '4 minutes', last_tournament_start = d.at + interval '10 minutes'
  FROM (SELECT CASE WHEN (now() AT TIME ZONE 'America/Chicago')::time < '12:00' THEN time '20:00' ELSE time '02:00' END AS at) d;

-- PEOPLE, HORSES AND THEIR CLUB.
-- 2d1cd6c3...: the actor fn_club_members_ledger_writer names when no browser is signed in.
INSERT INTO auth.users (id, email, created_at)
  SELECT id, 'u' || g || '@example.invalid', now() - interval '60 days' FROM fullsize.member
  UNION ALL SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system@example.invalid', now() - interval '60 days';
INSERT INTO auth.sessions (id, user_id, created_at) SELECT fullsize.id('session' || g), id, now() FROM fullsize.member WHERE g <= 100;
INSERT INTO profiles (id, username, is_horse, created_at)
  SELECT id, 'player' || g, horse, now() - interval '60 days' FROM fullsize.member
  UNION ALL SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system', false, now() - interval '60 days';
INSERT INTO clubs (id, name, owner_id, created_at) VALUES (fullsize.id('club'), 'Full Size Club', fullsize.u(0), now() - interval '90 days');
INSERT INTO club_members (club_id, user_id, role, status, chip_balance, joined_at, created_at)
  SELECT fullsize.id('club'), id, CASE g WHEN 0 THEN 'owner' WHEN 1 THEN 'agent' ELSE 'player' END, 'active',
         5000, now() - interval '60 days', now() - interval '60 days' FROM fullsize.member;

-- THE LEDGER. 4,000 rows for a busy member, 100 for a Horse who is not, and the jackpot and rake lines
-- that are three quarters of production's. Written in no order, as years of play leave it on disk.
INSERT INTO chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, tournament_id, created_at)
  SELECT fullsize.id('club'),
         CASE WHEN k.k < 6 THEN 'player_wallet' WHEN k.k < 9 THEN 'table_stack' ELSE 'prize_liability' END,
         CASE WHEN k.k < 6 THEN m.id ELSE gen_random_uuid() END,
         CASE WHEN k.k < 4 THEN 'table_stack' WHEN k.k < 6 THEN 'prize_liability' ELSE 'player_wallet' END,
         CASE WHEN k.k < 6 THEN gen_random_uuid() ELSE m.id END,
         1 + n % 50,
         CASE WHEN k.k < 4 THEN 'buyin' WHEN k.k < 6 THEN 'tournament_buyin' WHEN k.k < 9 THEN 'table_cashout' ELSE 'tournament_prize' END,
         CASE WHEN k.k IN (4, 5, 9) THEN gen_random_uuid() END,
         now() - interval '1 hour' - random() * interval '50 days'
    FROM fullsize.member m
    CROSS JOIN LATERAL generate_series(1, CASE WHEN m.busy THEN 4000 WHEN m.horse THEN 100 ELSE 20 END) n
    CROSS JOIN LATERAL (SELECT n % 10 AS k) k
   ORDER BY random();
INSERT INTO chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, to_label, amount, category, created_at)
  SELECT fullsize.id('club'), 'table_stack', gen_random_uuid(),
         CASE WHEN n % 3 < 2 THEN 'bbj_pool' ELSE 'club_treasury' END, fullsize.id('pool' || n % 5),
         CASE WHEN n % 3 < 2 THEN 'bbj_pools.main_balance' END, 1,
         CASE WHEN n % 3 < 2 THEN 'bbj_contribution' ELSE 'rake' END, now() - random() * interval '50 days'
    FROM generate_series(1, 120000) n;
-- What a member really bought: two purchases each, long ago.
INSERT INTO chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
  SELECT fullsize.id('club'), 'agent_wallet', fullsize.u(1), 'player_wallet', id, 40, 'agent_send', now() - n * interval '25 days'
    FROM fullsize.member, generate_series(1, 2) n;

-- HANDS AND THE FEES THEY PAID.
CREATE TABLE fullsize.fee AS
  SELECT gen_random_uuid() AS hand, m.id AS player, now() - interval '1 hour' - random() * interval '20 days' AS at
    FROM fullsize.member m CROSS JOIN LATERAL generate_series(1, CASE WHEN m.busy THEN 1500 WHEN m.horse THEN 30 ELSE 2 END) n
   ORDER BY random();
INSERT INTO rake_attributions (hand_id, player_id, club_id, rake_amount, weighted_rake_credit, created_at)
  -- The four payoff accounts have 45 spent credits of 40 plus one open 25.
  -- 1,500 fees of 5 cover their cumulative 7,300 requirement. Keep the same
  -- hands, dates, clocks and histories for both sides of the comparison.
  SELECT hand, player, fullsize.id('club'), fee, fee, at
    FROM fullsize.fee
    CROSS JOIN LATERAL (SELECT CASE WHEN player IN (fullsize.u(101), fullsize.u(102), fullsize.u(103), fullsize.u(104))
                                    THEN 5 ELSE 2 END AS fee) credit;
INSERT INTO ca_promo_cash_hand_clocks (hand_id, table_id, hand_number, accepted_at)
  SELECT hand, fullsize.id('cash'), 1000 + row_number() OVER (), at FROM fullsize.fee;

-- PROMOS. 45 past ones for every Horse; an open one for 300 Horses and for the people who sit down.
-- u101 to u104 have already paid the fees on theirs: the next chip they spend closes it.
CREATE TABLE fullsize.promo AS
  SELECT fullsize.id('promo' || g || '-' || n) AS id, m.id AS player, n = 0 AS open,
         CASE WHEN n = 0 AND g BETWEEN 101 AND 104 THEN 25 WHEN n = 0 THEN 1000 ELSE 40 END AS amount,
         CASE WHEN n = 0 THEN now() - interval '3 days' ELSE now() - (25 + n) * interval '1 day' END AS at
    FROM fullsize.member m
    CROSS JOIN LATERAL generate_series(CASE WHEN g BETWEEN 101 AND 400 OR g BETWEEN 10 AND 15 THEN 0 ELSE 1 END,
                                       CASE WHEN horse THEN 45 ELSE 1 END) n;
-- An open promo has no expiry date (ca_promo_open_grants_never_expire); closed ones kept theirs, as on production.
INSERT INTO ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    cycle_started_at, granted_at, expires_at, closed_at, close_reason, created_at)
  SELECT id, fullsize.id('club'), player, amount, CASE WHEN open THEN amount ELSE 0 END, 4, 'club_promo', 'fullsize:' || id,
         at, at, CASE WHEN NOT open THEN at + interval '30 days' END, CASE WHEN NOT open THEN at + interval '12 hours' END, CASE WHEN NOT open THEN 'spent' END, at
    FROM fullsize.promo ORDER BY random();
INSERT INTO ca_promo_principal_custody (grant_id, kind, entity_id, amount)
  SELECT id, 'player_wallet', player, CASE WHEN open THEN amount ELSE 0 END FROM fullsize.promo;
-- One promo in eleven ever won anything (production: 9,193 of 99,001), and some of those winnings are still held.
INSERT INTO ca_promo_profit_custody (grant_id, club_id, user_id, kind, entity_id, amount)
  SELECT p.id, fullsize.id('club'), player, 'player_wallet', player, CASE WHEN m.g > 124 AND hashtext(p.id::text) % 2 = 0 THEN 5 ELSE 0 END
    FROM fullsize.promo p JOIN fullsize.member m ON m.id = p.player WHERE hashtext(p.id::text) % 11 = 0;
INSERT INTO ca_promo_profit_gates (grant_id) SELECT id FROM fullsize.promo;
INSERT INTO ca_promo_profit_fee_phases (grant_id, source_kind, source_id, activated_at) SELECT id, 'gift', id, at FROM fullsize.promo;

-- TOURNAMENTS: 1,500 finished ones with 40 entries each, one taking entries, one in its add-on
-- break, one still selling rebuys; and one cash game.
CREATE TABLE fullsize.event AS
  SELECT 'past' || n AS k, fullsize.id('past' || n) AS id, 'COMPLETED' AS status, 9 AS level, now() - (n % 50 + 1) * interval '1 day' AS starts FROM generate_series(1, 1500) n
  UNION ALL VALUES ('mtt', fullsize.id('mtt'), 'REGISTERING', 0, now() + interval '30 minutes'),
                   ('addon', fullsize.id('addon'), 'RUNNING', 6, now() - interval '65 minutes'),
                   ('rebuy', fullsize.id('rebuy'), 'RUNNING', 3, now() - interval '30 minutes');
INSERT INTO tournaments (id, name, format_contract, buy_in_amount, buy_in_fee, start_time, started_at, ended_at, ban_chat, club_id, status,
    starting_chips, is_rebuy, add_on_available, rebuy_cost, rebuy_chips, rebuy_levels, late_reg_levels, late_reg_mins, addon_cost, addon_chips,
    max_rebuys, table_size, tournament_type, guaranteed_prize, blind_structure, current_level, level_started_at,
    addon_period_triggered, addon_period_started_at, addon_period_ends_at, prize_pool, total_rake, current_players)
  SELECT id, 'Full Size ' || k, 'mtt-v2', 10, 1, starts, CASE WHEN level > 0 THEN starts END,
         CASE WHEN status = 'COMPLETED' THEN starts + interval '3 hours' END, false, fullsize.id('club'), status,
         10000, true, true, 10, 10000, 6, 6, 60, 10, 10000, 5, 9, 'MTT', 0,
         (SELECT jsonb_agg(jsonb_build_object('level', l, 'smallBlind', 25 * l, 'bigBlind', 50 * l, 'ante', 0, 'durationMinutes', 10, 'duration', 10))
            FROM generate_series(1, 20) l)::text, level, now(),
         k = 'addon', CASE WHEN k = 'addon' THEN now() END, CASE WHEN k = 'addon' THEN now() + interval '6 hours' END,
         CASE WHEN level > 0 THEN 1800 ELSE 0 END, CASE WHEN level > 0 THEN 180 ELSE 0 END, CASE WHEN level > 0 THEN 180 ELSE 0 END
    FROM fullsize.event;
-- Seat n of an event holds Horse 100 + n.
CREATE TABLE fullsize.chair AS
  SELECT k, e.id AS event, (n - 1) / 9 + 1 AS tbl, (n - 1) % 9 + 1 AS seat, fullsize.u(100 + n) AS player, 100 + n AS g
    FROM fullsize.event e, generate_series(1, 180) n WHERE status = 'RUNNING';
INSERT INTO tables (id, tournament_id, name, club_id, game_type, game_variant, big_blind, small_blind, max_players, status, created_by,
    lifecycle, current_players, seat_game_scope, seat_admission_key)
  SELECT fullsize.id(k || tbl), event, 'Full Size ' || k || tbl, fullsize.id('club'), 'tournament', 'nlh', 100, 50, 9, 'running',
         fullsize.u(0), 'live', 9, 'table:' || fullsize.id(k || tbl), 'tournament:' || event FROM fullsize.chair GROUP BY k, event, tbl;
INSERT INTO tournament_players (id, tournament_id, user_id, username, club_id, status, chips, table_id, seat_number, registered_at)
  SELECT fullsize.id(k || 'entry' || g), event, player, 'player' || g, fullsize.id('club'), 'playing', 10000, fullsize.id(k || tbl), seat, now() - interval '2 hours'
    FROM fullsize.chair;
INSERT INTO tournament_players (tournament_id, user_id, username, club_id, status, chips, position, registered_at, eliminated_at)
  SELECT e.id, p.player, 'player', fullsize.id('club'), 'eliminated', 0, p.n, e.starts - interval '1 hour', e.starts + interval '1 hour'
    FROM fullsize.event e
    CROSS JOIN LATERAL (SELECT n, fullsize.u(100 + CASE WHEN n <= 12 THEN 1 + (n * 2 + hashtext(e.k) & 1) ELSE 25 + (n * 24 + (hashtext(e.k) & 1023)) % 976 END) AS player
                          FROM generate_series(1, 40) n) p
   WHERE e.status = 'COMPLETED' ORDER BY random() ON CONFLICT DO NOTHING;
-- The tables and chairs those finished events left behind.
INSERT INTO tables (id, tournament_id, name, club_id, game_type, game_variant, big_blind, small_blind, max_players, status, created_by,
    lifecycle, current_players, seat_game_scope, seat_admission_key)
  SELECT fullsize.id(k || t), id, 'Full Size ' || k || t, fullsize.id('club'), 'tournament', 'nlh', 100, 50, 9, 'closed',
         fullsize.u(0), 'closed', 0, 'table:' || fullsize.id(k || t), 'closed'
    FROM fullsize.event, generate_series(1, 4) t WHERE status = 'COMPLETED';
INSERT INTO table_seats (table_id, seat_number, user_id, stack, club_id, joined_at, left_at, status)
  SELECT fullsize.id(k || t), s, fullsize.u(100 + (hashtext(k || t || s) & 1023) % 1000 + 1), 0, fullsize.id('club'), starts, starts + interval '2 hours', 'left'
    FROM fullsize.event, generate_series(1, 4) t, generate_series(1, 9) s WHERE status = 'COMPLETED' ORDER BY random();
INSERT INTO table_seats (id, table_id, seat_number, user_id, stack, club_id, joined_at, status, active_game_scope, active_parent_key)
  SELECT fullsize.id(k || 'seat' || g), fullsize.id(k || tbl), seat, player, 10000, fullsize.id('club'), now() - interval '1 hour', 'active',
         'table:' || fullsize.id(k || tbl), 'tournament:' || event FROM fullsize.chair;
INSERT INTO cash_games (id, club_id, name, template_name, variant, sb, bb, handedness, ruleset_snapshot)
  VALUES (fullsize.id('cluster'), fullsize.id('club'), 'Full Size 1/2', 'classic', 'nlh', 1, 2, 9, '{}');
INSERT INTO tables (id, cluster_id, name, club_id, game_type, game_variant, big_blind, small_blind, max_players, min_buy_in, max_buy_in, status,
    created_by, role, main_index, lifecycle, seat_game_scope, seat_admission_key)
  VALUES (fullsize.id('cash'), fullsize.id('cluster'), 'Full Size 1/2', fullsize.id('club'), 'cash', 'nlh', 2, 1, 9, 40, 400, 'waiting',
    fullsize.u(0), 'main', 1, 'live', 'cluster:' || fullsize.id('cluster'), 'cash');
INSERT INTO engine_table_leases (table_id, instance_id, lease_generation, protocol_version, heartbeat_at)
  VALUES (fullsize.id('cash'), 'fullsize', fullsize.id('lease'), 2, now() + interval '6 hours');
INSERT INTO engine_tournament_leases (tournament_id, instance_id, lease_generation, protocol_version, heartbeat_at)
  SELECT id, 'fullsize', fullsize.id('lease'), 2, now() + interval '6 hours' FROM fullsize.event WHERE status = 'RUNNING';
INSERT INTO smarter_private.f06_hand_permits (custody_id, permit_id, tournament_id, table_id, lifecycle, hand_number, generation)
  SELECT fullsize.id('custody'), fullsize.id('permit' || tbl), event, fullsize.id(k || tbl), 1, 2000000 + tbl, fullsize.id('lease')
    FROM fullsize.chair WHERE k = 'rebuy' GROUP BY event, k, tbl;
-- The generic fill repeats member keys with NULL dates. NULLS NOT DISTINCT
-- collapses those rows below the sample needed to measure a leaderboard read.
DO $sample$
DECLARE inserted integer;
BEGIN
  INSERT INTO public.member_record_daily_facts
    (club_id, user_id, played_on, game_variant, is_mtt, hands, wins, vpip_hands, pfr_hands)
    SELECT fullsize.id('club'), m.id, current_date - d, 'nlh', false,
           100, 10, 20 + m.g % 30, 10 + m.g % 10
      FROM fullsize.member m CROSS JOIN generate_series(0, 3) d;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted < 4000 THEN
    RAISE EXCEPTION 'Insufficient daily member records for leaderboard measurements: %', inserted;
  END IF;
END $sample$;

CALL fullsize.bulk(false);

-- The request the engine sends for one hand: the first chair wins p_won from the second.
CREATE FUNCTION fullsize.hand(p_table uuid, p_number bigint, p_won numeric) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT ts.*, t.tournament_id AS event, row_number() OVER (ORDER BY seat_number) AS k
               FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id WHERE ts.table_id = p_table AND ts.left_at IS NULL),
       d AS (SELECT *, CASE k WHEN 1 THEN p_won WHEN 2 THEN -p_won ELSE 0 END AS net FROM s),
       e AS (SELECT event FROM s LIMIT 1)
  SELECT jsonb_build_object('p_bbj', 0, 'p_hand_number', p_number, 'p_inflow', 0, 'p_instance_id', 'fullsize',
    'p_lease_generation', fullsize.id('lease'), 'p_rake', 0, 'p_ref', 'full size', 'p_table_id', p_table, 'p_units', '[]'::jsonb,
    'p_stacks', (SELECT jsonb_agg(jsonb_build_object('user_id', user_id, 'seat_id', id, 'seat_joined_at', joined_at,
                   'stack_before', stack, 'stack', stack + net) ORDER BY k) FROM d),
    'p_hand_row', jsonb_build_object('id', fullsize.id('hand' || p_table || p_number), 'table_id', p_table, 'hand_number', p_number,
      'tournament_id', (SELECT event FROM e), 'actions', '[]'::jsonb, 'pot_size', p_won * 2, 'big_blind', 2, 'small_blind', 1,
      'game_variant', 'nlh', 'community_cards', '[]'::jsonb, 'winners', '[]'::jsonb,
      'players', (SELECT jsonb_agg(jsonb_build_object('userId', user_id, 'seat', seat_number, 'startingStack', stack, 'endingStack', stack + net)) FROM d),
      '_accepted_post_commit_facts', jsonb_build_object('contributions', (SELECT jsonb_object_agg(user_id, p_won) FROM d WHERE k <= 2),
        'returned_uncalled', '{}'::jsonb, 'insurance', '[]'::jsonb)),
    'p_post_commit_obligations', jsonb_build_object('version', 1, 'insurance', '[]'::jsonb, 'rake', NULL, 'bbj_contribution', NULL,
      'time_banks', (SELECT jsonb_agg(jsonb_build_object('user_id', user_id, 'seat_id', id, 'seat_joined_at', joined_at,
                       'uses_remaining', time_bank_uses_remaining, 'seconds_remaining', time_bank_remaining)) FROM d),
      'promo_playthrough', CASE WHEN (SELECT event FROM e) IS NULL THEN (SELECT jsonb_agg(jsonb_build_object('club_id', club_id,
                             'user_id', user_id, 'wagered', p_won)) FROM d WHERE k <= 2) ELSE '[]'::jsonb END,
      'pending_addons', CASE WHEN (SELECT event FROM e) IS NULL THEN '{"enabled": true, "max_buy_in": null}'::jsonb END)) $$;
