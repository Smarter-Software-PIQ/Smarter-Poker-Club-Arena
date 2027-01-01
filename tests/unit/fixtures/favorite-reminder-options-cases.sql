-- Run after both estates and both migrations. Every case raises on failure.
CREATE TRIGGER claim_tournament_reminder_before_enqueue BEFORE INSERT ON public.push_outbox
  FOR EACH ROW WHEN ((new.event = ANY (ARRAY['tournament_reminder_15m'::text, 'tournament_reminder_2m'::text])))
  EXECUTE FUNCTION trg_claim_tournament_reminder();
CREATE VIEW fav AS SELECT * FROM push_outbox WHERE event LIKE 'tournament_favorite%';
CREATE VIEW bell AS SELECT * FROM notifications WHERE type LIKE 'tournament_favorite%';
CREATE FUNCTION t_tick() RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.prepare_tournament_reminders(300) $f$;
CREATE FUNCTION t_raises(p_sql text, p_state text) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN EXECUTE p_sql; RETURN false; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = p_state; END $f$;

INSERT INTO clubs VALUES (t_u(900), 'Midway Union', NULL), (t_u(901), 'Member Club', t_u(800));
INSERT INTO club_members(club_id, user_id) SELECT t_u(901), t_u(n) FROM generate_series(1, 12) n;
-- Devices: 1, 2, 4, 5, 6, 7, 8. Player 3 has none.
INSERT INTO push_subscriptions SELECT t_u(n), true FROM unnest(ARRAY[1,2,4,5,6,7,8,9]) n;
-- 91 in 170 seconds; 92 in 20 minutes; 93 a satellite into 91's schedule in 150 seconds; 94 in 160 seconds.
INSERT INTO tournaments(id, name, club_id, union_id, schedule_id, satellite_target_id, tournament_type, status, game_type,
    start_time, guaranteed_prize, buy_in_amount, buy_in_fee, free_buy) VALUES
  (t_u(91), 'Nightly 35K', t_u(900), t_u(800), t_u(701), NULL, 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '170 seconds', 35000, 90, 10, false),
  (t_u(92), 'Late Show', t_u(900), t_u(800), t_u(702), NULL, 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '20 minutes', 0, 9, 1, false),
  (t_u(94), 'Side Event', t_u(900), t_u(800), t_u(704), NULL, 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '160 seconds', 0, 9, 1, false);
INSERT INTO tournaments(id, name, club_id, union_id, schedule_id, satellite_target_id, tournament_type, status, game_type, start_time)
  VALUES (t_u(93), 'Nightly 35K Satellite', t_u(900), t_u(800), t_u(703), t_u(91), 'MTT', 'REGISTERING', 'NLH', date_trunc('second', now()) + interval '150 seconds');
INSERT INTO player_lobby_favorites(user_id, kind, game_key, club_id, active)
  SELECT t_u(n), 'tournament', 'schedule:' || t_u(701), t_u(900), true FROM unnest(ARRAY[1,2,3,4,8]) n;
INSERT INTO player_lobby_favorites(user_id, kind, game_key, club_id, active) VALUES
  (t_u(5), 'tournament', 'schedule:' || t_u(702), t_u(900), true),
  (t_u(6), 'tournament', 'schedule:' || t_u(702), t_u(900), true),
  (t_u(7), 'tournament', 'schedule:' || t_u(704), t_u(900), true),
  (t_u(9), 'tournament', 'schedule:' || t_u(704), t_u(900), true);
INSERT INTO tournament_players(tournament_id, user_id, status) VALUES (t_u(91), t_u(1), 'registered'), (t_u(94), t_u(9), 'registered');

