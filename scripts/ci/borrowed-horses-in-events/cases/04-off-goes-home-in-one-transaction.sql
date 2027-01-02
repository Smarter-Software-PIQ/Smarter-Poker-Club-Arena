-- Six ways to stop, each on its own undone copy of one world: a 4-handed Sit & Go with a person, two Horses in it and one
-- expected. In every one the Horses are out, the refund is in the bank and nobody is a member before the call returns.
SELECT ev.on(3, 1000) \g /dev/null
SELECT ev.event('sng', 5) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(3);
SELECT ev.is('two are in', ev.horses(:'t'), 2);
SELECT ev.is('and one is expected', ev.expected(), 1);
CREATE FUNCTION ev.gone(what text, t uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM ev.is(what || ': Horses in the event', ev.horses(t), 0); PERFORM ev.is(what || ': the bank', ev.bank(), 10000::numeric);
  PERFORM ev.is(what || ': open visits', (SELECT count(*) FROM smarter_private.club_horse_visits WHERE status = 'open'), 0::bigint);
  PERFORM ev.is(what || ': members', (SELECT count(*) FROM public.club_members m JOIN public.profiles f ON f.id = m.user_id WHERE m.club_id = ev.club() AND f.is_horse AND m.membership_lifecycle_status = 'active'), 0::bigint);
  PERFORM ev.is(what || ': the person is still in', (SELECT count(*) FROM public.tournament_players WHERE tournament_id = t), 1::bigint);
  PERFORM ev.books(); END $$;
BEGIN; SELECT ev.as(0) \g /dev/null
SELECT public.fn_club_horses_set_events(ev.club(), false) \g /dev/null
SELECT ev.gone('events off', :'t'); ROLLBACK;
BEGIN; SELECT ev.as(0) \g /dev/null
SELECT public.fn_club_horses_set(ev.club(), false, NULL, NULL) \g /dev/null
SELECT ev.gone('Horses off', :'t'); ROLLBACK;
BEGIN; UPDATE smarter_private.club_horse_stage SET events_stage = 'certification', moved_by = 'proof';
SELECT ev.gone('the events switch', :'t'); SELECT ev.is('events are off', (SELECT events_enabled FROM smarter_private.club_horse_settings), false);
SELECT ev.is('Horses stay on', (SELECT enabled FROM smarter_private.club_horse_settings), true); ROLLBACK;
BEGIN; UPDATE smarter_private.club_horse_stage SET stage = 'certification', moved_by = 'proof';
SELECT ev.gone('the emergency switch', :'t'); ROLLBACK;
BEGIN; SELECT ev.is('closing says so', smarter_private.club_horses_stop(ev.club(), 'closing'), 0);
SELECT ev.gone('closing', :'t'); ROLLBACK;
BEGIN; SELECT ev.is('a union', smarter_private.club_horses_stop(ev.club(), 'union'), 0);
SELECT ev.gone('asking to join a union', :'t'); ROLLBACK;
-- The owner cancels the event instead: everybody is refunded, and the Horses' refunds are in the bank in that transaction.
SELECT ev.engine() \g /dev/null
SELECT ev.is('cancelled', public.atomic_cancel_tournament(:'t', ev.p(0)) ->> 'ok', 'true');
SELECT ev.is('the bank after a cancellation', ev.bank(), 10000::numeric);
SELECT ev.is('the person', (SELECT chip_balance FROM public.club_members WHERE club_id = ev.club() AND user_id = ev.p(1)), 1000::numeric);
SELECT ev.all_home();
