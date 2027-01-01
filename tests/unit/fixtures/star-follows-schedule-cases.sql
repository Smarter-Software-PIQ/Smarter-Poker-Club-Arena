-- Estate, migration and cases for tests/unit/aStarFollowsAScheduleToItsReplacement.pg.test.ts.
-- This file holds the cases; the estate is created by the test before the migration.
CREATE FUNCTION t_alias(n int) RETURNS text LANGUAGE sql AS $f$
  SELECT new_key FROM lobby_game_aliases WHERE old_key = 'schedule:' || t_u(n) $f$;
CREATE FUNCTION t_current(p_key text) RETURNS text LANGUAGE sql AS $f$
  WITH RECURSIVE chain(k, depth) AS (SELECT p_key, 0 UNION ALL
    SELECT a.new_key, c.depth + 1 FROM chain c JOIN lobby_game_aliases a ON a.old_key = c.k WHERE c.depth < 8)
  SELECT k FROM chain ORDER BY depth DESC LIMIT 1 $f$;

-- Installed over an estate that already held one stranded star (schedule 1 retired, 2 its live replacement).
SELECT t_ok(t_alias(1) = 'schedule:' || t_u(2), 'the star already stranded at install follows its replacement');
SELECT t_ok(t_alias(3) IS NULL, 'a retired schedule nobody starred is not forwarded');

-- Retire then replace.
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES (t_u(10), 'Morning Grinder', t_u(900), t_u(800), true);
INSERT INTO player_lobby_favorites(user_id, kind, game_key, active) VALUES (t_u(50), 'tournament', 'schedule:' || t_u(10), true);
UPDATE tournament_schedules SET active = false WHERE id = t_u(10);
SELECT t_ok(t_alias(10) IS NULL, 'retired with no replacement: nothing to forward to');
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES (t_u(11), '  morning grinder ', t_u(900), t_u(800), true);
SELECT t_ok(t_alias(10) = 'schedule:' || t_u(11), 'the replacement is created: the star follows it, whatever the case or spacing of the name');
SELECT t_ok(t_current('schedule:' || t_u(10)) = 'schedule:' || t_u(11), 'and the lobby key resolves to the replacement');

-- Replace then retire.
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES (t_u(20), 'Sunday Funday', t_u(900), t_u(800), true), (t_u(21), 'Sunday Funday', t_u(900), t_u(800), true);
INSERT INTO player_lobby_favorites(user_id, kind, game_key, active) VALUES (t_u(51), 'tournament', 'schedule:' || t_u(20), true);
SELECT t_ok(t_alias(20) IS NULL AND t_alias(21) IS NULL, 'two live schedules of one name: neither forwards');
UPDATE tournament_schedules SET active = false WHERE id = t_u(20);
SELECT t_ok(t_alias(20) = 'schedule:' || t_u(21), 'the old one is retired: its star follows the one left');

-- Never a guess.
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES
  (t_u(30), 'Daily Freezeout', t_u(900), t_u(800), false), (t_u(31), 'Daily Freezeout', t_u(900), t_u(800), true), (t_u(32), 'Daily Freezeout', t_u(900), t_u(800), true),
  (t_u(33), 'Daily Freezeout', t_u(901), t_u(800), true);
INSERT INTO player_lobby_favorites(user_id, kind, game_key, active) VALUES (t_u(52), 'tournament', 'schedule:' || t_u(30), true);
UPDATE tournament_schedules SET name = name WHERE id = t_u(31);
SELECT t_ok(t_alias(30) IS NULL, 'two live replacements in the club, and one of that name in another club: nothing is forwarded');
UPDATE tournament_schedules SET active = false WHERE id = t_u(32);
SELECT t_ok(t_alias(30) = 'schedule:' || t_u(31), 'down to one: forwarded to it, never to the other club');

-- Switched back on.
UPDATE tournament_schedules SET active = false WHERE id = t_u(31);
UPDATE tournament_schedules SET active = true WHERE id = t_u(30);
SELECT t_ok(t_alias(30) IS NULL, 'a schedule switched back on stops forwarding');

-- A failure inside the forwarding never refuses the operator's change.
ALTER TABLE lobby_game_aliases ADD CONSTRAINT t_refuse CHECK (old_key <> 'schedule:' || t_u(40)::text);
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES (t_u(40), 'Refused', t_u(900), t_u(800), false);
INSERT INTO player_lobby_favorites(user_id, kind, game_key, active) VALUES (t_u(53), 'tournament', 'schedule:' || t_u(40), true);
INSERT INTO tournament_schedules(id, name, club_id, union_id, active) VALUES (t_u(41), 'Refused', t_u(900), t_u(800), true);
SELECT t_ok(EXISTS (SELECT 1 FROM tournament_schedules WHERE id = t_u(41)) AND t_alias(40) IS NULL, 'the schedule is saved even when the alias is refused');
SELECT 'ALL CASES PASS' AS verdict;