-- The options door.
SELECT t_ok(public.fn_my_favorite_reminder_options() IS NULL, 'with no session the options answer nothing');
SELECT t_ok(t_raises($$SELECT public.fn_set_my_favorite_reminder_options(3, false)$$, '42501'), 'with no session the options refuse');
SELECT t_as(5);
SELECT t_ok(public.fn_my_favorite_reminder_options() = '{"lead_minutes": 3, "satellites": false, "skipped": []}'::jsonb, 'a player who never chose has 3 minutes and no satellites');
SELECT t_ok(t_raises($$SELECT public.fn_set_my_favorite_reminder_options(5, false)$$, '22023'), 'a lead time that is not 3, 10 or 30 is refused');
SELECT t_ok(public.fn_set_my_favorite_reminder_options(30, false) ->> 'lead_minutes' = '30', 'player 5 chooses 30 minutes');
INSERT INTO notification_preferences(user_id, preferences) VALUES (t_u(8), '{"attention": {"focus": true}}');
SELECT t_as(8);
SELECT t_ok(public.fn_set_my_favorite_reminder_options(3, true) -> 'satellites' = 'true'::jsonb
  AND (SELECT preferences -> 'attention' -> 'focus' = 'true'::jsonb FROM notification_preferences WHERE user_id = t_u(8)),
  'player 8 turns satellites on, and the options keep what else was saved');
-- Not Today, before anything is sent.
SELECT t_as(4);
SELECT t_ok(public.fn_set_my_favorite_reminder_skip(t_u(91), true) = '{"ok": true, "skipped": true, "already_reminded": false}'::jsonb, 'player 4 says Not Today for this edition');
SELECT t_ok(public.fn_my_favorite_reminder_options() -> 'skipped' = jsonb_build_array(t_u(91)), 'and the options list it as skipped');
SELECT t_ok(public.fn_set_my_favorite_reminder_skip(t_u(92), true) ->> 'reason' = 'not_a_favorite', 'Not Today is refused for an event the player has not starred');
SELECT t_as(9);
SELECT t_ok((public.fn_set_my_favorite_reminder_skip(t_u(94), true) ->> 'skipped')::boolean, 'registered player 9 says Not Today for the side event');
SELECT t_as(NULL);

-- A bell that refuses one player's row must not undo that player's push.
CREATE FUNCTION t_refuse_bell() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN IF NEW.user_id = t_u(7) THEN RAISE EXCEPTION 'bell refused'; END IF; RETURN NEW; END $f$;
CREATE TRIGGER t_refuse_bell BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION t_refuse_bell();

CREATE TABLE tick1 AS SELECT t_tick() AS j;
SELECT t_ok((SELECT (j ->> 'favorite_queued')::int = 5 AND (j ->> 'favorite_bell_only')::int = 1 FROM tick1),
  'five pushes (1, 2, 5, 7, 8) and one bell-only reminder (3): ' || (SELECT j::text FROM tick1));
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(2)
    AND url = '/hub/club-arena/tournaments/' || t_u(91) || '?register=1' AND body LIKE '%Registration Is Open.'),
  'an unregistered player lands on the event with its register step open');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(1) AND url = '/hub/club-arena/tournaments/' || t_u(91)
    AND event = 'tournament_favorite_registered_3m'), 'a registered player gets the plain link');
SELECT t_ok((SELECT count(*) FROM bell b JOIN fav f ON f.recipient_user_id = b.user_id AND f.title = b.title AND f.body = b.message
    AND f.url = b.link AND f.event = b.type WHERE b.data ->> '_push' = 'tournament_favorite') = 4,
  'every push that the bell accepted has a bell row with the same words, marked so the bell bridge sends nothing more');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(3))
  AND EXISTS (SELECT 1 FROM bell WHERE user_id = t_u(3) AND type = 'tournament_favorite_3m' AND message LIKE '"Nightly 35K" Starts In 3 Minutes.%')
  AND EXISTS (SELECT 1 FROM tournament_favorite_reminder_receipts WHERE recipient_user_id = t_u(3) AND outbox_id = t_u(1)),
  'a player with no device is told in the bell, with no push, and the edition is claimed as bell only');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(7)) AND NOT EXISTS (SELECT 1 FROM bell WHERE user_id = t_u(7)),
  'a bell that refuses the row does not undo the push');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(4)) AND NOT EXISTS (SELECT 1 FROM bell WHERE user_id = t_u(4)),
  'Not Today: no push and no bell row for that edition');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(5) AND body = '"Late Show" Starts In 20 Minutes. 10 Chip Buy In. Registration Is Open.')
  AND NOT EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(6)),
  'a 30 minute lead is told 20 minutes out; the default 3 minutes is not yet');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(8) AND title = 'Favorite Tournaments Starting Soon'
    AND body LIKE '2 Of Your Favorites Start In 3 Minutes:%Nightly 35K Satellite%')
  AND NOT EXISTS (SELECT 1 FROM tournament_favorite_reminder_receipts WHERE tournament_id = t_u(93) AND recipient_user_id <> t_u(8)),
  'a star on the event reaches its satellite only for the player who asked for satellites');
