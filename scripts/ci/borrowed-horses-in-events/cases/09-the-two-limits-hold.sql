-- Two events want five Horses between them. The owner allows three Horses, then 250 chips. Neither is ever passed, and a
-- lower number brings back whoever has not started.
SELECT ev.on(3, 1000) \g /dev/null
SELECT ev.event('sng', 4) AS t \gset
SELECT ev.event('sng', 3, NULL, '31 minutes') AS u \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'u');
CALL ev.looks(8);
SELECT ev.is('three are out, and no more', ev.horses(:'t') + ev.horses(:'u') + ev.expected(), 3);
SELECT ev.as(0) \g /dev/null
SELECT public.fn_club_horses_set(ev.club(), true, 1, 1000) \g /dev/null
CALL ev.looks(1);
SELECT ev.is('one is out after the number was lowered', ev.horses(:'t') + ev.horses(:'u') + ev.expected(), 1);
SELECT ev.on(6, 250) \g /dev/null
CALL ev.looks(8);
SELECT ev.is('two entries fit in 250', ev.horses(:'t') + ev.horses(:'u') + ev.expected(), 2);
SELECT ev.is('at risk', (ev.state() ->> 'at_risk')::numeric, 200::numeric);
SELECT ev.is('the owner is told why', ev.state() ->> 'events_waiting_for', 'limit');
SELECT ev.as(0) \g /dev/null
SELECT public.fn_club_horses_set(ev.club(), false, NULL, NULL) \g /dev/null
SELECT ev.all_home();
SELECT ev.is('the bank', ev.bank(), 10000::numeric);
