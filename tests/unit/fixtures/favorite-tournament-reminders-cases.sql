-- Run after the estate and the migration. Every case raises on failure.
CREATE TRIGGER claim_tournament_reminder_before_enqueue BEFORE INSERT ON public.push_outbox
  FOR EACH ROW WHEN ((new.event = ANY (ARRAY['tournament_reminder_15m'::text, 'tournament_reminder_2m'::text])))
  EXECUTE FUNCTION trg_claim_tournament_reminder();

-- Clubs: 900 the union's own club, 901 a member club in union 800, 902 a standalone club.
INSERT INTO clubs VALUES (t_u(900), 'Midway Union', NULL), (t_u(901), 'Member Club', t_u(800)), (t_u(902), 'Outside Club', NULL);
-- 91 scheduled union event 170s out; 92 tomorrow's edition; 93 a one-off in a standalone club 120s out;
-- 95 four minutes out; 96 cancelled; 97 a second scheduled event with the same start as 91; 98 day two.
INSERT INTO tournaments(id, name, club_id, union_id, schedule_id, tournament_type, status, game_type, start_time,
    guaranteed_prize, buy_in_amount, buy_in_fee, free_buy, day_number) VALUES
  (t_u(91), 'Nightly 35K', t_u(900), t_u(800), t_u(701), 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '170 seconds', 35000, 90, 10, false, NULL),
  (t_u(92), 'Nightly 35K', t_u(900), t_u(800), t_u(701), 'MTT', 'REGISTERING', 'NLH', now() + interval '1 day', 35000, 90, 10, false, NULL),
  (t_u(93), 'One Off', t_u(902), NULL, NULL, 'MTT', 'ANNOUNCED', 'NLH', now() + interval '2 minutes', 0, 4.5, 0.5, false, NULL),
  (t_u(95), 'Later', t_u(900), t_u(800), t_u(705), 'MTT', 'REGISTERING', 'NLH', now() + interval '4 minutes', 0, 0, 0, true, NULL),
  (t_u(96), 'Dead', t_u(900), t_u(800), t_u(706), 'MTT', 'CANCELLED', 'NLH', now() + interval '2 minutes', 0, 0, 0, false, NULL),
  (t_u(97), 'Free Roll', t_u(900), t_u(800), t_u(707), 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '170 seconds', 500, 0, 0, true, NULL),
  (t_u(98), 'Day Two', t_u(900), t_u(800), t_u(708), 'MTT', 'REGISTERING', 'NLH', now() + interval '150 seconds', 0, 10, 1, false, 2);
-- 94 a Sit and Go whose start_time is a placeholder.
INSERT INTO tournaments(id, name, club_id, tournament_type, format_contract, status, game_type, start_time)
  VALUES (t_u(94), 'Sit', t_u(901), 'SNG', 'sng-v1', 'REGISTERING', 'NLH', now() + interval '1 minute');
-- Devices: everyone 1..20 except 3 (none) and 6 (inactive).
INSERT INTO push_subscriptions SELECT t_u(n), n <> 6 FROM generate_series(1, 20) n WHERE n <> 3;
-- Members of the member club; 9 departed, 13 pending, 4 in the standalone club, 14 and 15 nowhere.
INSERT INTO club_members(club_id, user_id) SELECT t_u(901), t_u(n) FROM unnest(ARRAY[1,2,3,5,6,7,8,10,11,12]) n;
INSERT INTO club_members(club_id, user_id, is_active, status, membership_lifecycle_status) VALUES
  (t_u(901), t_u(9), false, 'suspended', 'departed'), (t_u(901), t_u(13), true, 'pending', 'active');
INSERT INTO club_members(club_id, user_id) VALUES (t_u(902), t_u(4));
INSERT INTO player_lobby_favorites(user_id, kind, game_key, club_id, active) VALUES
  (t_u(1), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(2), 'tournament', 'schedule:' || t_u(701), t_u(900), false),
  (t_u(3), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(4), 'tournament', 'tournament:' || t_u(93), t_u(902), true),
  (t_u(5), 'tournament', 'board:' || t_u(901) || '::SNG:Sit', t_u(901), true),
  (t_u(6), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(7), 'tournament', 'old:key', t_u(900), true),
  (t_u(9), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(13), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(14), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(15), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(8), 'tournament', 'schedule:' || t_u(708), t_u(900), true),
  (t_u(10), 'tournament', 'schedule:' || t_u(701), t_u(900), true),
  (t_u(10), 'tournament', 'schedule:' || t_u(707), t_u(900), true),
  (t_u(1), 'tournament', 'schedule:' || t_u(705), t_u(900), true),
  (t_u(1), 'tournament', 'schedule:' || t_u(706), t_u(900), true),
  (t_u(1), 'cash', 'schedule:' || t_u(701), t_u(900), true);
INSERT INTO lobby_game_aliases VALUES ('old:key', 'schedule:' || t_u(701));
INSERT INTO tournament_players VALUES (t_u(91), t_u(1), 'registered'), (t_u(93), t_u(4), 'registered'),
  (t_u(93), t_u(2), 'registered'), (t_u(91), t_u(15), 'registered'), (t_u(94), t_u(11), 'registered'),
  (t_u(91), t_u(12), 'registered');

