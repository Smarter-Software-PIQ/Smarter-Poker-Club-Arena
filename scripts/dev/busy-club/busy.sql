-- A BUSY STANDALONE CLUB, on top of world.sql and fill.sql. Every row is invented.
-- 1,201 members under 30 agents, 60 open tables with six players each, 8 weeks of play. Loaded by run.py.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
SET search_path = public, extensions;
SET synchronous_commit = off;
SELECT setseed(0.7) \g /dev/null
CALL fullsize.bulk(true);
UPDATE clubs SET opening_checklist_started_at = now() WHERE id = fullsize.id('club');
INSERT INTO agents (id, user_id, club_id, role, status, commission_rate, player_rakeback_rate, credit_limit, credit_used)
  SELECT fullsize.id('agent' || g), fullsize.u(g), fullsize.id('club'), 'agent', 'active', 0.3, 0.1, 1000, 0 FROM generate_series(1, 30) g;
UPDATE club_members SET role = 'agent' WHERE club_id = fullsize.id('club') AND user_id IN (SELECT fullsize.u(g) FROM generate_series(1, 30) g);
UPDATE club_members m SET agent_id = fullsize.u(1 + k.g % 30), last_active = now() - (k.g % 400) * interval '1 hour'
  FROM fullsize.member k WHERE m.club_id = fullsize.id('club') AND m.user_id = k.id AND k.g > 30;
INSERT INTO cash_games (id, club_id, name, template_name, variant, sb, bb, handedness, ruleset_snapshot, enabled, state)
  SELECT fullsize.id('cg' || n), fullsize.id('club'), 'NLH ' || n, 'classic', 'nlh', n + 1, 2 * n + 2, 9, '{}', true, 'live' FROM generate_series(1, 20) n;
INSERT INTO tables (id, cluster_id, name, club_id, game_type, game_variant, big_blind, small_blind, max_players, min_buy_in, max_buy_in, status,
    created_by, role, main_index, lifecycle, seat_game_scope, seat_admission_key, current_players)
  SELECT fullsize.id('open' || n), fullsize.id('cg' || (1 + n % 20)), 'Open ' || n, fullsize.id('club'), 'cash', 'nlh', 4 + 2 * (n % 20), 2 + n % 20, 9, 40, 400,
         'running', fullsize.u(0), CASE WHEN n <= 20 THEN 'main' ELSE 'feeder' END, CASE WHEN n <= 20 THEN 1 END, 'live',
         'cluster:' || fullsize.id('cg' || (1 + n % 20)), 'cash', 6 FROM generate_series(1, 60) n;
INSERT INTO table_seats (table_id, seat_number, user_id, stack, club_id, joined_at, status, active_game_scope, active_parent_key)
  SELECT fullsize.id('open' || n), s, fullsize.u(400 + (n - 1) * 6 + s), 100, fullsize.id('club'), now() - interval '1 hour', 'active',
         'cluster:' || fullsize.id('cg' || (1 + n % 20)), 'cash' FROM generate_series(1, 60) n, generate_series(1, 6) s;
-- EIGHT WEEKS. 50,000 hands, six players in each, at the open tables.
CREATE TABLE fullsize.played AS
  SELECT fullsize.id('h' || n) AS hand, fullsize.id('rr' || n) AS rake, n, 1 + n % 60 AS t, now() - interval '1 hour' - random() * interval '55 days' AS at FROM generate_series(1, 50000) n;
INSERT INTO ca_hand_facts (hand_id, user_id, club_id, table_id, played_at, game_variant, big_blind, seat, position, players_dealt, invested, returned, net, net_bb, rake_paid,
    vpip, pfr, ev_net, ev_net_bb, created_at)
  SELECT hand, fullsize.u(1 + t * 20 - 20 + (n / 60 + s * 3) % 20), fullsize.id('club'), fullsize.id('open' || t), at, 'nlh', 4, s, 'BTN', 6, 10, CASE WHEN s = 1 THEN 57 ELSE 0 END,
         CASE WHEN s = 1 THEN 47 ELSE -10 END, 1, 0.5, s < 3, s = 1, 0, 0, at FROM fullsize.played, generate_series(1, 6) s;
