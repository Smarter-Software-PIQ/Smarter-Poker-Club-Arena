-- A Horse that is out of an event is not sent to the same club again until that event is over, at a table or in an event,
-- even when it is the only one offered. So a prize paid at the end is on the visit that earned it. Then it may come back.
SELECT ev.on(5, 5000) \g /dev/null
SELECT ev.event('sng', 3) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(5);
CALL ev.launch(:'t');
-- A field of three pays one place on its own. Two are written here, as a longer field would pay.
SELECT set_config('session_replication_role', 'replica', false) \g /dev/null
UPDATE public.tournaments SET payout_structure = '[{"place":1,"percentage":65},{"place":2,"percentage":35}]' WHERE id = :'t';
SELECT set_config('session_replication_role', 'origin', false) \g /dev/null
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id > ev.p(9) \gset
SELECT ev.play(:'t', ev.p(1), ARRAY[(:'h'::uuid[])[1], (:'h'::uuid[])[2]]);
SELECT ev.ask() \g /dev/null
SELECT ev.is('both are home', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open'), 0::bigint);
-- A person waits in another event and one sits at a cash table.
SELECT ev.event('sng', 2) AS u \gset
SELECT ev.enter(2, :'u');
SELECT ev.as(0) \g /dev/null
SELECT public.fn_cash_game_create(ev.club(), 'classic', 'NLH', 1, 2, 6, '{}'::jsonb, 'Cash', false) ->> 'table_id' AS cash \gset
SELECT ev.as(3) \g /dev/null
SELECT public.atomic_table_buyin(ev.p(3), :'cash', 1, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
SELECT ev.engine() \g /dev/null
-- Time passes, so neither door has its pace to wait for.
CREATE FUNCTION ev.later() RETURNS void LANGUAGE plpgsql AS $$
  BEGIN PERFORM ev.engine(); PERFORM ev.wait(); PERFORM set_config('session_replication_role', 'replica', true);
    UPDATE public.table_seats SET joined_at = joined_at - interval '10 minutes' WHERE left_at IS NULL;
    UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '10 minutes' WHERE true;
    PERFORM set_config('session_replication_role', 'origin', true); END $$;
SELECT ev.later();
SELECT ev.is('no chair for it', jsonb_array_length(public.fn_club_horses_arrive(:'h'::uuid[]) -> 'seated'), 0);
SELECT ev.is('and no event', jsonb_array_length(public.fn_club_horses_arrive_at_events(:'h'::uuid[]) -> 'expected'), 0);
SELECT ev.is('another Horse may sit', jsonb_array_length(public.fn_club_horses_arrive(NULL) -> 'seated'), 1);
SELECT ev.is('and it is another', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open' AND horse_id = ANY (:'h'::uuid[])), 0::bigint);
SELECT ev.finish(:'t', ev.p(1));
SELECT ev.is('the prize is on the visit that earned it', (SELECT string_agg(returned || ' ' || late_returned, ', ') FROM smarter_private.club_horse_visits WHERE horse_id = (:'h'::uuid[])[2]), '0.00 94.50');
SELECT ev.later();
SELECT ev.is('the event is over, so one may come back', jsonb_array_length(public.fn_club_horses_arrive_at_events(:'h'::uuid[]) -> 'expected'), 1);
