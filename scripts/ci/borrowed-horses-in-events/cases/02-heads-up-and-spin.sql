-- Seat games. Heads Up: the person wins. Spin: one person and two Horses, and a Horse wins what is drawn.
SELECT ev.on(3, 1000) \g /dev/null
SELECT ev.event('sng', 2) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(2);
SELECT ev.is('a Horse took the other chair', ev.horses(:'t'), 1);
SELECT ev.is('both chairs', (SELECT count(*) FROM public.table_seats s JOIN public.tables b ON b.id = s.table_id WHERE b.tournament_id = :'t' AND s.left_at IS NULL), 2::bigint);
CALL ev.launch(:'t');
SELECT user_id AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id <> ev.p(1) \gset
SELECT ev.play(:'t', ev.p(1), ARRAY[:'h'::uuid]);
SELECT ev.finish(:'t', ev.p(1));
SELECT ev.is('the person won 190', (SELECT chip_balance FROM public.club_members WHERE club_id = ev.club() AND user_id = ev.p(1)), 1090::numeric);
SELECT ev.all_home();
SELECT ev.is('the bank lost the entry', ev.bank(), 9900::numeric);
SELECT ev.is('and it counts for seven days', (ev.state() ->> 'lost_7_days')::numeric, 100::numeric);

SELECT ev.event('spin', 3) AS t \gset
SELECT ev.enter(2, :'t');
CALL ev.looks(4);
SELECT ev.is('two Horses took the other chairs', ev.horses(:'t'), 2);
CALL ev.launch(:'t');
SELECT user_id AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id <> ev.p(2) ORDER BY 1 LIMIT 1 \gset
SELECT user_id AS g FROM public.tournament_players WHERE tournament_id = :'t' AND user_id NOT IN (ev.p(2), :'h') \gset
SELECT ev.play(:'t', :'h', ARRAY[ev.p(2), :'g'::uuid]);
SELECT ev.finish(:'t', :'h');
SELECT prize_pool AS drawn FROM public.tournaments WHERE id = :'t' \gset
SELECT ev.is('the whole draw is in the bank', ev.bank(), 9900 - 200 + :drawn);
SELECT ev.all_home();