INSERT INTO club_member_daily_stats (club_id, table_id, user_id, stat_date, hands_played, hands_won, profit, hands_attributed)
  SELECT club_id, table_id, user_id, played_at::date, count(*), count(*) FILTER (WHERE net > 0), sum(net), count(*) FROM ca_hand_facts
   WHERE club_id = fullsize.id('club') AND table_id = ANY (SELECT fullsize.id('open' || g) FROM generate_series(1, 60) g) GROUP BY 1, 2, 3, 4 ON CONFLICT DO NOTHING;
INSERT INTO player_stats (user_id, club_id, hands_played, total_winnings, total_losses, total_rake, hands_dealt)
  SELECT id, fullsize.id('club'), 250, 500, 480, 120, 250 FROM fullsize.member ON CONFLICT DO NOTHING;
-- The Club Data books say they hold the whole window.
DELETE FROM ca_club_data_pacific_cash_records; DELETE FROM ca_club_data_pacific_cash_participants; DELETE FROM ca_club_data_pacific_cash_observations; DELETE FROM ca_club_data_pacific_cash_complete;
INSERT INTO ca_club_data_pacific_state (id, attached_at, history_through, facts_from, attachment_xid) VALUES (true, now() - interval '90 days', current_date + 1, current_date - 90, '1') ON CONFLICT DO NOTHING;
INSERT INTO ca_club_data_pacific_seed_log (utc_day, facts, hands, basis_version) SELECT current_date - 90 + n, 1, 1, 1 FROM generate_series(0, 92) n ON CONFLICT DO NOTHING;
INSERT INTO ca_club_data_pacific_cash_observations (rake_record_id, user_id, utc_day, stat_date, game_id, source_at, stage, club_id, fee, full_source)
  SELECT rake, fullsize.u(1 + t * 20 - 20 + (n / 60 + s * 3) % 20), at::date, at::date, fullsize.id('open' || t), at, 0, fullsize.id('club'), 0.5, true FROM fullsize.played, generate_series(1, 6) s ON CONFLICT DO NOTHING;
INSERT INTO ca_club_data_pacific_fact (club_id, utc_day, stat_date, kind, game_id, user_id, fee, buyins, cashouts, winnings, last_at, src, legacy_recorded, hands)
  SELECT club_id, played_at::date, played_at::date, 'CASH', table_id, user_id, sum(rake_paid), 100, 100 + sum(net), sum(net), max(played_at), 0, true, count(*) FROM ca_hand_facts
   WHERE club_id = fullsize.id('club') AND table_id = ANY (SELECT fullsize.id('open' || g) FROM generate_series(1, 60) g) GROUP BY 1, 2, 3, 5, 6 ON CONFLICT DO NOTHING;
INSERT INTO ca_club_data_pacific_hands (club_id, utc_day, stat_date, table_id, hands, src)
  SELECT fullsize.id('club'), at::date, at::date, fullsize.id('open' || t), count(*), 0 FROM fullsize.played GROUP BY 2, 3, 4 ON CONFLICT DO NOTHING;
INSERT INTO club_member_daily_facts_state (singleton, initialized) VALUES (true, true) ON CONFLICT (singleton) DO UPDATE SET initialized = true;
-- What an owner's pages list: staff actions in this club, among everybody else's.
INSERT INTO audit_trail (actor_id, actor_role, action, target_type, target_id, club_id, reason, created_at)
  SELECT fullsize.u(n % 30), 'agent', 'update_member', 'membership', fullsize.u(n % 1200), CASE WHEN n % 5 = 0 THEN fullsize.id('club') ELSE md5('club' || n % 50)::uuid END, 'invented', now() - random() * interval '60 days'
    FROM generate_series(1, 100000) n;
CALL fullsize.bulk(false);
VACUUM (ANALYZE);
