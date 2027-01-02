-- A Horse that is out of an event here comes back to a cash table before the event is over. What it is paid in its chair stays with it and goes home
-- with that visit, exactly as for a Horse that never played an event. A prize of an event it is out of, paid while it sits
-- at the cash table, is counted once as well.
SELECT ev.on(5, 5000) \g /dev/null
SELECT ev.event('sng', 3) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(5);
SELECT ev.is('two came', ev.horses(:'t'), 2);
CALL ev.launch(:'t');
-- A field of three pays one place on its own. Two are written here, as a longer field would pay.
SELECT set_config('session_replication_role', 'replica', false) \g /dev/null
UPDATE public.tournaments SET payout_structure = '[{"place":1,"percentage":65},{"place":2,"percentage":35}]' WHERE id = :'t';
SELECT set_config('session_replication_role', 'origin', false) \g /dev/null
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id > ev.p(9) \gset
SELECT ev.play(:'t', ev.p(1), ARRAY[(:'h'::uuid[])[1], (:'h'::uuid[])[2]]);
SELECT ev.ask() \g /dev/null
SELECT ev.is('both are home', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open'), 0::bigint);
SELECT ev.is('the bank', ev.bank(), 9800::numeric);
-- One that played the event and one that never did, lent and seated the way the cash door does it.
SELECT (:'h'::uuid[])[2] AS been \gset
SELECT r.horse_id AS fresh FROM public.ca_horse_active_roster r WHERE NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id) ORDER BY 1 LIMIT 1 \gset
SELECT ev.as(0) \g /dev/null
SELECT public.fn_cash_game_create(ev.club(), 'classic', 'NLH', 1, 2, 6, '{}'::jsonb, 'Cash', false) ->> 'table_id' AS cash \gset
SELECT ev.as(2) \g /dev/null
SELECT public.atomic_table_buyin(ev.p(2), :'cash', 1, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
SELECT ev.engine() \g /dev/null
BEGIN;
SELECT smarter_private.club_horse_lend(ev.club(), :'been', :'cash', 200);
SELECT public.atomic_table_buyin(:'been', :'cash', 2, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
COMMIT;
BEGIN;
SELECT smarter_private.club_horse_lend(ev.club(), :'fresh', :'cash', 200);
SELECT public.atomic_table_buyin(:'fresh', :'cash', 3, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
COMMIT;
SELECT ev.is('the bank lent 400', ev.bank(), 9400::numeric);
-- The club's bank pays each of them 30 in its chair.
BEGIN;
SELECT public.fn_ca_declare_ledger('horse_funding', 'club_treasury', ev.club(), NULL, NULL, ARRAY['clubs']) \g /dev/null
UPDATE public.club_members SET chip_balance = chip_balance + 30 WHERE club_id = ev.club() AND user_id = :'been';
UPDATE public.club_members SET chip_balance = chip_balance + 30 WHERE club_id = ev.club() AND user_id = :'fresh';
UPDATE public.clubs SET chip_treasury = chip_treasury - 60 WHERE id = ev.club();
COMMIT;
CREATE FUNCTION ev.wallet(h uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT chip_balance FROM public.club_members WHERE club_id = ev.club() AND user_id = h $$;
SELECT ev.is('the one that never played an event keeps it in its chair', ev.wallet(:'fresh'), 30::numeric);
SELECT ev.is('and so does the one that did', ev.wallet(:'been'), 30::numeric);
SELECT ev.is('the bank took nothing back', ev.bank(), 9340::numeric);
-- Now the event ends and pays it second, while it sits here.
SELECT ev.finish(:'t', ev.p(1));
SELECT ev.is('it was paid second', (SELECT amount FROM public.tournament_payouts WHERE user_id = :'been'), 94.50::numeric);
SELECT ev.is('it waits in the wallet too', ev.wallet(:'been'), 124.50::numeric);
-- Both get up through the cash-out every chair uses.
SELECT public.fn_cashout_seat_occupancy(user_id, table_id, seat_number, occupancy_id, 'voluntary') FROM public.table_seats WHERE table_id = :'cash' AND left_at IS NULL AND user_id > ev.p(9) \g /dev/null
SELECT ev.is('the bank has the chairs, the credits and the prize, each once', ev.bank(), 9340 + 230 + 230 + 94.50::numeric);
SELECT ev.is('home with its cash visit, both credits', (SELECT returned || ' ' || late_returned FROM smarter_private.club_horse_visits WHERE horse_id = :'been' AND table_id IS NOT NULL), '324.50 0');
SELECT ev.is('and the other''s', (SELECT returned || ' ' || late_returned FROM smarter_private.club_horse_visits WHERE horse_id = :'fresh'), '230.00 0');
SELECT ev.is('the event visit is as it was', (SELECT lent || ' ' || returned || ' ' || late_returned FROM smarter_private.club_horse_visits WHERE horse_id = :'been' AND tournament_id IS NOT NULL), '100.00 0.00 0');
-- Two entries lost in the event, 60 of credits and 94.50 of prize brought home.
SELECT ev.is('the result the owner reads', (ev.state() ->> 'result')::numeric, -45.50::numeric);
SELECT ev.all_home();
