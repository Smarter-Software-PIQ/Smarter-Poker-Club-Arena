-- An event of two people needs more, and its club has Horses on loan. Thirty minutes past its start everybody is paid back:
-- a Horse lent to a cash table is no reason to wait, and one in the event itself takes its entry home by the same refund.
SELECT ev.on(3, 5000) \g /dev/null
SELECT r.horse_id AS cash_horse FROM public.ca_horse_active_roster r ORDER BY 1 LIMIT 1 \gset
SELECT ev.as(0) \g /dev/null
SELECT public.fn_cash_game_create(ev.club(), 'classic', 'NLH', 1, 2, 6, '{}'::jsonb, 'Cash', false) ->> 'table_id' AS cash \gset
SELECT ev.as(3) \g /dev/null
SELECT public.atomic_table_buyin(ev.p(3), :'cash', 1, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
SELECT ev.engine() \g /dev/null
BEGIN;
SELECT smarter_private.club_horse_lend(ev.club(), :'cash_horse', :'cash', 200);
SELECT public.atomic_table_buyin(:'cash_horse', :'cash', 2, 200, false, ev.club(), gen_random_uuid()) \g /dev/null
COMMIT;
SELECT ev.is('the bank lent 200', ev.bank(), 9800::numeric);
CREATE FUNCTION ev.notice(t uuid) RETURNS text LANGUAGE sql AS $$
  SELECT n.players_needed || ' more, ' || coalesce('refund ' || (n.refund_at - (SELECT start_time FROM public.tournaments WHERE id = t))::text, 'no refund time')
    FROM public.fn_ca_short_event_notice(t) n $$;

-- (a) Two people short, and the only Horse out is at the cash table. Four are missing and two may still come: nobody is sent.
SELECT ev.event('mtt', NULL, 6) AS t \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'t');
SELECT ev.starts(:'t', '110 seconds');
CALL ev.looks(4);
SELECT ev.is('nobody was sent', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.starts(:'t', '-30 minutes');
SELECT ev.as(1) \g /dev/null
SELECT ev.is('the players are told when', ev.notice(:'t'), '4 more, refund 00:30:00');
SELECT ev.engine() \g /dev/null
SELECT ev.is('refunded', public.atomic_cancel_tournament(:'t', NULL) ->> 'fully_settled', 'true');
SELECT ev.is('both were paid back', (SELECT sum(chip_balance) FROM public.club_members WHERE club_id = ev.club() AND user_id IN (ev.p(1), ev.p(2))), 2000::numeric);
SELECT ev.is('the cash Horse sits on', (SELECT count(*) FROM public.table_seats WHERE user_id = :'cash_horse' AND left_at IS NULL), 1::bigint);
SELECT ev.is('the bank did not move', ev.bank(), 9800::numeric);
SELECT ev.books();

-- (b) Two Horses come to make four of four, then a person leaves: three of four, and the owner's limit allows no more.
SELECT ev.event('mtt', NULL, 4) AS t \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'t');
SELECT ev.starts(:'t', '110 seconds');
CALL ev.looks(5);
SELECT ev.is('two came', ev.horses(:'t'), 2);
SELECT ev.is('the bank paid both entries', ev.bank(), 9600::numeric);
SELECT ev.leave(2, :'t');
CALL ev.looks(3);
SELECT ev.is('they stay with the one who is left', ev.horses(:'t') || ' ' || ev.expected(), '2 0');
SELECT ev.starts(:'t', '-30 minutes');
CALL ev.looks(2);
SELECT ev.is('and wait past the start', ev.horses(:'t'), 2);
SELECT ev.as(1) \g /dev/null
SELECT ev.is('the players are told when, with Horses in it', ev.notice(:'t'), '1 more, refund 00:30:00');
SELECT ev.engine() \g /dev/null
SELECT ev.is('refunded', public.atomic_cancel_tournament(:'t', NULL) ->> 'fully_settled', 'true');
SELECT ev.ask() \g /dev/null
SELECT ev.is('the person was paid back', (SELECT chip_balance FROM public.club_members WHERE club_id = ev.club() AND user_id = ev.p(1)), 1000::numeric);
SELECT ev.is('both entries are in the bank', ev.bank(), 9800::numeric);
SELECT ev.is('no Horse holds a chip', ev.held(), 0::numeric);
SELECT ev.is('both visits are closed and lost nothing', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE tournament_id = :'t' AND status = 'closed' AND lent = returned AND lent = 100), 2::bigint);
SELECT ev.is('only the cash visit is open', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open'), 1::bigint);
SELECT ev.books();