CREATE TABLE first_tick AS SELECT public.prepare_tournament_reminders(300) AS j;
CREATE VIEW fav AS SELECT * FROM push_outbox WHERE event LIKE 'tournament_favorite%';
CREATE VIEW reg AS SELECT * FROM push_outbox WHERE event LIKE 'tournament_reminder%';

SELECT t_ok((SELECT count(*) FROM fav) = 5, 'five favorite pushes: players 1, 4, 7, 10 and 15');
SELECT t_ok((SELECT (j->>'favorite_queued')::int = 5 AND (j->>'busy')::boolean IS FALSE FROM first_tick), 'the tick reports what it queued');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(1) AND event = 'tournament_favorite_registered_3m'
  AND title = 'Favorite Tournament Starting Soon' AND url = '/hub/club-arena/tournaments/' || t_u(91)
  AND body = '"Nightly 35K" Starts In 3 Minutes. 35,000 Guaranteed. 100 Chip Buy In. You Are Registered.'),
  'a registered favoriter: the registered event, the guarantee, the buy-in and You Are Registered');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(7) AND event = 'tournament_favorite_3m'
  AND body = '"Nightly 35K" Starts In 3 Minutes. 35,000 Guaranteed. 100 Chip Buy In. Registration Is Open.'),
  'a star saved under an aliased key counts, and an unregistered player is told registration is open');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(4)
  AND body = '"One Off" Starts In 2 Minutes. 5 Chip Buy In. You Are Registered.'),
  'a one-off star: the minutes left are counted and the buy-in and fee are one number');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(10) AND related_entity_id IS NULL
  AND title = 'Favorite Tournaments Starting Soon' AND url = '/hub/club-arena/tournaments'
  AND body ~ '^2 Of Your Favorites Start In 3 Minutes: "(Nightly 35K|Free Roll)", "(Nightly 35K|Free Roll)"\.$'),
  'two starred events due together are one push that lists both');
SELECT t_ok((SELECT count(*) FROM tournament_favorite_reminder_receipts WHERE recipient_user_id = t_u(10)) = 2,
  'the one push holds a receipt for each edition');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(15)), 'a registered favoriter who is no longer a member is still told');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(n)), what) FROM (VALUES
  (2, 'a removed star is not told'), (3, 'a player with no device is not told'),
  (6, 'a player whose only device is inactive is not told'), (5, 'a Sit and Go star is not told'),
  (9, 'a departed member is not told'), (13, 'a pending member is not told'),
  (14, 'a player who is a member of nothing is not told'), (8, 'day two of a multi-day event is not told')) v(n, what);
SELECT t_ok(NOT EXISTS (SELECT 1 FROM tournament_favorite_reminder_receipts
  WHERE tournament_id IN (t_u(92), t_u(95), t_u(96), t_u(94), t_u(98))),
  'tomorrow, four minutes out, cancelled, Sit and Go and day two claim nothing');

SELECT t_ok(EXISTS (SELECT 1 FROM reg WHERE recipient_user_id = t_u(1) AND event = 'tournament_reminder_15m'), 'a registered favoriter keeps the 15 minute reminder');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM reg WHERE recipient_user_id = t_u(4)), 'a registered favoriter is not also sent the 2 minute reminder');
SELECT t_ok(EXISTS (SELECT 1 FROM reg WHERE recipient_user_id = t_u(2) AND event = 'tournament_reminder_2m'), 'a registered player with no star still gets the 2 minute reminder');
SELECT t_ok(EXISTS (SELECT 1 FROM reg WHERE recipient_user_id = t_u(12) AND event = 'tournament_reminder_15m'), 'a registered player with no star is unchanged');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM push_outbox WHERE recipient_user_id = t_u(11))
  AND NOT EXISTS (SELECT 1 FROM tournament_reminder_receipts WHERE tournament_id = t_u(94)),
  'a registered Sit and Go player is sent no start reminder from a placeholder time, and no receipt is claimed');
INSERT INTO push_outbox(recipient_user_id, title, body, url, event, related_entity_id)
  VALUES (t_u(11), 'x', 'y', '/hub/club-arena/tournaments/' || t_u(94), 'tournament_reminder_2m', t_u(94));
SELECT t_ok(NOT EXISTS (SELECT 1 FROM push_outbox WHERE recipient_user_id = t_u(11)), 'the BEFORE INSERT claim refuses a Sit and Go reminder at the table');

CREATE TABLE second_tick AS SELECT public.prepare_tournament_reminders(300) AS j;
SELECT t_ok((SELECT (j->>'favorite_queued')::int = 0 FROM second_tick) AND (SELECT count(*) FROM fav) = 5, 'a second tick queues nothing');
SELECT t_ok((SELECT (j->>'next_due_at')::timestamptz BETWEEN now() + interval '30 seconds' AND now() + interval '70 seconds' FROM second_tick),
  'the next wake is the four-minute event, due in about a minute');