SELECT t_ok((public.prepare_tournament_favorite_reminders(300) ->> 'next_due_at') IS NULL,
  'no favorite reminder is due inside the next two minutes: player 6 is due in 17, so the worker is not woken for it yet');
SELECT t_ok((t_tick() ->> 'favorite_queued')::int = 0 AND (SELECT count(*) FROM bell) = 5, 'a second tick queues nothing and writes no bell row');

-- Not Today leaves a registered player's 2 minute reminder alone; the favorite push stands in for it otherwise.
UPDATE tournaments SET start_time = now() + interval '100 seconds' WHERE id IN (t_u(91), t_u(94));
UPDATE tournament_favorite_reminder_receipts SET scheduled_start_at = (SELECT start_time FROM tournaments WHERE id = tournament_id)
  WHERE tournament_id IN (t_u(91), t_u(94));
SELECT t_tick();
SELECT t_ok(EXISTS (SELECT 1 FROM push_outbox WHERE recipient_user_id = t_u(9) AND event = 'tournament_reminder_2m'),
  'a registered player who said Not Today still gets the 2 minute reminder');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM push_outbox WHERE recipient_user_id = t_u(1) AND event = 'tournament_reminder_2m'),
  'a registered player who was sent the favorite push is not also sent the 2 minute reminder');

-- Giving an edition back, and asking too late.
SELECT t_as(4);
SELECT t_ok(public.fn_set_my_favorite_reminder_skip(t_u(91), false) = '{"ok": true, "skipped": false, "already_reminded": false}'::jsonb, 'player 4 takes Not Today back');
SELECT t_as(2);
SELECT t_ok(public.fn_set_my_favorite_reminder_skip(t_u(91), true) = '{"ok": true, "skipped": false, "already_reminded": true}'::jsonb, 'Not Today after the reminder went out says so and changes nothing');
SELECT t_as(NULL);
-- A tick's own writes are not visible to the statement that ran it, so each
-- tick is one statement and what it wrote is read by the next.
SELECT t_ok((t_tick() ->> 'favorite_queued')::int = 1, 'the edition given back is queued');
SELECT t_ok(EXISTS (SELECT 1 FROM fav WHERE recipient_user_id = t_u(4)), 'for player 4');

-- Cancelled or moved, only after the reminder really went out.
UPDATE tournaments SET status = 'CANCELLED' WHERE id = t_u(91);
SELECT t_ok((t_tick() ->> 'favorite_changed')::int = 1, 'a cancelled event: only the bell-only player is told so far');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM push_outbox WHERE event = 'tournament_favorite_changed'), 'pushes that never went out earn no notice');
SELECT t_ok(EXISTS (SELECT 1 FROM notifications WHERE user_id = t_u(3) AND type = 'tournament_favorite_changed'
    AND title = 'Favorite Tournament Cancelled' AND message = '"Nightly 35K" Was Cancelled.'), 'in these words');
UPDATE push_outbox SET status = 'sent' WHERE event LIKE 'tournament_favorite%' AND recipient_user_id IN (t_u(1), t_u(2), t_u(5));
SELECT t_ok((t_tick() ->> 'favorite_changed')::int = 2, 'the two players whose push went out are told');
SELECT t_ok((SELECT count(*) FROM push_outbox WHERE event = 'tournament_favorite_changed' AND body = '"Nightly 35K" Was Cancelled.') = 2, 'that it was cancelled');
SELECT t_ok((t_tick() ->> 'favorite_changed')::int = 0, 'and only once');
UPDATE tournaments SET start_time = start_time + interval '40 minutes' WHERE id = t_u(92);
SELECT t_tick();
SELECT t_ok(EXISTS (SELECT 1 FROM push_outbox WHERE recipient_user_id = t_u(5) AND event = 'tournament_favorite_changed'
    AND title = 'Favorite Tournament Moved' AND body ~ '^"Late Show" Now Starts In (59|60) Minutes\.$'),
  'a moved event says when it now starts');

