-- The owner's record: a Horse that was only expected is no visit, a finished event's fees are beside the result, and an event
-- that was left and refunded has none.
SELECT ev.on(1, 1000) \g /dev/null
CREATE FUNCTION ev.record() RETURNS text LANGUAGE plpgsql AS $$
  DECLARE a jsonb; BEGIN PERFORM ev.as(0); a := public.fn_club_horse_record(ev.club()); PERFORM ev.engine();
    RETURN concat_ws(' ', 'visits', a #>> '{totals,visits}', 'result', trim_scale((a #>> '{totals,result}')::numeric), 'rake', trim_scale((a #>> '{totals,rake}')::numeric), 'out', a #>> '{still_out,visits}'); END $$;
-- Expected, and the person leaves before it comes in.
SELECT ev.event('sng', 3) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(1);
SELECT ev.is('one is expected', ev.expected(), 1);
SELECT ev.is('and is not out', ev.record(), 'visits 0 result 0 rake 0 out 0');
SELECT ev.leave(1, :'t');
CALL ev.looks(1);
SELECT ev.is('nobody is expected', ev.expected(), 0);
SELECT ev.is('it was no visit', ev.record(), 'visits 0 result 0 rake 0 out 0');
-- It comes in, is out on loan, and goes home with its entry when Horses are turned off.
SELECT ev.enter(1, :'t');
CALL ev.looks(2);
SELECT ev.is('one is in', ev.horses(:'t'), 1);
SELECT ev.is('out', ev.record(), 'visits 0 result 0 rake 0 out 1');
SELECT ev.as(0) \g /dev/null
SELECT public.fn_club_horses_set(ev.club(), false, NULL, NULL) \g /dev/null
SELECT ev.engine() \g /dev/null
SELECT ev.is('home with its entry, no fee', ev.record(), 'visits 1 result 0 rake 0 out 0');
-- Two people and a Horse play one to the end: 100 lent and lost, three fees of 10.
SELECT ev.on(1, 1000) \g /dev/null
SELECT ev.event('sng', 3) AS u \gset
SELECT ev.enter(2, :'u');
SELECT ev.enter(3, :'u');
SELECT ev.leave(1, :'t');
CALL ev.looks(3);
SELECT ev.is('one took the last chair', ev.horses(:'u'), 1);
CALL ev.launch(:'u');
SELECT user_id AS h FROM public.tournament_players WHERE tournament_id = :'u' AND user_id > ev.p(9) \gset
SELECT ev.play(:'u', ev.p(2), ARRAY[:'h'::uuid, ev.p(3)]);
SELECT ev.finish(:'u', ev.p(2));
SELECT ev.all_home();
SELECT ev.is('the whole record', ev.record(), 'visits 2 result -100 rake 30 out 0');
