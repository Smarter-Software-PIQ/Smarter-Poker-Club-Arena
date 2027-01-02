-- A prize that lands after the Horse is out and its visit has closed is a late return of that visit, and every figure an
-- owner reads counts it once.
SELECT ev.on(5, 1000) \g /dev/null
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
SELECT ev.is('both visits are closed', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'closed' AND lent = 100 AND returned = 0), 2::bigint);
SELECT ev.is('the bank', ev.bank(), 9800::numeric);
SELECT (:'h'::uuid[])[2] AS late \gset
SELECT ev.finish(:'t', ev.p(1));
SELECT ev.is('it was paid second', (SELECT amount FROM public.tournament_payouts WHERE user_id = :'late'), 94.50::numeric);
SELECT ev.is('the bank has it', ev.bank(), 9894.50::numeric);
SELECT ev.is('on that Horse''s visit, as a late return', (SELECT string_agg(returned || ' ' || late_returned, ', ') FROM smarter_private.club_horse_visits WHERE horse_id = :'late'), '0.00 94.50');
SELECT ev.is('and not on the other''s', (SELECT string_agg(returned || ' ' || late_returned, ', ') FROM smarter_private.club_horse_visits WHERE horse_id = (:'h'::uuid[])[1]), '0.00 0');
SELECT ev.is('figures', (SELECT (f.playing, f.chips_out, f.settled, f.at_risk)::text FROM smarter_private.club_horse_figures(ev.club()) f), '(0,0,-105.50,105.50)');
SELECT ev.is('the result the owner reads', (ev.state() ->> 'result')::numeric, -105.50::numeric);
SELECT ev.is('the losses that count', (ev.state() ->> 'lost_7_days')::numeric, 105.50::numeric);
-- The owner's record (20270102063633).
SELECT ev.as(0) \g /dev/null
SELECT ev.is('the record', (public.fn_club_horse_record(ev.club()) -> 'totals') - 'rake', '{"visits": 2, "lent": 200, "returned": 94.50, "result": -105.50}'::jsonb);
SELECT ev.engine() \g /dev/null
SELECT ev.all_home();