CREATE TABLE claimed AS SELECT * FROM public.claim_tournament_reminder_pushes(100, 5);
SELECT t_ok((SELECT count(*) FROM claimed WHERE event LIKE 'tournament_favorite%') = 5, 'the sender claims both favorite events');
CREATE FUNCTION t_delivery(p_user int) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(d.skip_reason, 'send') FROM claimed c
  JOIN LATERAL public.get_tournament_reminder_delivery(ARRAY[c.id]) d ON true
  WHERE c.recipient_user_id = t_u(p_user) AND c.event LIKE 'tournament_favorite%' $f$;
SELECT t_ok((SELECT count(*) FROM public.get_tournament_reminder_delivery(ARRAY(SELECT id FROM claimed))) = (SELECT count(*) FROM claimed),
  'exactly one delivery answer per claimed push, the grouped one included');
SELECT t_ok((SELECT bool_and(d.skip_reason IS NULL AND d.expires_at IS NOT NULL)
  FROM public.get_tournament_reminder_delivery(ARRAY(SELECT id FROM claimed WHERE event LIKE 'tournament_favorite%')) d),
  'every favorite push is deliverable and carries its expiry');
INSERT INTO table_seats VALUES (t_u(1), NULL);
SELECT t_ok(t_delivery(1) = 'send', 'a favoriter seated at another table is still told');
UPDATE player_lobby_favorites SET active = false WHERE user_id = t_u(7);
SELECT t_ok(t_delivery(7) = 'reminder_unfavorited', 'a star removed before the send is skipped');
UPDATE club_members SET is_active = false, membership_lifecycle_status = 'departed' WHERE user_id = t_u(10);
SELECT t_ok(t_delivery(10) = 'reminder_unfavorited', 'a player who left the club before the send is skipped');
UPDATE club_members SET is_active = true, membership_lifecycle_status = 'active' WHERE user_id = t_u(10);
UPDATE tournaments SET status = 'CANCELLED' WHERE id = t_u(97);
SELECT t_ok(t_delivery(10) = 'send', 'a grouped push is still sent while one of its editions is on');
UPDATE tournaments SET start_time = start_time + interval '1 hour' WHERE id = t_u(93);
SELECT t_ok(t_delivery(4) = 'reminder_rescheduled', 'a rescheduled start is skipped');
UPDATE tournaments SET status = 'CANCELLED' WHERE id = t_u(91);
SELECT t_ok(t_delivery(1) = 'reminder_canceled', 'a cancelled event is skipped');
SELECT t_ok(t_delivery(10) = 'reminder_canceled', 'a grouped push is skipped once every edition is off');
UPDATE tournaments SET start_time = now() + interval '100 seconds' WHERE id = t_u(93);
SELECT t_ok((public.prepare_tournament_reminders(300)->>'favorite_queued')::int = 1, 'a rescheduled start earns a new reminder');
SELECT t_ok((SELECT count(*) FROM public.get_tournament_reminder_delivery('{}'::uuid[])) = 0, 'the empty probe the World Hub sends answers with no rows');

-- Retention: 250 receipts forty days old go 200 a tick; recent ones stay.
INSERT INTO tournament_favorite_reminder_receipts(tournament_id, recipient_user_id, scheduled_start_at, outbox_id)
  SELECT gen_random_uuid(), gen_random_uuid(), now() - interval '40 days', gen_random_uuid() FROM generate_series(1, 250);
SELECT public.prepare_tournament_reminders(300);
SELECT t_ok((SELECT count(*) FROM tournament_favorite_reminder_receipts WHERE scheduled_start_at < now() - interval '30 days') = 50, 'old receipts are removed 200 a tick');
SELECT public.prepare_tournament_reminders(300);
SELECT t_ok((SELECT count(*) FROM tournament_favorite_reminder_receipts WHERE scheduled_start_at < now() - interval '30 days') = 0
  AND (SELECT count(*) FROM tournament_favorite_reminder_receipts) = 7, 'and gone on the next, with the seven recent ones kept');

-- Four starred events at once: one push, three named.
INSERT INTO tournaments(id, name, club_id, union_id, schedule_id, tournament_type, status, game_type, start_time)
  SELECT t_u(80 + n), 'Event ' || n, t_u(900), t_u(800), t_u(710 + n), 'MTT', 'REGISTERING', 'NLH',
    date_trunc('second', now()) + interval '50 seconds' FROM generate_series(1, 4) n;
INSERT INTO player_lobby_favorites(user_id, kind, game_key, club_id, active)
  SELECT t_u(12), 'tournament', 'schedule:' || t_u(710 + n), t_u(900), true FROM generate_series(1, 4) n;
SELECT public.prepare_tournament_reminders(300);
SELECT t_ok((SELECT count(*) = 1 AND min(body) = '4 Of Your Favorites Start In 1 Minute: "Event 1", "Event 2", "Event 3" And 1 More.'
  FROM fav WHERE recipient_user_id = t_u(12)), 'four at once are one push: three named, And 1 More, and a singular Minute');
SELECT 'ALL CASES PASS' AS verdict;
