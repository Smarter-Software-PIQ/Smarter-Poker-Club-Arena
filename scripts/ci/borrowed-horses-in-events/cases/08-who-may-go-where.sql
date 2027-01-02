-- The guard, whoever asks. A Horse is let into the one event it was lent for and nothing else.
SELECT ev.on(3, 1000) \g /dev/null
SELECT ev.event('sng', 4) AS t \gset
SELECT ev.event('sng', 5) AS u \gset
SELECT ev.enter(1, :'t');
CREATE FUNCTION ev.refused(what text, call text) RETURNS void LANGUAGE plpgsql AS $$ DECLARE a text; BEGIN
  BEGIN EXECUTE call INTO a; EXCEPTION WHEN OTHERS THEN a := SQLERRM; IF a ~ 'AUTOMATED_PLAYER_HOUSE_BOARD_ONLY|no club membership|HORSE_|CLUB_HORSE|no active wallet at club|is service-only' THEN RETURN; END IF; END;
  RAISE EXCEPTION 'CASE FAILED: % was not refused by its guard: %', what, a; END $$;
SELECT ev.refused('a Horse nobody lent', format('SELECT public.fn_register_horse_for_tournament(%L, %L, true)', :'t', ev.p(18)));
CALL ev.looks(1);
SELECT horse_id AS h FROM smarter_private.club_horse_visits WHERE status = 'open' \gset
SELECT ev.refused('the other event', format('INSERT INTO public.tournament_players (tournament_id, user_id, username, status) VALUES (%L, %L, ''x'', ''registered'')', :'u', :'h'));
SELECT ev.as(0) \g /dev/null
SELECT public.fn_cash_game_create(ev.club(), 'classic', 'NLH', 1, 2, 6, '{}'::jsonb, 'Cash', false) ->> 'table_id' AS cash \gset
SELECT ev.engine() \g /dev/null
SELECT set_config('app.money_path', 'atomic_table_buyin', false) \g /dev/null
SELECT ev.refused('a cash chair', format('INSERT INTO public.table_seats (table_id, user_id, seat_number, stack) VALUES (%L, %L, 2, 100)', :'cash', :'h'));
SELECT set_config('app.money_path', '', false) \g /dev/null
-- The bank may not send it chips either, and a player may not call the engine's door.
SELECT ev.as(1) \g /dev/null
-- The capture carries no grants, so the door itself is asked; who may call it is the migration's own live proof.
SELECT ev.refused('a player at the engine''s door', 'SELECT public.fn_club_horses_arrive_at_events(NULL)');
SELECT ev.is('a player cannot turn events on', public.fn_club_horses_set_events(ev.club(), true) ->> 'success', 'false');
SELECT ev.engine() \g /dev/null
-- Kinds of event nobody is sent to: free, private, with approval, satellite.
SELECT ev.is('events open to Horses', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 1::bigint);
SELECT set_config('session_replication_role', 'replica', false) \g /dev/null
BEGIN; UPDATE public.tournaments SET is_private = true WHERE id = :'t'; SELECT ev.is('private', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 0::bigint); ROLLBACK;
BEGIN; UPDATE public.tournaments SET authorized_to_register = true WHERE id = :'t'; SELECT ev.is('with approval', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 0::bigint); ROLLBACK;
BEGIN; UPDATE public.tournaments SET satellite_target_id = :'u' WHERE id = :'t'; SELECT ev.is('a satellite', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 0::bigint); ROLLBACK;
BEGIN; UPDATE public.tournaments SET buy_in_amount = 0, buy_in_fee = 0 WHERE id = :'t'; SELECT ev.is('free', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 0::bigint); ROLLBACK;
BEGIN; UPDATE public.tournaments SET union_id = gen_random_uuid() WHERE id = :'t'; SELECT ev.is('a union''s', (SELECT count(*) FROM smarter_private.club_horse_events(ev.club())), 0::bigint); ROLLBACK;
SELECT set_config('session_replication_role', 'origin', false) \g /dev/null
-- The stage starts at the certificate's own clubs, and this club is not one.
UPDATE smarter_private.club_horse_stage SET events_stage = 'certification';
SELECT ev.as(0) \g /dev/null
SELECT ev.is('the switch is not offered', public.fn_club_horses_state(ev.club()) ->> 'events_available', 'false');
SELECT ev.is('and cannot be turned on', public.fn_club_horses_set_events(ev.club(), true) ->> 'error', 'Horses In Events Are Not Open To This Club Yet.');
