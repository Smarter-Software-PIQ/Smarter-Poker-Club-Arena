-- A 6-handed Sit & Go with two prizes, one person and five Horses. Horses take both, and both prizes are in the bank before the
-- call that paid them returns.
SELECT ev.on(5, 1000) \g /dev/null
SELECT ev.event('sng', 6) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(7);
SELECT ev.is('five came', ev.horses(:'t'), 5);
SELECT ev.is('the bank', ev.bank(), 9500::numeric);
CALL ev.launch(:'t');
-- A field of six pays one place on its own. Two are written here, as a longer field would pay.
SELECT set_config('session_replication_role', 'replica', false) \g /dev/null
UPDATE public.tournaments SET payout_structure = '[{"place":1,"percentage":65},{"place":2,"percentage":35}]' WHERE id = :'t';
SELECT set_config('session_replication_role', 'origin', false) \g /dev/null
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id > ev.p(9) \gset
SELECT ev.play(:'t', (:'h'::uuid[])[1], ARRAY[(:'h'::uuid[])[2], (:'h'::uuid[])[3], ev.p(1), (:'h'::uuid[])[4], (:'h'::uuid[])[5]]);
-- The next look ends the visits of the four that are out, so the second prize is paid to a Horse that has left the club.
SELECT ev.ask() \g /dev/null
SELECT ev.is('Horses still members', (SELECT count(*) FROM public.club_members m JOIN public.profiles f ON f.id = m.user_id WHERE m.club_id = ev.club() AND f.is_horse AND m.membership_lifecycle_status = 'active'), 1::bigint);
SELECT ev.finish(:'t', (:'h'::uuid[])[1]);
SELECT ev.is('two prizes', (SELECT count(*) FROM public.tournament_payouts WHERE user_id > ev.p(9)), 2::bigint);
SELECT ev.is('chips in Horse wallets', ev.held(), 0::numeric);
SELECT ev.is('the bank', ev.bank(), 9500 + 540::numeric);
SELECT ev.all_home();
SELECT ev.is('the visits together', (SELECT sum(returned + late_returned - lent) FROM smarter_private.club_horse_visits), 40::numeric);