-- Retention for the registered receipts, which had none.
INSERT INTO tournament_reminder_receipts(tournament_id, recipient_user_id, scheduled_start_at, stage, outcome)
  SELECT gen_random_uuid(), gen_random_uuid(), now() - interval '40 days', '15m', 'seated' FROM generate_series(1, 250);
SELECT t_tick();
SELECT t_ok((SELECT count(*) FROM tournament_reminder_receipts WHERE scheduled_start_at < now() - interval '30 days') = 50, 'old registered receipts are removed 200 a tick');
SELECT t_tick();
SELECT t_ok((SELECT count(*) FROM tournament_reminder_receipts WHERE scheduled_start_at < now() - interval '30 days') = 0
  AND (SELECT count(*) FROM tournament_reminder_receipts) > 0, 'and gone on the next, with the recent ones kept');

-- The readout and the type map.
-- It counts by the Chicago day an event starts. These events start within the hour, so in the last hour of a
-- Chicago day they fall on two; they are moved to one noon for this one question, each as far apart as it was.
BEGIN;
UPDATE tournament_favorite_reminder_receipts r
   SET scheduled_start_at = (((now() AT TIME ZONE 'America/Chicago')::date + time '12:00') AT TIME ZONE 'America/Chicago')
     + (r.scheduled_start_at - (SELECT min(scheduled_start_at) FROM tournament_favorite_reminder_receipts));
SELECT t_ok((SELECT (d ->> 'pushes_queued')::int = 6 AND (d ->> 'pushes_sent')::int = 3 AND (d ->> 'bell_only')::int = 1
    AND (d ->> 'skipped_by_player')::int = 1 AND (d ->> 'change_notices')::int = 4 AND (d ->> 'players')::int = 8
  FROM jsonb_array_elements(public.fn_tournament_favorite_reminder_report(7) -> 'days') d LIMIT 1),
  'the readout counts what happened: ' || (public.fn_tournament_favorite_reminder_report(7) -> 'days')::text);
ROLLBACK;
SELECT t_ok((public.fn_tournament_favorite_reminder_report(7) ->> 'players_with_stars')::int = 9
  AND (public.fn_tournament_favorite_reminder_report(7) ->> 'players_with_stars_and_a_device')::int = 8, 'and how many starred players have a device');
SELECT t_ok(public.fn_notification_type_pref_key('tournament_favorite_3m') = 'tournament_favorite'
  AND public.fn_notification_type_pref_key('tournament_favorite_changed') = 'tournament_favorite'
  AND public.fn_notification_type_pref_key('tournament_favorite_registered_3m') = 'tournament_starting'
  AND public.fn_notification_type_pref_key('tournament_reminder_2m') = 'tournament_starting'
  AND public.fn_notification_type_pref_key('cashout_approved') = 'cashier', 'the type map learned the favorite types and kept the rest');

-- LAUNCHED IS NOT STARTED (Afternoon Free Buy, December 31, 2026: twelve stars, no
-- reminder, because the engine had launched the event seven minutes early).
INSERT INTO club_members(club_id, user_id) SELECT t_u(901), t_u(n) FROM generate_series(20, 22) n;
INSERT INTO push_subscriptions SELECT t_u(n), true FROM generate_series(20, 22) n;
INSERT INTO tournaments(id, name, club_id, union_id, schedule_id, tournament_type, status, game_type, start_time,
    guaranteed_prize, buy_in_amount, buy_in_fee, free_buy, late_reg_levels) VALUES
  (t_u(95), 'Launched Big', t_u(900), t_u(800), t_u(705), 'MTT', 'RUNNING', 'NLH', date_trunc('second', now()) + interval '150 seconds', 0, 0, 0, true, 0),
  (t_u(96), 'Already Going', t_u(900), t_u(800), t_u(706), 'MTT', 'RUNNING', 'NLH', date_trunc('second', now()) - interval '5 minutes', 0, 0, 0, true, 6),
  (t_u(97), 'Launched Late Reg', t_u(900), t_u(800), t_u(707), 'MTT', 'RUNNING', 'NLH', date_trunc('second', now()) + interval '140 seconds', 0, 9, 1, false, 6);
INSERT INTO player_lobby_favorites(user_id, kind, game_key, club_id, active) VALUES
  (t_u(20), 'tournament', 'schedule:' || t_u(705), t_u(900), true),
  (t_u(20), 'tournament', 'schedule:' || t_u(706), t_u(900), true),
  (t_u(21), 'tournament', 'schedule:' || t_u(705), t_u(900), true),
  (t_u(22), 'tournament', 'schedule:' || t_u(707), t_u(900), true);
INSERT INTO tournament_players(tournament_id, user_id, status) VALUES (t_u(95), t_u(21), 'playing'), (t_u(95), t_u(22), 'playing');
INSERT INTO tables VALUES (t_u(980), t_u(95)), (t_u(981), NULL);
-- 21 holds only the seat the launch gave them. 22 also sits at a cash table.
INSERT INTO table_seats(user_id, left_at, table_id) VALUES (t_u(21), NULL, t_u(980)), (t_u(22), NULL, t_u(980)), (t_u(22), NULL, t_u(981));
SELECT t_tick();
SELECT t_ok((SELECT count(*) = 1 FROM fav WHERE recipient_user_id = t_u(20) AND related_entity_id = t_u(95)
    AND event = 'tournament_favorite_3m' AND body NOT LIKE '%Registration%' AND url NOT LIKE '%register=1%'),
  'a launched event still reminds the player who starred it, and promises no registration it does not take: '
    || coalesce((SELECT string_agg(body || ' ' || url, ' | ') FROM fav WHERE recipient_user_id = t_u(20)), 'no push'));
SELECT t_ok((SELECT count(*) = 1 FROM fav WHERE recipient_user_id = t_u(21) AND related_entity_id = t_u(95)
    AND event = 'tournament_favorite_registered_3m' AND body LIKE '%You Are Registered.'), 'its seated entrant is told as registered');
SELECT t_ok((SELECT count(*) = 1 FROM fav WHERE recipient_user_id = t_u(22) AND related_entity_id = t_u(97)
    AND body LIKE '%Registration Is Open.' AND url LIKE '%?register=1'), 'a launched event with late registration says it is open');
SELECT t_ok(NOT EXISTS (SELECT 1 FROM tournament_favorite_reminder_receipts WHERE tournament_id = t_u(96)),
  'an event whose start has passed reminds nobody');
SELECT t_ok((SELECT skip_reason IS NULL AND expires_at IS NOT NULL FROM public.get_tournament_reminder_delivery(
    ARRAY(SELECT id FROM fav WHERE recipient_user_id = t_u(20) AND related_entity_id = t_u(95)))),
  'the sender is not told a launched event was cancelled');
SELECT t_ok((SELECT outcome = 'queued' FROM tournament_reminder_receipts WHERE tournament_id = t_u(95) AND recipient_user_id = t_u(21)),
  'the seat a launch gives an entrant is not a player already at a table: '
    || coalesce((SELECT outcome FROM tournament_reminder_receipts WHERE tournament_id = t_u(95) AND recipient_user_id = t_u(21)), 'no receipt'));
SELECT t_ok((SELECT skip_reason IS NULL FROM public.get_tournament_reminder_delivery(
    ARRAY(SELECT outbox_id FROM tournament_reminder_receipts WHERE tournament_id = t_u(95) AND recipient_user_id = t_u(21)))),
  'and the sender sends that registered reminder');
SELECT t_ok((SELECT outcome = 'seated' FROM tournament_reminder_receipts WHERE tournament_id = t_u(95) AND recipient_user_id = t_u(22)),
  'a player sitting at another table is still left alone');
SELECT t_ok(public.fn_tournament_awaits_start('RUNNING', now() + interval '1 second')
  AND NOT public.fn_tournament_awaits_start('RUNNING', now() - interval '1 second')
  AND public.fn_tournament_awaits_start('REGISTERING', now() - interval '1 hour')
  AND NOT public.fn_tournament_awaits_start('COMPLETED', now() + interval '1 hour')
  AND NOT public.fn_tournament_awaits_start('CANCELLED', now() + interval '1 hour'), 'one function says whether an event still waits for its start');
SELECT 'ALL CASES PASS' AS verdict;
